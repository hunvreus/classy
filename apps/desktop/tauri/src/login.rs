use anyhow::{Result, ensure};
use std::sync::Mutex;
use tokio::sync::oneshot;
use url::Url;

struct Pending {
    challenge: String,
    reply: oneshot::Sender<Result<Option<String>>>,
}

#[derive(Default)]
pub struct Login(Mutex<Option<Pending>>);

impl Login {
    pub fn pending(&self) -> bool {
        self.0.lock().unwrap().is_some()
    }

    pub fn cancel(&self, challenge: Option<&str>) {
        let mut active = self.0.lock().unwrap();
        if let Some(pending) = active.take_if(|p| challenge.is_none_or(|c| c == p.challenge)) {
            let _ = pending.reply.send(Ok(None));
        }
    }

    pub fn finish(&self, url: &Url) -> bool {
        let Some(result) = callback(url) else {
            return false;
        };
        let mut active = self.0.lock().unwrap();
        let Some(pending) = active.take_if(|p| p.challenge == result["challenge"]) else {
            return false;
        };
        let code = result["code"]
            .as_str()
            .map(|s| Some(s.into()))
            .ok_or_else(|| anyhow::anyhow!("Provider sign-in failed."));
        pending.reply.send(code).is_ok()
    }

    pub async fn sign_in(
        &self,
        origin: &str,
        provider: &str,
        challenge: &str,
    ) -> Result<Option<String>> {
        ensure!(
            matches!(provider, "google" | "github") && valid(challenge),
            "Invalid sign-in request"
        );
        let url = Url::parse(&format!(
            "{origin}/api/desktop/sign-in/{provider}?challenge={challenge}"
        ))?;
        let start = start_url(&url).ok_or_else(|| anyhow::anyhow!("Invalid sign-in request"))?;
        let (reply, wait) = oneshot::channel();
        {
            let mut active = self.0.lock().unwrap();
            ensure!(active.is_none(), "Sign-in is already in progress.");
            *active = Some(Pending {
                challenge: challenge.into(),
                reply,
            });
        }
        if let Err(err) = crate::launch_browser(&start) {
            self.cancel(Some(challenge));
            return Err(err.into());
        }
        match tokio::time::timeout(std::time::Duration::from_secs(120), wait).await {
            Ok(reply) => reply?,
            Err(_) => {
                self.cancel(Some(challenge));
                anyhow::bail!("Sign-in timed out. Please try again.")
            }
        }
    }
}

pub fn navigate(origin: &url::Origin, url: &Url) -> bool {
    &url.origin() == origin
        && url.username().is_empty()
        && url.password().is_none()
        && !url.path().starts_with("/api/desktop/sign-in/")
}

fn valid(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn start_url(url: &Url) -> Option<Url> {
    if !matches!(
        url.path(),
        "/api/desktop/sign-in/google" | "/api/desktop/sign-in/github"
    ) {
        return None;
    }
    let mut pairs = url.query_pairs();
    let (key, challenge) = pairs.next()?;
    if key != "challenge"
        || !valid(&challenge)
        || pairs.next().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let mut start = url.clone();
    start.query_pairs_mut().append_pair("client", "editor");
    Some(start)
}

pub fn callback(url: &Url) -> Option<serde_json::Value> {
    if url.scheme() != "app.classy.editor"
        || url.host_str() != Some("sign-in")
        || !url.path().is_empty()
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let mut pairs = url.query_pairs();
    let (key, challenge) = pairs.next()?;
    let (result, value) = pairs.next()?;
    if key != "challenge" || !valid(&challenge) || pairs.next().is_some() {
        return None;
    }
    let code = match result.as_ref() {
        "code" if valid(&value) => Some(value),
        "error" if value == "failed" => None,
        _ => return None,
    };
    Some(serde_json::json!({ "challenge": challenge, "code": code }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_expected_oauth_routes() {
        let code = "a".repeat(64);
        for provider in ["google", "github"] {
            let url = Url::parse(&format!(
                "https://example.org/api/desktop/sign-in/{provider}?challenge={code}"
            ))
            .unwrap();
            assert!(
                start_url(&url)
                    .unwrap()
                    .as_str()
                    .ends_with("&client=editor")
            );
        }
        let callback_url = format!("app.classy.editor://sign-in?challenge={code}&code={code}");
        assert_eq!(
            callback(&Url::parse(&callback_url).unwrap()),
            Some(serde_json::json!({"code": code, "challenge": code}))
        );
        let failed = format!("app.classy.editor://sign-in?challenge={code}&error=failed");
        assert!(callback(&Url::parse(&failed).unwrap()).unwrap()["code"].is_null());
        for bad in [
            callback_url.replace("editor", "drive"),
            callback_url.replace("sign-in", "other"),
            format!("{callback_url}&code=bad"),
            callback_url.replace("code=", "code=;"),
        ] {
            assert!(callback(&Url::parse(&bad).unwrap()).is_none());
        }
        assert!(!navigate(
            &Url::parse("https://classy.test").unwrap().origin(),
            &Url::parse("https://other.test").unwrap()
        ));
    }

    #[test]
    fn cancel_and_error_only_clear_the_matching_sign_in() {
        let login = Login::default();
        let start = |challenge: &str| {
            let (reply, wait) = oneshot::channel();
            *login.0.lock().unwrap() = Some(Pending {
                challenge: challenge.into(),
                reply,
            });
            wait
        };
        let first = "a".repeat(64);
        let second = "b".repeat(64);
        let stale = Url::parse(&format!(
            "app.classy.editor://sign-in?challenge={first}&code={second}"
        ))
        .unwrap();
        let failed = Url::parse(&format!(
            "app.classy.editor://sign-in?challenge={second}&error=failed"
        ))
        .unwrap();
        let mut attempt = start(&first);
        login.cancel(Some(&second));
        assert!(login.pending());
        login.cancel(Some(&first));
        assert_eq!(attempt.try_recv().unwrap().unwrap(), None);
        let mut attempt = start(&second);
        assert!(!login.finish(&stale));
        assert!(login.pending());
        assert!(login.finish(&failed));
        assert!(!login.finish(&failed));
        assert!(attempt.try_recv().unwrap().is_err());
        assert!(!login.pending());
    }
}
