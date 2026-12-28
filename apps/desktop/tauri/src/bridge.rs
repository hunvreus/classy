use crate::{
    controls::{Controls, Overlay},
    files::Files,
    login::Login,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use tauri::{AppHandle, DragDropEvent, Manager, Webview, WebviewEvent};

pub fn navigate(app: &AppHandle, path: &str) {
    if let Some(view) = app.get_webview("editor") {
        let _ = view.eval(format!(
            "window.dispatchEvent(new CustomEvent('classy-navigate', {{detail:{}}}))",
            json!(path)
        ));
    }
}

pub fn local(app: &AppHandle, action: &str) {
    let state = app.state::<Controls>();
    if !state.started() || state.modal() {
        return;
    }
    if action == "newNote"
        && state.active()
        && let Some(view) = app.get_webview("editor")
        && view
            .url()
            .is_ok_and(|url| url.path() != "/login" && !url.path().starts_with("/settings/"))
    {
        let _ = view.eval("window.dispatchEvent(new Event('classy-new-note'))");
    } else if action == "preferences"
        && state.active()
        && app
            .get_webview("editor")
            .and_then(|v| v.url().ok())
            .is_some_and(|url| url.path() != "/login")
    {
        navigate(app, "/settings/preferences");
    } else if state.local() || !matches!(action, "save" | "saveAs") {
        let _ = state.enter_local(app, action);
    }
}

pub fn drag_events(view: &Webview) {
    let app = view.app_handle().clone();
    let remote = view.label() == "editor";
    view.on_webview_event(move |event| {
        let WebviewEvent::DragDrop(event) = event else {
            return;
        };
        let state = app.state::<Controls>();
        if state.modal() || remote != state.active() {
            return;
        }
        if !remote
            || matches!(event, DragDropEvent::Drop { paths, .. } if paths.iter().any(|path| path.is_dir()))
            || app
                .get_webview("editor")
                .and_then(|v| v.url().ok())
                .is_some_and(|url| url.path() == "/login")
        {
            if let DragDropEvent::Drop { paths, .. } = event {
                app.state::<Files>().dropped(paths.clone(), false);
                if !remote && state.local() && paths.iter().all(|p| p.is_file())
                    && let DragDropEvent::Drop { position, .. } = event
                    && let Some(controls) = app.get_webview("controls")
                {
                    let point = json!([position.x, position.y]);
                    let _ = controls.eval(format!(
                        "window.dispatchEvent(new CustomEvent('classy-local-drop',{{detail:{point}}}))"
                    ));
                } else {
                    local(&app, "drop");
                }
            }
            return;
        }
        let event = match event {
            DragDropEvent::Enter { position, .. } | DragDropEvent::Over { position } => {
                json!(["dragover", position.x, position.y])
            }
            DragDropEvent::Leave => json!(["dragleave"]),
            DragDropEvent::Drop { paths, position } => {
                app.state::<Files>().dropped(paths.clone(), true);
                json!(["drop", position.x, position.y])
            }
            _ => return,
        };
        if let Some(editor) = app.get_webview("editor") {
            let _ = editor.eval(format!(
                "window.dispatchEvent(new CustomEvent('classy-drag',{{detail:{event}}}))"
            ));
        }
    });
}

#[tauri::command]
pub async fn desktop(webview: Webview, ticket: String, input: Value) -> Result<Value, String> {
    handle(webview, ticket, input)
        .await
        .map_err(|e| e.to_string())
}

async fn handle(view: Webview, ticket: String, input: Value) -> Result<Value> {
    let app = view.app_handle();
    let state = app.state::<Controls>();
    let origin = state.check(&view, &ticket)?;
    let login = app.state::<Login>();
    let string = |name: &str| input[name].as_str().context("Invalid request");
    match string("action")? {
        "download" => {
            ensure!(state.active(), "Close the current dialog first.");
            crate::files::download(app, string("name")?, string("text")?).await?;
        }
        "pendingWork" => {
            state.set_pending(
                &ticket,
                input["value"].as_bool().context("Invalid pending state")?,
            );
        }
        "ready" => state.loaded(app, input["dark"] == true)?,
        "incompatible" => state.incompatible(app, &ticket)?,
        "serverName" => {
            let shared = app.state::<tokio::sync::Mutex<crate::Registry>>();
            let registry = shared.lock().await;
            ensure!(registry.origin == origin, "Editor changed");
            return Ok(json!(registry.names.get(&origin)));
        }
        "signedOut" => {
            ensure!(state.active(), "Close the current dialog first.");
            crate::editor(app, &origin, crate::Start::Login(input["theme"].as_str()))?;
        }
        "cancel" => login.cancel(Some(string("challenge")?)),
        "about" | "server" | "sync" | "local" | "upload" | "openDrop" => {
            ensure!(state.active(), "Open Classy first.");
            match string("action")? {
                "about" => state.open(app, Overlay::About)?,
                "server" => state.open(app, Overlay::Server)?,
                "sync" => state.open(
                    app,
                    Overlay::Sync(crate::api::id(string("workspace")?)?.into()),
                )?,
                "openDrop" => {
                    app.state::<Files>().open_drop()?;
                    state.enter_local(app, "drop")?;
                }
                "local" => {
                    let command = input["command"]
                        .as_str()
                        .filter(|s| matches!(*s, "file" | "folder" | "preferences" | "newNote"))
                        .unwrap_or_default();
                    state.enter_local(app, command)?;
                }
                _ => {
                    return Ok(app
                        .state::<Files>()
                        .upload(app, &view, &ticket)
                        .await
                        .unwrap_or_else(|error| json!({"error":file_error(&error)})));
                }
            }
        }
        "status" => return crate::settings::summary(app, &origin, string("workspace")?).await,
        "signIn" => {
            ensure!(state.active(), "Open the sign-in screen.");
            return Ok(json!(
                login
                    .sign_in(&origin, string("provider")?, string("challenge")?)
                    .await?
            ));
        }
        _ => anyhow::bail!("Unknown command"),
    }
    Ok(Value::Null)
}

pub(crate) fn file_error(error: &anyhow::Error) -> &'static str {
    if let Some(io) = error.downcast_ref::<std::io::Error>() {
        return match io.kind() {
            std::io::ErrorKind::NotFound => "missing",
            std::io::ErrorKind::AlreadyExists => "exists",
            std::io::ErrorKind::PermissionDenied => "permission",
            _ => "failed",
        };
    }
    if error.is::<tokio::sync::TryLockError>() {
        return "busy";
    }
    if error.is::<reqwest::Error>() {
        return "server";
    }
    match error.to_string().as_str() {
        crate::api::SIGN_IN => "session",
        crate::api::SERVER_UNAVAILABLE => "server",
        "changed" => "changed",
        "copyChanged" => "copyChanged",
        "volume" => "volume",
        "image" => "image",
        "invalidName" => "invalidName",
        "missing" => "missing",
        "tooLarge" => "tooLarge",
        "folder" => "folder",
        _ => "failed",
    }
}

#[cfg(test)]
mod tests {
    use super::file_error;
    use std::io::{Error, ErrorKind};

    #[test]
    fn classifies_failures_without_exposing_private_details() {
        for (error, message) in [
            (anyhow::anyhow!(crate::api::SIGN_IN), "session"),
            (anyhow::anyhow!(crate::api::SERVER_UNAVAILABLE), "server"),
            (Error::from(ErrorKind::NotFound).into(), "missing"),
            (
                Error::from(ErrorKind::PermissionDenied).into(),
                "permission",
            ),
            (anyhow::anyhow!("unexpected private file name"), "failed"),
        ] {
            assert_eq!(file_error(&error), message);
        }
    }
}
