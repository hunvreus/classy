use anyhow::{Context, Result, ensure};
use reqwest::{Client, Method};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, webview::Cookie};
use url::Url;

pub const SIGN_IN: &str = "Sign in to Classy first";
pub const SERVER_UNAVAILABLE: &str = "Couldn’t reach the Classy server";

pub struct Session {
    client: Client,
    origin: String,
    cookies: String,
    pub user: String,
    pub profile: Value,
}

pub fn id(s: &str) -> Result<&str> {
    ensure!(
        !s.is_empty()
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')),
        "Invalid identifier"
    );
    Ok(s)
}

fn session_cookie(url: &Url, cookies: &[Cookie<'_>]) -> Result<String> {
    let mut matches = cookies.iter().filter(|cookie| {
        let secure = cookie.secure() == Some(true);
        let name = match cookie.name() {
            "classy-auth.session_token" => true,
            "__Secure-classy-auth.session_token" => secure,
            _ => false,
        };
        name && cookie.domain() == url.host_str()
            && cookie.path() == Some("/")
            && (!secure || url.scheme() == "https")
            && !cookie.value().is_empty()
            && !cookie.value().contains([';', '\r', '\n'])
    });
    let cookie = matches.next().context(SIGN_IN)?;
    ensure!(matches.next().is_none(), SIGN_IN);
    Ok(format!("{}={}", cookie.name(), cookie.value()))
}

impl Session {
    pub fn cookies(app: &AppHandle, origin: &str) -> Result<String> {
        let editor = app.get_webview("editor").context("Open Classy first")?;
        let url = Url::parse(&format!("{origin}/api/user"))?;
        // WKWebView's URL filter compares domain() (None for IPs) to the cookie host.
        let cookies = if cfg!(target_os = "macos") && url.domain().is_none() {
            editor.cookies()?
        } else {
            editor.cookies_for_url(url.clone())?
        };
        session_cookie(&url, &cookies)
    }
    pub async fn current(app: &AppHandle, origin: &str) -> Result<Self> {
        Self::from_cookies(origin, Self::cookies(app, origin)?).await
    }
    pub async fn from_cookies(origin: &str, cookies: String) -> Result<Self> {
        let client = Client::builder()
            .timeout(std::time::Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        let mut session = Self {
            client,
            origin: origin.to_string(),
            cookies,
            user: String::new(),
            profile: Value::Null,
        };
        let profile = session.get("user").await?;
        session.profile = json!({"name":profile["name"], "handle":profile["handle"]});
        session.user = profile["id"].as_str().context(SIGN_IN)?.into();
        Ok(session)
    }
    pub async fn get(&self, path: &str) -> Result<Value> {
        self.request(Method::GET, path, Value::Null).await
    }
    pub async fn upload(
        &self,
        workspace: &str,
        folder: Option<&str>,
        name: String,
        bytes: Vec<u8>,
    ) -> Result<Value> {
        let part = reqwest::multipart::Part::bytes(bytes).file_name(name);
        let body = reqwest::multipart::Form::new()
            .text(
                "destinationFolderId",
                folder.map(id).transpose()?.unwrap_or("").to_owned(),
            )
            .part("files", part);
        let response = self
            .client
            .post(format!(
                "{}/api/workspaces/{}/uploads",
                self.origin,
                id(workspace)?
            ))
            .header("Cookie", &self.cookies)
            .header("Origin", &self.origin)
            .header("X-Classy-Account", &self.user)
            .multipart(body)
            .send()
            .await?;
        ensure!(response.status() != 401, SIGN_IN);
        Ok(response.error_for_status()?.json().await?)
    }

    pub async fn revoke(&self, device: &str) -> Result<()> {
        self.request(
            Method::DELETE,
            &format!("sync/devices/{}", id(device)?),
            Value::Null,
        )
        .await?;
        Ok(())
    }
    pub async fn issue(&self, workspace: &str, folder: Option<&str>) -> Result<(String, String)> {
        let mut body = json!({"name":"Classy Editor"});
        if let Some(folder) = folder {
            body["folder"] = json!(id(folder)?)
        }
        let value = self
            .request(
                Method::POST,
                &format!("sync/trees/{}/devices", id(workspace)?),
                body,
            )
            .await?;
        let device = id(value["id"].as_str().context("No device ID")?)?;
        let token = value["token"].as_str().context("No device token")?;
        ensure!(
            token.starts_with("clsy_sync_") && !token.contains(['\r', '\n']),
            "Bad device token"
        );
        Ok((device.into(), token.into()))
    }
    async fn request(&self, method: Method, path: &str, body: Value) -> Result<Value> {
        let mut req = self
            .client
            .request(method, format!("{}/api/{path}", self.origin))
            .header("Cookie", &self.cookies)
            .header("Origin", &self.origin);
        if !self.user.is_empty() {
            req = req.header("X-Classy-Account", &self.user)
        }
        if !body.is_null() {
            req = req.json(&body)
        }
        let response = req.send().await?;
        ensure!(response.status() != 401, SIGN_IN);
        ensure!(
            !response.status().is_server_error() && response.status() != 429,
            SERVER_UNAVAILABLE
        );
        ensure!(
            response.status().is_success(),
            "Sign in and check access ({})",
            response.status()
        );
        if response.status() == 204 {
            return Ok(Value::Null);
        }
        Ok(response.json().await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_only_the_current_hosts_root_session() -> Result<()> {
        let ip = Url::parse("http://127.0.0.1:3210/api/user")?;
        let named = Url::parse("http://localhost:3210/api/user")?;
        let cookie = |host, value| {
            Cookie::build(("classy-auth.session_token", value))
                .domain(host)
                .path("/")
                .build()
        };
        let local = cookie("localhost", "named");
        let address = cookie("127.0.0.1", "ip");
        let mut nested = address.clone();
        nested.set_path("/other");
        let protected = Cookie::build(("__Secure-classy-auth.session_token", "private"))
            .domain("127.0.0.1")
            .path("/")
            .secure(true)
            .build();
        let cookies = [local, nested, protected.clone(), address.clone()];
        assert_eq!(
            session_cookie(&ip, &cookies)?,
            "classy-auth.session_token=ip"
        );
        assert_eq!(
            session_cookie(&named, &cookies)?,
            "classy-auth.session_token=named"
        );
        assert!(session_cookie(&ip, &cookies[..3]).is_err());
        for invalid in ["", "other; extra=1", "bad\r\nheader"] {
            assert!(session_cookie(&ip, &[cookie("127.0.0.1", invalid)]).is_err());
        }
        assert!(session_cookie(&named, &[cookie("sub.localhost", "foreign")]).is_err());
        assert!(session_cookie(&ip, &[address.clone(), address]).is_err());
        assert_eq!(
            session_cookie(&Url::parse("https://127.0.0.1")?, &[protected])?,
            "__Secure-classy-auth.session_token=private"
        );
        Ok(())
    }
}
