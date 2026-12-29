#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod api;
mod bridge;
mod controls;
mod credentials;
mod disk;
mod files;
#[cfg(target_os = "macos")]
mod finder;
mod hosts;
mod login;
#[cfg(not(target_os = "macos"))]
mod mount;
mod provider;
mod replica;
mod settings;
#[cfg(feature = "smoke")]
mod smoke;

use anyhow::{Context, Result, ensure};
use controls::Controls;
use replica::Registry;
use tauri::{
    AppHandle, LogicalPosition, Manager, WebviewUrl,
    ipc::CapabilityBuilder,
    webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder},
    window::WindowBuilder,
};
use tokio::sync::Mutex;
use url::Url;

fn origin(raw: &str) -> Result<String> {
    let url = Url::parse(raw)?;
    let host = url.host_str().context("Missing server")?;
    ensure!(
        !host.is_empty()
            && host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
            && !matches!(
                host,
                "tauri.localhost" | "ipc.localhost" | "asset.localhost"
            )
            && url.port() != Some(0)
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none()
            && (url.scheme() == "https"
                || (url.scheme() == "http" && matches!(host, "localhost" | "127.0.0.1"))),
        "Use an HTTPS origin or localhost"
    );
    Ok(url.origin().ascii_serialization())
}

enum Start<'a> {
    Home,
    Login(Option<&'a str>),
}

fn editor(app: &AppHandle, server: &str, start: Start<'_>) -> Result<()> {
    let server = origin(server)?;
    let mut url = Url::parse(&server)?;
    let theme = match start {
        Start::Home => None,
        Start::Login(theme) => {
            url.set_path("/login");
            theme.filter(|value| matches!(*value, "dark" | "light"))
        }
    };
    let allowed = url.origin();
    let ticket = uuid::Uuid::new_v4().to_string();
    let window = app.get_window("main").context("Window unavailable")?;
    app.state::<Controls>().begin(app, &server, &ticket)?;
    app.state::<login::Login>().cancel(None);
    if let Some(previous) = app.get_webview("editor") {
        previous.close()?;
    }
    // Rebuilding a webview resets history. Tauri keeps its permissions for the process lifetime.
    let grants = app.state::<Grants>();
    let mut origins = grants.0.lock().unwrap();
    if !origins.contains(&server) {
        app.add_capability(
            CapabilityBuilder::new(format!("editor-{ticket}"))
                .local(false)
                .webview("editor")
                .remote(format!("{server}/*"))
                .permission("allow-desktop"),
        )?;
        origins.insert(server.clone());
    }
    drop(origins);
    let script = include_str!("bridge.js")
        .replace(
            "__CLASSY_NATIVE_ABOUT__",
            if cfg!(target_os = "macos") {
                "true"
            } else {
                "false"
            },
        )
        .replace("__CLASSY_LOGIN_THEME__", &serde_json::to_string(&theme)?)
        .replace("__CLASSY_ORIGIN__", &serde_json::to_string(&server)?)
        .replace("__CLASSY_TICKET__", &serde_json::to_string(&ticket)?);
    let builder = WebviewBuilder::new("editor", WebviewUrl::External(url))
        .incognito(cfg!(feature = "smoke"))
        .background_color(app.state::<Controls>().background())
        .focused(false)
        .auto_resize()
        .initialization_script(script)
        .on_navigation(move |url| allow_navigation(url, login::navigate(&allowed, url)))
        .on_page_load(move |view, event| {
            if event.event() == PageLoadEvent::Started {
                let _ = view.state::<Controls>().loading(view.app_handle(), &ticket);
            }
        })
        .on_new_window(|url, _| {
            if url.as_str() == "mailto:contact@classy.md"
                || matches!(url.scheme(), "https" | "http")
                    && url.host().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
            {
                let _ = launch_browser(&url);
            }
            NewWindowResponse::Deny
        });
    let view = window.add_child(builder, LogicalPosition::new(0., 0.), window.inner_size()?)?;
    if !app.state::<Controls>().active() {
        view.hide()?;
    }
    // Keep the bundled, transparent dialog webview above the connected workspace.
    if let Some(controls) = app.get_webview("controls") {
        controls.reparent(&window)?;
    }
    bridge::drag_events(&view);
    Ok(())
}

fn show(app: &AppHandle) {
    if !app.state::<Controls>().started() {
        return;
    }
    #[cfg(all(feature = "smoke", target_os = "macos"))]
    if !smoke::visible() {
        return;
    }
    if let Some(window) = app.get_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        #[cfg(not(all(feature = "smoke", target_os = "macos")))]
        let _ = window.set_focus();
    }
}

fn activate(app: &AppHandle, urls: impl IntoIterator<Item = Url>) {
    let mut files = Vec::new();
    for url in urls {
        if url.scheme() == "file"
            && url.host_str().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && let Ok(path) = url.to_file_path()
            && files::markdown(&path)
        {
            files.push(path);
        } else {
            app.state::<login::Login>().finish(&url);
        }
    }
    if !files.is_empty() {
        app.state::<files::Files>().enqueue(files);
        bridge::local(app, "openWith");
    }
    show(app);
}

#[cfg(not(target_os = "macos"))]
fn arguments(app: &AppHandle, args: impl IntoIterator<Item = String>, cwd: &std::path::Path) {
    let urls = args.into_iter().skip(1).filter_map(|s| {
        if s.starts_with('-') {
            return None;
        }
        if s.starts_with("app.classy.editor:") || s.starts_with("file:") {
            return Url::parse(&s).ok();
        }
        Url::from_file_path(cwd.join(s)).ok()
    });
    activate(app, urls);
}

fn reload_or_quit(app: &AppHandle, quit: bool) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<Controls>();
        if state.has_pending_work() {
            show(&app);
            let action = if quit { "quit" } else { "reload" };
            if !state.confirm_exit(&app, action).await.unwrap_or(false) {
                return;
            }
        }
        if quit {
            app.exit(0);
        } else {
            let origin = app.state::<Mutex<Registry>>().lock().await.origin.clone();
            let _ = editor(&app, &origin, Start::Home);
        }
    });
}

#[cfg(target_os = "macos")]
fn mac_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    let menu = Menu::default(app)?;
    let items = menu.items()?;
    if let Some(file) = items.get(1).and_then(|item| item.as_submenu()) {
        for (id, label, shortcut) in [
            ("newNote", "New Note", "Cmd+N"),
            ("file", "Open…", "Cmd+O"),
            ("save", "Save", "Cmd+S"),
            ("saveAs", "Save As…", "Cmd+Shift+S"),
        ]
        .into_iter()
        .rev()
        {
            file.prepend(&MenuItem::with_id(app, id, label, true, Some(shortcut))?)?;
        }
        file.insert(&PredefinedMenuItem::separator(app)?, 2)?;
        file.insert(&PredefinedMenuItem::separator(app)?, 5)?;
    }
    if let Some(application) = items.first().and_then(|item| item.as_submenu()) {
        application.remove_at(0)?;
        application.prepend(&MenuItem::with_id(
            app,
            "about",
            "About Classy Editor",
            true,
            None::<&str>,
        )?)?;
        application.insert(
            &MenuItem::with_id(app, "preferences", "Preferences…", true, Some("Cmd+,"))?,
            2,
        )?;
        application.insert(
            &MenuItem::with_id(app, "server", "Change Server…", true, None::<&str>)?,
            3,
        )?;
        application.insert(&PredefinedMenuItem::separator(app)?, 4)?;
    }
    if let Some(view) = items.get(3).and_then(|item| item.as_submenu()) {
        view.prepend(&PredefinedMenuItem::separator(app)?)?;
        view.prepend(&MenuItem::with_id(
            app,
            "reload",
            "Reload",
            true,
            Some("Cmd+R"),
        )?)?;
    }
    Ok(menu)
}

#[cfg(target_os = "macos")]
fn mac_menu_action(app: &AppHandle, id: &str) {
    match id {
        "newNote" | "file" | "save" | "saveAs" => {
            show(app);
            bridge::local(app, id);
        }
        "reload" if app.state::<Controls>().active() => reload_or_quit(app, false),
        "preferences" => {
            show(app);
            bridge::local(app, "preferences");
        }
        id @ ("about" | "server") => {
            show(app);
            let overlay = if id == "about" {
                controls::Overlay::About
            } else {
                controls::Overlay::Server
            };
            let _ = app.state::<Controls>().open(app, overlay);
        }
        _ => {}
    }
}

fn setup(app: &mut tauri::App) -> Result<()> {
    #[cfg(all(feature = "smoke", target_os = "macos"))]
    app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
    #[cfg(not(feature = "smoke"))]
    let dir = app.path().app_config_dir()?;
    #[cfg(feature = "smoke")]
    let dir = std::path::PathBuf::from(std::env::var("CLASSY_TEST_DIR")?);
    classy_fs::mkdir(&dir)?;
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("lock"))?;
    fs2::FileExt::try_lock_exclusive(&lock)?;
    app.manage(lock);
    let mut config = Registry::load(dir.join("connections.json"), app.path().home_dir()?)?;
    #[cfg(feature = "smoke")]
    {
        config.origin = std::env::var("CLASSY_TEST_ORIGIN")?;
        config.root = dir.join("Classy");
    }
    config.origin = origin(&config.origin)?;
    config.hosts.retain(|s| origin(s).is_ok());
    app.manage(files::Directory(dir.join("local")));
    config.reconcile();
    app.manage(Mutex::new(config));
    let window = WindowBuilder::new(app, "main")
        .title("Classy Editor")
        .inner_size(1180., 790.)
        .min_inner_size(390., 400.)
        .visible(false);
    // Keep native test drafts from intercepting typing in other applications.
    #[cfg(all(feature = "smoke", target_os = "macos"))]
    let window = window.focused(false).focusable(false);
    let window = window.build()?;
    #[cfg(feature = "smoke")]
    smoke::cold_open(app.handle())?;
    let controls = WebviewBuilder::new("controls", WebviewUrl::App("index.html".into()))
        .initialization_script(format!(
            "window.classyNativeAbout = {};",
            cfg!(target_os = "macos")
        ))
        .incognito(cfg!(feature = "smoke"))
        .auto_resize()
        .transparent(true)
        .on_new_window(|url, _| {
            if packaged_link(&url) {
                let _ = launch_browser(&url);
            }
            NewWindowResponse::Deny
        })
        .on_navigation(|url| {
            let internal = matches!(
                (url.scheme(), url.host_str()),
                ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
            ) && matches!(url.path(), "/" | "/index.html");
            allow_navigation(url, internal)
        });
    // The hidden test window must keep running the sync lifecycle between IPC calls.
    #[cfg(all(feature = "smoke", target_os = "macos"))]
    let controls =
        controls.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    let view = window.add_child(controls, LogicalPosition::new(0., 0.), window.inner_size()?)?;
    bridge::drag_events(&view);
    #[cfg(target_os = "macos")]
    finder::watch(app.handle().clone());
    #[cfg(not(target_os = "macos"))]
    arguments(app.handle(), std::env::args(), &std::env::current_dir()?);
    #[cfg(feature = "smoke")]
    smoke::initialize(app.handle())?;
    Ok(())
}

#[cfg(not(feature = "smoke"))]
fn launch_browser(url: &Url) -> std::io::Result<()> {
    open::that_detached(url.as_str())
}

#[cfg(feature = "smoke")]
fn launch_browser(url: &Url) -> std::io::Result<()> {
    std::fs::write(
        std::path::Path::new(&std::env::var("CLASSY_TEST_DIR").unwrap()).join("browser.url"),
        url.as_str(),
    )
}

fn policy_link(url: &Url) -> bool {
    matches!(
        url.as_str(),
        "https://classy.md/terms" | "https://classy.md/privacy"
    )
}

// WebKit checks navigation before it asks for a new window, even for target="_blank".
fn allow_navigation(url: &Url, internal: bool) -> bool {
    if !internal && policy_link(url) {
        let _ = launch_browser(url);
    }
    internal
}

fn packaged_link(url: &Url) -> bool {
    policy_link(url)
        || matches!(
            url.as_str(),
            "https://classy.md/"
                | "https://classy.md/docs"
                | "https://classy.md/community"
                | "mailto:contact@classy.md"
        )
}

#[derive(Default)]
struct Grants(std::sync::Mutex<std::collections::HashSet<String>>);

fn main() {
    let builder = tauri::Builder::default()
        .manage(Grants::default())
        .manage(Controls::default())
        .manage(login::Login::default())
        .manage(files::Files::default());
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        arguments(app, args, std::path::Path::new(&cwd))
    }));
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(mac_menu)
        .on_menu_event(|app, event| mac_menu_action(app, event.id().as_ref()))
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let app = window.app_handle().clone();
                if !app.state::<Controls>().dirty() {
                    let _ = window.hide();
                    return;
                }
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<Controls>();
                    if !state.ask(&app, "discard", &[]).await.unwrap_or(false) {
                        return;
                    }
                    if state.dirty() {
                        // macOS keeps the window alive. Drop a discarded draft before hiding it.
                        if state.enter_local(&app, "close").is_err() {
                            return;
                        }
                        state.set_dirty(false);
                    }
                    if let Some(main) = app.get_window("main") {
                        let _ = main.hide();
                    }
                });
            }
        });
    #[cfg(not(target_os = "macos"))]
    let builder = builder.on_window_event(|window, event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event
            && window.state::<Controls>().has_pending_work()
        {
            api.prevent_close();
            reload_or_quit(window.app_handle(), true);
        }
    });
    builder
        .invoke_handler(tauri::generate_handler![
            bridge::desktop,
            files::files,
            controls::controls,
            settings::settings,
            hosts::hosts
        ])
        .setup(|app| setup(app).map_err(Into::into))
        .build(tauri::generate_context!())
        .expect("Classy startup failed")
        .run(|app, event| match event {
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => activate(app, urls),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => show(app),
            tauri::RunEvent::ExitRequested { api, .. }
                if app.state::<Controls>().has_pending_work() =>
            {
                api.prevent_exit();
                reload_or_quit(app, true);
            }
            tauri::RunEvent::Exit => {
                if let Ok(mut config) = app.state::<Mutex<Registry>>().try_lock() {
                    config.running.clear()
                }
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_exact_policy_urls_can_leave_the_webview_during_navigation() {
        for path in ["terms", "privacy"] {
            let url = Url::parse(&format!("https://classy.md/{path}")).unwrap();
            assert!(policy_link(&url));
        }
        for url in [
            "https://classy.md/terms?next=https://example.org",
            "https://classy.md/privacy#other",
            "https://classy.md.example.org/terms",
            "https://classy.md@other.test/terms",
            "http://classy.md/privacy",
            "https://classy.md/docs",
            "file:///terms",
        ] {
            assert!(!policy_link(&Url::parse(url).unwrap()));
        }
    }

    #[test]
    fn packaged_links_are_limited_to_policy_and_help_destinations() {
        for path in ["/", "/privacy", "/terms", "/docs", "/community"] {
            assert!(packaged_link(
                &Url::parse(&format!("https://classy.md{path}")).unwrap()
            ));
        }
        assert!(packaged_link(
            &Url::parse("mailto:contact@classy.md").unwrap()
        ));
        for url in [
            "https://example.org/docs",
            "https://classy.md/docs?query=test",
            "file:///test",
            "mailto:other@classy.md",
        ] {
            assert!(!packaged_link(&Url::parse(url).unwrap()));
        }
    }
    #[test]
    fn only_exact_origins() {
        for bad in [
            "https://*.example.org",
            "https://user:pass@site.org",
            "https://site.org/page",
            "http://tauri.localhost",
            "https://ipc.localhost",
            "http://classy.md",
            "file:///x",
            "https://a.org/?x=1",
        ] {
            assert!(origin(bad).is_err(), "{bad}");
        }
        assert_eq!(
            origin("https://EXAMPLE.org:443/").unwrap(),
            "https://example.org"
        );
        assert_eq!(
            origin("http://127.0.0.1:3210").unwrap(),
            "http://127.0.0.1:3210"
        );
    }
}
