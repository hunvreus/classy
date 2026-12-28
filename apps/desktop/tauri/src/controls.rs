use crate::{login::Login, replica::Registry};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Webview, window::Color};
use tokio::sync::oneshot;

struct Question {
    id: String,
    reply: oneshot::Sender<bool>,
    detail: Value,
}

pub enum Overlay {
    About,
    Server,
    Sync(String),
}

#[derive(Default)]
struct View {
    origin: String,
    ticket: String,
    ready: bool,
    attempt: u32,
    incompatible: bool,
    local: bool,
    overlay: Option<Overlay>,
    intent: Option<Value>,
    question: Option<Question>,
    dark: Option<bool>,
    dirty: bool,
    pending: bool,
}

#[derive(Default)]
pub struct Controls(Mutex<View>);

impl Controls {
    pub fn check(&self, webview: &Webview, ticket: &str) -> Result<String> {
        let url = webview.url()?;
        let state = self.0.lock().unwrap();
        ensure!(
            webview.label() == "editor"
                && state.ticket == ticket
                && !ticket.is_empty()
                && state.origin == url.origin().ascii_serialization(),
            "Editor changed"
        );
        Ok(state.origin.clone())
    }

    pub fn active(&self) -> bool {
        let state = self.0.lock().unwrap();
        state.ready && !state.local && state.overlay.is_none() && state.question.is_none()
    }

    pub fn local(&self) -> bool {
        self.0.lock().unwrap().local
    }

    pub fn modal(&self) -> bool {
        let state = self.0.lock().unwrap();
        state.overlay.is_some() || state.question.is_some()
    }

    pub fn started(&self) -> bool {
        self.0.lock().unwrap().dark.is_some()
    }

    pub fn background(&self) -> Color {
        if self.0.lock().unwrap().dark == Some(true) {
            Color(24, 25, 27, 255)
        } else {
            Color(255, 255, 255, 255)
        }
    }

    fn theme(&self, app: &AppHandle, dark: bool) -> Result<()> {
        if self.0.lock().unwrap().dark.replace(dark) == Some(dark) {
            return Ok(());
        }
        let color = self.background();
        if let Some(window) = app.get_window("main") {
            window.set_background_color(Some(color))?;
        }
        #[cfg(not(target_os = "macos"))]
        if let Some(view) = app.get_webview("editor") {
            let _ = view.set_background_color(Some(color));
        }
        Ok(())
    }

    pub fn dirty(&self) -> bool {
        self.0.lock().unwrap().dirty
    }

    pub fn set_pending(&self, ticket: &str, pending: bool) {
        let mut state = self.0.lock().unwrap();
        if state.ticket == ticket {
            state.pending = pending;
        }
    }

    pub fn has_pending_work(&self) -> bool {
        let state = self.0.lock().unwrap();
        state.pending || state.dirty
    }

    // Local files and the connected workspace can both have work in progress.
    // Only the local view can offer Save or Save As.
    pub async fn confirm_exit(&self, app: &AppHandle, action: &str) -> Result<bool> {
        let pending = self.0.lock().unwrap().pending;
        if pending && !self.ask(app, action, &[]).await? {
            return Ok(false);
        }
        if self.dirty() && !self.ask(app, "discard", &[]).await? {
            return Ok(false);
        }
        let mut state = self.0.lock().unwrap();
        if !pending && state.pending {
            return Ok(false);
        }
        state.pending = false;
        state.dirty = false;
        Ok(true)
    }

    pub fn set_dirty(&self, dirty: bool) {
        self.0.lock().unwrap().dirty = dirty;
    }

    pub fn begin(&self, app: &AppHandle, origin: &str, ticket: &str) -> Result<()> {
        {
            let mut state = self.0.lock().unwrap();
            ensure!(
                state.question.is_none() && !state.dirty,
                "Finish editing the local file first."
            );
            app.state::<crate::files::Files>().reset_upload();
            *state = View {
                origin: origin.into(),
                ticket: ticket.into(),
                attempt: state.attempt.wrapping_add(1),
                dark: state.dark,
                ..Default::default()
            };
        }
        self.render(app)
    }

    pub fn loading(&self, app: &AppHandle, ticket: &str) -> Result<()> {
        {
            let mut state = self.0.lock().unwrap();
            if !state.ready || state.ticket != ticket {
                return Ok(());
            }
            state.ready = false;
            state.pending = false;
            state.incompatible = false;
            state.attempt = state.attempt.wrapping_add(1);
        }
        app.state::<Login>().cancel(None);
        self.render(app)
    }

    pub fn incompatible(&self, app: &AppHandle, ticket: &str) -> Result<()> {
        {
            let mut state = self.0.lock().unwrap();
            if state.ticket != ticket || state.ready || state.local {
                return Ok(());
            }
            state.incompatible = true;
        }
        self.notify(app)?;
        Ok(())
    }

    pub fn loaded(&self, app: &AppHandle, dark: bool) -> Result<()> {
        if !self.local() {
            self.theme(app, dark)?;
        }
        let already_visible = std::mem::replace(&mut self.0.lock().unwrap().ready, true);
        if already_visible {
            // Theme changes must not move keyboard focus or replay a pending file.
            self.notify(app)?;
            return Ok(());
        }
        self.render(app)
    }

    pub fn enter_local(&self, app: &AppHandle, action: &str) -> Result<()> {
        {
            let mut state = self.0.lock().unwrap();
            ensure!(
                state.question.is_none() && state.overlay.is_none(),
                "Close the current dialog first."
            );
            state.local = true;
            if !action.is_empty() {
                state.intent = Some(json!({"id":uuid::Uuid::new_v4().to_string(),"action":action}));
            }
        }
        app.state::<Login>().cancel(None);
        self.render(app)
    }

    fn workspace(&self, app: &AppHandle, path: Option<&str>) -> Result<()> {
        let (ready, origin) = {
            let mut state = self.0.lock().unwrap();
            ensure!(
                !state.dirty && state.question.is_none(),
                "Save or discard your changes first."
            );
            state.local = false;
            state.overlay = None;
            (state.ready, state.origin.clone())
        };
        if !ready {
            return crate::editor(app, &origin, crate::Start::Home);
        }
        self.render(app)?;
        if let Some(path) = path {
            crate::bridge::navigate(app, path);
        }
        Ok(())
    }

    // Run sign-out in the connected view so it can check pending drafts and clear its caches.
    fn sign_out(&self, app: &AppHandle) -> Result<()> {
        ensure!(
            self.local() && self.0.lock().unwrap().ready,
            "No connected workspace"
        );
        let view = app.get_webview("editor").context("Editor unavailable")?;
        self.workspace(app, None)?;
        view.eval("window.dispatchEvent(new Event('classy-sign-out'))")?;
        Ok(())
    }

    pub fn open(&self, app: &AppHandle, overlay: Overlay) -> Result<()> {
        ensure!(!app.state::<Login>().pending(), "Sign-in is in progress.");
        {
            let mut state = self.0.lock().unwrap();
            ensure!(
                state.question.is_none() && state.overlay.is_none(),
                "Close the current dialog first."
            );
            state.overlay = Some(overlay);
        }
        self.render(app)
    }

    pub fn close(&self, app: &AppHandle) -> Result<()> {
        let closed = {
            let mut state = self.0.lock().unwrap();
            ensure!(state.question.is_none(), "Answer the prompt first.");
            state.overlay.take()
        };
        self.render(app)?;
        if matches!(closed, Some(Overlay::Server | Overlay::Sync(_)))
            && let Some(view) = app.get_webview("editor")
        {
            let _ = view.eval("window.dispatchEvent(new Event('classy-sync'))");
        }
        if app.state::<crate::files::Files>().pending() {
            self.enter_local(app, "openWith")?;
        }
        Ok(())
    }

    fn notify(&self, app: &AppHandle) -> Result<(Webview, bool, bool)> {
        let (editor, modal, data) = {
            let mut state = self.0.lock().unwrap();
            let screen = if state.local {
                "local"
            } else if state.ready {
                "editor"
            } else {
                "loading"
            };
            let intent = state.intent.take();
            let prompt = state.question.as_ref().map(|q| &q.detail);
            let (overlay, workspace) = match &state.overlay {
                Some(Overlay::About) => (Some("about"), None),
                Some(Overlay::Server) => (Some("server"), None),
                Some(Overlay::Sync(id)) => (Some("sync"), Some(id)),
                None => (None, None),
            };
            (
                screen == "editor",
                prompt.is_some() || state.overlay.is_some(),
                json!({"screen":screen,"host":state.origin,"dark":state.dark,"prompt":prompt,
                     "attempt": state.attempt, "incompatible":state.incompatible,
                     "connected":state.ready,"overlay":overlay,"workspace":workspace,"intent":intent}),
            )
        };
        let controls = app
            .get_webview("controls")
            .context("Controls unavailable")?;
        controls.eval(format!(
            "window.dispatchEvent(new CustomEvent('classy-controls', {{detail:{data}}}))"
        ))?;
        Ok((controls, editor, modal))
    }

    fn render(&self, app: &AppHandle) -> Result<()> {
        let (controls, editor, modal) = self.notify(app)?;
        if let Some(view) = app.get_webview("editor") {
            if editor {
                view.show()?;
                if !modal {
                    controls.hide()?;
                    view.set_focus()?;
                    return Ok(());
                }
            } else {
                view.hide()?;
            }
        }
        controls.show()?;
        controls.set_focus()?;
        Ok(())
    }

    fn answer(&self, id: &str, allow: bool) {
        let mut state = self.0.lock().unwrap();
        if let Some(q) = state.question.take_if(|q| q.id == id) {
            let _ = q.reply.send(allow);
        }
    }

    pub async fn ask(
        &self,
        app: &AppHandle,
        action: &str,
        paths: &[std::path::PathBuf],
    ) -> Result<bool> {
        let id = uuid::Uuid::new_v4().to_string();
        let (reply, wait) = oneshot::channel();
        {
            let mut state = self.0.lock().unwrap();
            ensure!(state.question.is_none(), "Another prompt is open.");
            let paths: Vec<_> = paths.iter().map(|path| dunce::simplified(path)).collect();
            let detail = json!({"id":id,"action":action,"paths":paths});
            state.question = Some(Question {
                id: id.clone(),
                reply,
                detail,
            });
        }
        if let Err(err) = self.render(app) {
            self.answer(&id, false);
            return Err(err);
        }
        // Only upload grants expire. Save As and quit prompts are user-paced.
        let allowed = if action != "upload" {
            wait.await.unwrap_or(false)
        } else {
            matches!(
                tokio::time::timeout(std::time::Duration::from_secs(180), wait).await,
                Ok(Ok(true))
            )
        };
        self.answer(&id, false);
        self.render(app)?;
        Ok(allowed)
    }
}

#[tauri::command]
pub async fn controls(webview: Webview, action: String, input: Value) -> Result<(), String> {
    if webview.label() != "controls" {
        return Err("Invalid view".into());
    }
    let app = webview.app_handle();
    let state = app.state::<Controls>();
    match action.as_str() {
        "start" | "retry" => {
            if state.active() {
                return state.render(app).map_err(|e| e.to_string());
            }
            let origin = app
                .state::<tokio::sync::Mutex<Registry>>()
                .lock()
                .await
                .origin
                .clone();
            let start = action == "start";
            if start {
                state
                    .theme(app, input["dark"] == true)
                    .map_err(|e| e.to_string())?;
            }
            let pending = app.state::<crate::files::Files>().pending();
            let result = if start && (pending || input["local"] == true || state.local()) {
                state.0.lock().unwrap().origin = origin;
                state.enter_local(app, if pending { "openWith" } else { "" })
            } else {
                crate::editor(app, &origin, crate::Start::Home)
            };
            if start {
                crate::show(app);
            }
            result
        }
        "close" => state.close(app),
        "local" => state.enter_local(app, ""),
        "workspace" => state.workspace(app, input["path"].as_str()),
        "signOut" => state.sign_out(app),
        "server" => state.open(app, Overlay::Server),
        "about" => state.open(app, Overlay::About),
        "theme" => state.theme(app, input["dark"] == true),
        "answer" => {
            state.answer(
                input["id"].as_str().unwrap_or_default(),
                input["allow"] == true,
            );
            Ok(())
        }
        _ => return Err("Unknown action".into()),
    }
    .map_err(|e| e.to_string())
}
