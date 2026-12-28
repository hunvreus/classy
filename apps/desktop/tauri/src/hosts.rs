use super::{Registry, origin, settings::OPERATIONS};
use serde_json::{Value, json};
use tauri::{Manager, Webview};
use tokio::sync::Mutex;

pub(crate) const CLOUD: &str = "https://app.classy.md";
const INVALID: &str = "Host: Enter an HTTPS or local HTTP address without a path.";

fn display_name(input: Option<&str>) -> Result<Option<&str>, &'static str> {
    let Some(name) = input.map(str::trim).filter(|name| !name.is_empty()) else {
        return Ok(None);
    };
    if name.encode_utf16().count() > 64
        || name.chars().any(|c| {
            c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return Err("Host: Use a single line of up to 64 characters.");
    }
    if name.eq_ignore_ascii_case("Classy Cloud") {
        return Err("Host: Classy Cloud is reserved for app.classy.md.");
    }
    Ok(Some(name))
}

async fn check(url: &str) -> Result<(), &'static str> {
    let offline = "Host: Couldn’t connect. Check the address and try again.";
    let invalid = "Host: This address didn’t return Classy sign-in options.";
    let mut response = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| offline)?
        .get(format!("{url}/api/navigation/auth-methods"))
        .send()
        .await
        .map_err(|_| offline)?;
    if response.status() != 200
        || !response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|v| v.split(';').next() == Some("application/json"))
    {
        return Err(invalid);
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| offline)? {
        if data.len() + chunk.len() > 4096 {
            return Err(invalid);
        }
        data.extend_from_slice(&chunk);
    }
    #[derive(serde::Deserialize)]
    struct Methods {
        email: bool,
        google: bool,
        github: bool,
    }
    let m: Methods = serde_json::from_slice(&data).map_err(|_| invalid)?;
    if !(m.email || m.google || m.github) {
        return Err("Host: This Classy server has no sign-in methods enabled.");
    }
    Ok(())
}

#[tauri::command]
pub async fn hosts(webview: Webview, input: Value) -> Result<Value, String> {
    if webview.label() != "controls" {
        return Err("Invalid view".into());
    }
    let action = input["action"].as_str().unwrap_or_default();
    let app = webview.app_handle();
    let url = if action == "list" {
        String::new()
    } else {
        origin(input["url"].as_str().ok_or(INVALID)?.trim()).map_err(|_| INVALID)?
    };
    let name = display_name(input["name"].as_str())?;
    if action == "save" {
        // Check before contacting the server, and again after the request in case the list changed.
        {
            let shared = app.state::<Mutex<Registry>>();
            let config = shared.lock().await;
            if url == CLOUD || config.origin == url || config.hosts.contains(&url) {
                return Err("Host: This server is already saved.".into());
            }
        }
        check(&url).await?;
    }
    let _operation = OPERATIONS.lock().await;
    let shared = app.state::<Mutex<Registry>>();
    let mut config = shared.lock().await;
    let previous = config.origin.clone();
    let mut selected = previous.clone();
    let mut list = vec![CLOUD.to_owned()];
    for host in config.hosts.iter().chain([&previous]) {
        if !list.contains(host) {
            list.push(host.clone());
        }
    }
    let mut names = config.names.clone();
    match action {
        "list" => (),
        "use" if list.contains(&url) => selected = url.clone(),
        "rename" if url != CLOUD && list.contains(&url) => (),
        "remove" if url != CLOUD && list.contains(&url) => {
            names.remove(&url);
            list.retain(|host| *host != url);
            if selected == url {
                selected = CLOUD.to_owned();
            }
        }
        "save" => {
            if list.contains(&url) {
                return Err("Host: This server is already saved.".into());
            }
            list.push(url.clone());
        }
        _ => return Err(INVALID.into()),
    }
    if matches!(action, "save" | "rename") {
        if let Some(name) = name {
            names.insert(url.clone(), name.to_owned());
        } else {
            names.remove(&url);
        }
    }
    if selected != previous {
        if let Some(connection) = config.folders.first() {
            return Err(format!(
                "Host: Disconnect {} in File sync before switching servers.",
                connection.label
            ));
        }
        if app.state::<crate::controls::Controls>().has_pending_work() {
            return Err(
                "Host: Finish uploads and save your changes before switching servers.".into(),
            );
        }
    }
    if action != "list" {
        let saved = std::mem::replace(&mut config.hosts, list.clone());
        let saved_names = std::mem::replace(&mut config.names, names.clone());
        config.origin = selected.clone();
        if config.persist().is_err() {
            config.hosts = saved;
            config.names = saved_names;
            config.origin = previous;
            return Err("Host: Couldn’t save servers.".into());
        }
    }
    drop(config);
    if previous != selected {
        super::editor(app, &selected, crate::Start::Home)
            .map_err(|_| "Host: Couldn’t open the editor.")?;
    } else if action == "rename"
        && selected == url
        && let Some(view) = app.get_webview("editor")
    {
        let _ = view.eval("window.dispatchEvent(new Event('classy-server'))");
    }
    Ok(json!({"list":list,"selected":selected,"cloud":CLOUD,"names":names}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_names_are_optional_and_cannot_replace_the_cloud_label() {
        assert_eq!(display_name(None), Ok(None));
        assert_eq!(display_name(Some("  ")), Ok(None));
        assert_eq!(display_name(Some(" Studio ")), Ok(Some("Studio")));
        for invalid in [
            "Classy Cloud",
            " CLASSY CLOUD ",
            "abc\u{202e}def",
            "a\nb",
            &"x".repeat(65),
        ] {
            assert!(display_name(Some(invalid)).is_err());
        }
    }

    #[test]
    fn names_persist_by_origin_without_changing_existing_selections() -> anyhow::Result<()> {
        let tmp = tempfile::tempdir()?;
        let file = tmp.path().join("connections.json");
        let origin = "https://notes.test:9443";
        std::fs::write(
            &file,
            json!({"origin":origin,"hosts":[origin],"root":tmp.path(),"folders":[]}).to_string(),
        )?;
        let load = || Registry::load(file.clone(), tmp.path().to_owned());
        let mut registry = load()?;
        assert!(registry.names.is_empty());
        registry
            .names
            .insert(origin.to_owned(), "Studio".to_owned());
        registry.persist()?;
        let saved = load()?;
        assert_eq!(saved.origin, origin);
        assert_eq!(saved.names[origin], "Studio");
        assert!(!saved.names.contains_key("https://notes.test"));
        Ok(())
    }
}
