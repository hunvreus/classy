// Compiled only by the isolated account integration test. No real Keychain, browser or user profile.
use super::*;
use serde_json::json;
use std::{io::BufRead, time::Duration};
use tauri::Webview;

#[cfg(target_os = "macos")]
pub fn visible() -> bool {
    std::env::var("CLASSY_TEST_VISIBLE").as_deref() == Ok("1")
}

pub fn initialize(app: &AppHandle) -> Result<()> {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(err) = exercise(&app) {
            eprintln!("Editor test failed: {err:#}");
            // The temporary draft must not block a failed test on a discard dialog.
            app.state::<Controls>().set_dirty(false);
            app.exit(1)
        }
    });
    Ok(())
}

fn evaluate(view: &Webview, expression: &str) -> Result<String> {
    let (send, receive) = std::sync::mpsc::channel();
    view.eval_with_callback(expression, move |value| {
        let _ = send.send(value);
    })?;
    Ok(receive.recv_timeout(Duration::from_secs(5))?)
}

fn wait(view: &Webview, condition: &str) -> Result<()> {
    eprintln!("Checking {} {condition}", view.label());
    for _ in 0..120 {
        // A navigation can discard an outstanding WebKit evaluation.
        if let Ok(value) = evaluate(view, &format!("Boolean({condition})"))
            && (value == "true" || value == "1")
        {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let current = evaluate(
        view,
        "[location.pathname,document.visibilityState,document.body?.innerText?.slice(0,240),typeof window.classyFiles,window.smokeError]",
    )?;
    anyhow::bail!(
        "Timed out waiting for {condition} in {}: {current}",
        view.label()
    )
}

fn wait_for_workspace(app: &AppHandle, controls: &Webview) -> Result<()> {
    // The sidebar can mount before the webview tells the host it is ready.
    wait(
        controls,
        "document.documentElement.hasAttribute('data-overlay') && !document.querySelector('[role=alertdialog], [role=dialog]')",
    )?;
    ensure!(app.state::<Controls>().active(), "Editor is not visible");
    Ok(())
}

fn open_local(editor: &Webview) -> Result<()> {
    editor.eval(
        "window.localResult = null; void window.classyLocal().then(() => window.localResult = true, error => window.localResult = String(error))",
    )?;
    wait(
        editor,
        "window.localResult !== null && window.localResult !== undefined",
    )?;
    let result = evaluate(editor, "window.localResult")?;
    ensure!(
        matches!(result.as_str(), "true" | "1"),
        "Open local files failed: {result}"
    );
    Ok(())
}

// Local Preferences keeps the editor mounted with its sidebar hidden.
const USER_BUTTON: &str = "[...document.querySelectorAll('[data-sidebar=footer] [data-slot=avatar]')].find(avatar => avatar.offsetWidth > 0)?.closest('button')";

fn user_action(view: &Webview, label: &str) -> Result<()> {
    wait(view, USER_BUTTON)?;
    view.eval(format!(
        "{USER_BUTTON}.dispatchEvent(new KeyboardEvent('keydown',{{key:'Enter',bubbles:true}}))"
    ))?;
    let action = format!(
        "[...document.querySelectorAll('[role=menuitem]')].find(item=>item.textContent.trim()==={})",
        json!(label)
    );
    wait(view, &action)?;
    view.eval(format!("{action}.click()"))?;
    Ok(())
}

fn close_server_list(controls: &Webview) -> Result<()> {
    // The dialog mounts before the saved servers and its actions arrive.
    let done = "[...document.querySelectorAll('[role=dialog] button:enabled')].find(b=>b.textContent==='Done')";
    wait(controls, done)?;
    controls.eval(format!("{done}.click()"))?;
    Ok(())
}

fn fill(view: &Webview, selector: &str, value: &str) -> Result<()> {
    let selector = json!(selector);
    wait(
        view,
        &format!("document.querySelector({selector} + ':enabled')"),
    )?;
    view.eval(format!(
        r#"
        (() => {{
            const field = document.querySelector({selector})
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, {})
            field.dispatchEvent(new Event('input', {{bubbles: true}}))
        }})()
    "#,
        json!(value)
    ))?;
    Ok(())
}

fn submit(view: &Webview, selector: &str, value: &str) -> Result<()> {
    fill(view, selector, value)?;
    let selector = json!(selector);
    let button = format!(
        "document.querySelector({selector})?.closest('form')?.querySelector('button[type=submit]:enabled')"
    );
    wait(view, &button)?;
    view.eval(format!("{button}.click()"))?;
    Ok(())
}

pub fn cold_open(app: &AppHandle) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let main = objc2::MainThreadMarker::new().context("AppKit requires the main thread")?;
        let panel = files::open_panel(main);
        ensure!(
            panel.canChooseDirectories()
                && panel.canChooseFiles()
                && panel.allowsMultipleSelection(),
            "The Mac picker must accept a mix of files and folders"
        );
    }
    let dir = std::path::PathBuf::from(std::env::var("CLASSY_TEST_DIR")?).canonicalize()?;
    let path = dir.join("Draft.md");
    std::fs::write(&path, b"Local draft\r\n")?;
    activate(app, [Url::from_file_path(&path).unwrap()]);
    Ok(())
}

fn search_folder(app: &AppHandle, controls: &Webview, dir: &std::path::Path) -> Result<()> {
    let notebook = dir.join("Notebook");
    let drafts = notebook.join("Drafts");
    std::fs::create_dir_all(&drafts)?;
    let interview = format!(
        "---\ntitle: \"Notes\\nPart one\\nPart two\"\nimage: ./{}.png\n---\nFound inside a closed folder",
        "photo-".repeat(24)
    );
    std::fs::write(drafts.join("Interview.md"), interview)?;
    app.state::<files::Files>().dropped(vec![notebook], false);
    bridge::local(app, "drop");
    wait(
        controls,
        r#"document.querySelector('[title$="Drafts"][aria-expanded="false"]')"#,
    )?;
    controls.eval(
        "[...document.querySelectorAll('[data-sidebar=header] button')].find(b=>b.textContent.startsWith('Search')).click()",
    )?;
    fill(controls, "[cmdk-input]", "interView")?;
    let result = "[...document.querySelectorAll('[cmdk-item]')].find(el=>el.textContent.includes('Interview.md'))";
    wait(controls, result)?;
    fill(controls, "[cmdk-input]", "Inside a closed")?;
    wait(
        controls,
        &format!("({result})?.textContent.includes('In contents')"),
    )?;
    controls.eval(format!("{result}.click()"))?;
    wait(
        controls,
        r#"document.querySelector('[title$="Interview.md"][data-active="true"]') && document.querySelector('.cm-content')?.innerText.includes('Found inside a closed folder')"#,
    )?;
    wait(
        controls,
        "document.querySelectorAll('.cm-property-value textarea').length === 2",
    )?;
    ensure!(
        evaluate(
            controls,
            "[...document.querySelectorAll('.cm-property-value textarea')].every(el => el.clientHeight > 28 && el.scrollHeight <= el.clientHeight + 1)"
        )? == "true",
        "Multiline text and wrapped image paths must fit in their property rows"
    );
    println!("Local search opened a nested file and revealed it in the sidebar");
    Ok(())
}

#[cfg(target_os = "macos")]
fn application_menu(app: &AppHandle, controls: &Webview) -> Result<()> {
    let menu = app.menu().context("Missing app menu")?;
    let menus = menu.items()?;
    let file = menus
        .get(1)
        .and_then(|item| item.as_submenu())
        .context("Missing File menu")?;
    let actions = file.items()?;
    ensure!(
        actions.iter().all(|item| item.id().as_ref() != "folder")
            && actions
                .get(1)
                .and_then(|item| item.as_menuitem())
                .context("Missing Open")?
                .text()?
                == "Open…",
        "Expected a single Open command"
    );
    wait(
        controls,
        r#"(() => {
      const buttons = [...document.querySelectorAll('[data-sidebar=header] button')].filter(b => b.textContent.startsWith('Open'))
      return buttons.length === 1 && buttons[0].textContent === 'Open…⌘O'
    })()"#,
    )?;
    let application = menus
        .first()
        .and_then(|entry| entry.as_submenu())
        .context("Missing Classy Editor menu")?;
    let items = application.items()?;
    for (id, title) in [
        ("about", "About Classy Editor"),
        ("server", "Change Server…"),
    ] {
        let item = items
            .iter()
            .find(|item| item.id().as_ref() == id)
            .and_then(|item| item.as_menuitem())
            .context("Missing Editor command")?;
        ensure!(
            item.is_enabled()? && item.text()? == title,
            "Unexpected menu item {id}"
        );
        mac_menu_action(app, item.id().as_ref());
        if id == "about" {
            wait(
                controls,
                &format!(
                    r#"(() => {{
                    const dialog = document.querySelector('[role=dialog]')
                    return dialog?.querySelector('img')?.naturalWidth && dialog.innerText.includes('Classy Editor')
                      && dialog.innerText.includes('Version ' + {}) && /© \d{{4}} Ronan Berder/.test(dialog.innerText)
                      && dialog.querySelector('time')?.dateTime && !dialog.querySelector('a')
                }})()"#,
                    json!(app.package_info().version.to_string()),
                ),
            )?;
        } else {
            wait(
                controls,
                "document.querySelector('[role=dialog] [role=radio]') && document.body.innerText.includes('Manage servers')",
            )?;
        }
        controls.eval("document.querySelector('[data-slot=dialog-close]').click()")?;
        wait(
            controls,
            "!document.querySelector('[role=dialog]') && document.querySelector('.cm-content')",
        )?;
    }
    println!("App menu opened About and Change Server over the offline editor");
    Ok(())
}

fn check_file_dates(controls: &Webview, path: &std::path::Path) -> Result<()> {
    let meta = path.metadata()?;
    let updated = meta
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)?
        .as_millis();
    let created = meta.created().is_ok();
    wait(
        controls,
        &format!("Date.parse(document.querySelector('header time')?.dateTime) === {updated}"),
    )?;
    controls.eval("document.querySelector('header time').click()")?;
    wait(
        controls,
        &format!(
            r#"(() => {{
        const info = document.querySelector('[aria-label="File details"][role="group"]')
        return info?.textContent.includes('Updated') && info.textContent.includes('Created') === {created}
    }})()"#
        ),
    )?;
    controls
        .eval(r#"document.querySelector('header button[aria-label="Close details"]').click()"#)?;
    // Hidden WebKit windows suspend the closing animation before Radix unmounts the tab.
    wait(
        controls,
        r#"(() => {
        const info = document.querySelector('[aria-label="File details"][role="group"]')
        return document.querySelector('header button[aria-label="Open details"]') &&
            (!info || (document.hidden && info.closest('[data-slot="collapsible-content"][data-state="closed"]')))
    })()"#,
    )?;
    Ok(())
}

fn first_save(app: &AppHandle, controls: &Webview) -> Result<()> {
    let target = app.state::<files::Directory>().0.join("Offline draft.md");
    bridge::local(app, "newNote");
    wait(
        controls,
        "document.querySelector('header h1')?.textContent === 'Untitled.md' && !document.querySelector('header time') && document.querySelector('.cm-placeholder')",
    )?;
    controls.eval("document.querySelector('.cm-content').focus();document.execCommand('insertText',false,'# Offline draft')")?;
    wait(
        controls,
        "document.querySelector('header h1')?.textContent === 'Offline draft.md'",
    )?;
    for _ in 0..100 {
        if app.state::<Controls>().dirty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    ensure!(
        app.state::<Controls>().dirty() && !target.exists(),
        "Draft must wait for Save"
    );
    for choice in ["Cancel", "Save"] {
        let handle = app.clone();
        let reply = tauri::async_runtime::spawn(async move {
            handle
                .state::<Controls>()
                .ask(&handle, "discard", &[])
                .await
        });
        let button = format!(
            "[...document.querySelectorAll('[role=alertdialog] button')].find(b=>b.textContent === '{}')",
            choice
        );
        wait(controls, &button)?;
        controls.eval(format!("{button}.click()"))?;
        let allow = tauri::async_runtime::block_on(reply)??;
        wait(controls, "!document.querySelector('[role=alertdialog]')")?;
        ensure!(allow == (choice == "Save"), "Incorrect close response");
        ensure!(
            app.state::<Controls>().dirty() != allow,
            "Incorrect quit warning"
        );
        ensure!(
            target.exists() == allow,
            "Unexpected destination after {choice}"
        );
    }
    wait(
        controls,
        "document.querySelector('header h1[title]')?.title.endsWith('Offline draft.md')",
    )?;
    check_file_dates(controls, &target)?;
    ensure!(
        std::fs::read_to_string(target)? == "# Offline draft",
        "First save lost text"
    );
    println!("Offline New Note, cancel close and save on close passed");
    Ok(())
}

fn save_and_wait(app: &AppHandle, view: &Webview) -> Result<()> {
    // Save is also disabled while writing. The actions menu reopens once the file is idle.
    bridge::local(app, "save");
    wait(
        view,
        "[...document.querySelectorAll('header button:disabled')].some(b => b.textContent === 'Save') && document.querySelector('header [aria-label=\"Local file actions\"]:enabled')",
    )
}

fn local_attachments(app: &AppHandle, view: &Webview, dir: &std::path::Path) -> Result<()> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let png = include_bytes!("../../../../public/assets/icon-192.png");
    bridge::local(app, "newNote");
    wait(
        view,
        "document.querySelector('.cm-placeholder') && document.querySelector('header h1')?.textContent === 'Untitled.md'",
    )?;
    view.eval(
        r#"
        window.localKey = key => document.querySelector('.cm-content').dispatchEvent(
            new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}))
        window.localKey('/')
    "#,
    )?;
    wait(
        view,
        r#"['Image', 'File', 'Divider'].every(label => [...document.querySelectorAll('.cm-slashMenuItem')].some(item => item.textContent === label))"#,
    )?;
    view.eval("window.localKey('Escape'); window.localKey('Backspace'); delete window.localKey")?;
    wait(
        view,
        "document.querySelector('.cm-placeholder') && !document.querySelector('.cm-slashMenu')",
    )?;
    view.eval(format!(r#"(() => {{
        const image = new File([Uint8Array.from(atob('{}'), c => c.charCodeAt(0))], 'clipboard.png', {{type:'image/png'}})
        const event = new Event('paste', {{bubbles:true, cancelable:true}})
        Object.defineProperty(event, 'clipboardData', {{value:{{files:[image]}}}})
        document.querySelector('.cm-content').dispatchEvent(event)
    }})()"#, STANDARD.encode(png)))?;
    wait(
        view,
        "document.querySelector('.cm-preview-image')?.naturalWidth > 0",
    )?;
    let report = dir.join("Report (1).pdf");
    std::fs::copy(dir.join("Preview.pdf"), &report)?;
    app.state::<files::Files>().dropped(vec![report], false);
    view.eval(
        r#"(() => {
        const rect = document.querySelector('.cm-content').getBoundingClientRect()
        const detail = [rect.left + 5, rect.top + 5].map(n => n * devicePixelRatio)
        window.dispatchEvent(new CustomEvent('classy-local-drop', {detail}))
    })()"#,
    )?;
    wait(
        view,
        "document.querySelector('.cm-content')?.innerText.includes('Report (1).pdf')",
    )?;
    wait(
        view,
        "[...document.querySelectorAll('header button:enabled')].some(b => b.textContent === 'Save')",
    )?;
    save_and_wait(app, view)?;
    let root = &app.state::<files::Directory>().0;
    let note = std::fs::read_to_string(root.join("Untitled.md"))?;
    let name = note
        .split("![")
        .nth(1)
        .and_then(|s| s.split(']').next())
        .context("Missing paste")?;
    ensure!(
        name.starts_with("image-") && std::fs::read(root.join(name))? == png,
        "Missing sibling image"
    );
    ensure!(
        note.contains("Report%20%281%29.pdf") && !note.contains("blob:"),
        "Missing relative file reference"
    );
    println!("First-save paste, inline local image and dropped file reference passed");
    Ok(())
}

fn policy_links(view: &Webview) -> Result<()> {
    let browser = std::path::PathBuf::from(std::env::var("CLASSY_TEST_DIR")?).join("browser.url");
    let current = view.url()?;
    for policy in ["terms", "privacy"] {
        let url = format!("https://classy.md/{policy}");
        if browser.exists() {
            std::fs::remove_file(&browser)?;
        }
        let link = format!(r#"document.querySelector('a[href="{url}"]')"#);
        wait(view, &link)?;
        view.eval(format!("{link}.click()"))?;
        for _ in 0..100 {
            if std::fs::read_to_string(&browser).as_deref().ok() == Some(url.as_str()) {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        ensure!(
            std::fs::read_to_string(&browser).ok() == Some(url) && view.url()? == current,
            "The {policy} link did not open externally from {}",
            view.label()
        );
        std::fs::remove_file(&browser)?;
    }
    println!("Policy links opened externally from {}", view.label());
    Ok(())
}

fn exercise(app: &AppHandle) -> Result<()> {
    let origin = std::env::var("CLASSY_TEST_ORIGIN")?;
    let dir = std::path::PathBuf::from(std::env::var("CLASSY_TEST_DIR")?).canonicalize()?;
    let controls = app.get_webview("controls").context("Missing controls")?;
    wait(
        &controls,
        "document.querySelector('header')?.innerText.includes('Draft.md') && document.querySelector('.cm-content')?.innerText.includes('Local draft')",
    )?;
    ensure!(
        app.get_webview("editor").is_none(),
        "Open With loaded a remote view"
    );
    wait(&controls, "!document.querySelector('[role=alertdialog]')")?;
    wait(
        &controls,
        &format!(
            "document.querySelector('header h1[title]')?.title === {}",
            json!(dunce::simplified(&dir.join("Draft.md")))
        ),
    )?;
    check_file_dates(&controls, &dir.join("Draft.md"))?;
    #[cfg(target_os = "macos")]
    application_menu(app, &controls)?;
    controls.eval(r#"
      window.send = (action, args={}) => window.__TAURI__.core.invoke('files',{input:{action,...args}})
      ;(async () => {
        const [file] = await send('list')
        if (file.name !== 'Draft.md' || file.path || file.url) throw Error('Unexpected local root')
        const {id} = file
        if ((await send('external',{id})).error !== 'failed') throw Error('External launch accepted')
        const {version,bytes} = await send('read',{id})
        if (atob(bytes) !== 'Local draft\r\n') throw Error('Unexpected local bytes')
        const first = await send('save',{id,version,text:'First save\r\n'})
        if (!first?.version) throw Error('First save failed')
        const saved = await send('save',{id,version:first.version,text:'Edited on disk\r\n'})
        if (!saved.version) throw Error('Save failed')
        if ((await send('save',{id,version,text:'Stale'})).error !== 'changed') throw Error('Stale save accepted')
        await send('remove',{id})
        if ((await send('read',{id})).error !== 'missing') throw Error('Access survived removal')
        if ((await send('path',{id})).error !== 'missing') throw Error('Path lookup survived removal')
        window.localOK = true
      })().catch(e => window.smokeError=String(e))
    "#)?;
    wait(&controls, "window.localOK")?;
    #[cfg(target_os = "macos")]
    if !visible() {
        let window = app.get_window("main").context("Missing test window")?;
        ensure!(!window.is_visible()?, "Test window appeared");
        // WebKit suspends animation frames for a hidden window. Keep PDF.js rendering.
        controls.eval(r#"
            window.smokeFrames = { requestAnimationFrame, cancelAnimationFrame }
            window.requestAnimationFrame = callback => setTimeout(() => callback(performance.now()), 16)
            window.cancelAnimationFrame = clearTimeout
        "#)?;
    }
    let preview = dir.join("Preview.pdf");
    std::fs::write(&preview, std::env::var("CLASSY_TEST_PDF")?)?;
    app.state::<files::Files>().dropped(vec![preview], false);
    bridge::local(app, "drop");
    wait(
        &controls,
        "document.querySelector('canvas')?.getContext('2d').getImageData(10, 10, 1, 1).data.join() === '255,0,0,255'",
    )?;
    #[cfg(target_os = "macos")]
    if !visible() {
        controls.eval("Object.assign(window, window.smokeFrames); delete window.smokeFrames")?;
    }
    wait(
        &controls,
        r#"document.querySelector('[title$="Preview.pdf"] svg[data-symbol="pdf-01"]')"#,
    )?;
    search_folder(app, &controls, &dir)?;
    let dropped = dir.join("Dropped.md");
    std::fs::write(&dropped, "Dropped locally\n\n".repeat(100))?;
    app.state::<files::Files>().dropped(vec![dropped], false);
    bridge::local(app, "drop");
    wait(
        &controls,
        "document.querySelector('header')?.innerText.includes('Dropped.md') && document.querySelector('.cm-content')?.innerText.includes('Dropped locally')",
    )?;
    let at_top = "getComputedStyle(document.querySelector('header')).borderBottomColor === 'rgba(0, 0, 0, 0)'";
    wait(&controls, at_top)?;
    controls.eval("document.querySelector('.cm-scroller').scrollTop = 48")?;
    wait(&controls, &format!("!({at_top})"))?;
    controls.eval("document.querySelector('.cm-scroller').scrollTop = 0")?;
    wait(&controls, at_top)?;
    bridge::local(app, "preferences");
    wait(
        &controls,
        "document.querySelector('h1:not(header h1)')?.textContent === 'Preferences' && [...document.querySelectorAll('button:disabled')].some(b => b.textContent === 'Account') && document.querySelector('#share-note-views:disabled') && document.querySelector('#show-editor-stats:enabled')",
    )?;
    wait(&controls, USER_BUTTON)?;
    controls.eval(
        "[...document.querySelectorAll('button')].find(b=>b.textContent==='Back to app').click()",
    )?;
    wait(
        &controls,
        "!document.querySelector('h1:not(header h1)') && !!document.querySelector('.cm-content')",
    )?;
    controls.eval("document.querySelector('.cm-content').focus();document.execCommand('insertText',false,'unsaved')")?;
    let save_enabled = "[...document.querySelectorAll('header button:enabled')].some(b => b.textContent === 'Save')";
    wait(&controls, save_enabled)?;
    ensure!(
        evaluate(
            &controls,
            "document.querySelector('header').innerText.includes('Unsaved')"
        )? == "false",
        "Unexpected unsaved label"
    );
    user_action(&controls, "Sign in")?;
    wait(
        &controls,
        "document.querySelector('[role=alertdialog]') && document.querySelector('.cm-content')",
    )?;
    ensure!(
        evaluate(
            &controls,
            "((d) => d.scrollWidth - d.clientWidth)(document.querySelector('[role=alertdialog]'))"
        )? == "0",
        "Discard dialog scrolls horizontally"
    );
    controls.eval(
        "[...document.querySelectorAll('button')].find(b=>b.textContent==='Cancel').click()",
    )?;
    wait(
        &controls,
        &format!("!document.querySelector('[role=alertdialog]') && {save_enabled}"),
    )?;
    save_and_wait(app, &controls)?;
    ensure!(
        std::fs::read_to_string(dir.join("Dropped.md"))?.contains("unsaved"),
        "Save did not reach disk"
    );
    println!(
        "Cold local launch, offline PDF, file access isolation, saves, conflict, drop, preferences and discard cancellation passed"
    );
    first_save(app, &controls)?;
    local_attachments(app, &controls, &dir)?;
    user_action(&controls, "Sign in")?;

    for _ in 0..120 {
        if app.get_webview("editor").is_some() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let view = app.get_webview("editor").with_context(|| {
        format!(
            "Editor failed to launch: {:?}",
            evaluate(&controls, "document.body.innerText")
        )
    })?;
    wait(
        &view,
        "document.querySelector('input[type=email]:enabled') && document.querySelector('footer button')",
    )?;
    // Wait for the first handoff before requesting a second navigation.
    wait_for_workspace(app, &controls)?;
    view.eval("localStorage.setItem('classy:theme','dark');document.documentElement.classList.add('dark')")?;
    wait(
        &controls,
        "document.documentElement.classList.contains('dark')",
    )?;
    // Capture what is actually rendered between documents, even on a fast local server.
    let sign_in_bounds = r#"Array.from(document.querySelectorAll(
        '[data-sign-in-form] > :is(img,button,hr,p), main section > div:first-child :is(input,button), footer button'
      ), el => {
        const { x, y, width, height } = el.getBoundingClientRect()
        // The center stays fixed as the server name replaces its placeholder.
        if (el.closest('footer')) return [Math.round(x + width / 2), y, height]
        return [x, y, width, height]
      })"#;
    controls.eval(format!("window.measureSignIn = () => {sign_in_bounds}"))?;
    evaluate(
        &controls,
        r#"(() => {
      const root = document.getElementById('root')
      const observer = new MutationObserver(() => {
        const form = root.querySelector('[data-sign-in-form]')
        if (!form) return
        window.loadingForm = form.querySelector('img').src.startsWith('data:') &&
          form.querySelector('input[type=email]:disabled') &&
          form.querySelectorAll('button:disabled').length === 3 &&
          form.querySelector('button:enabled')?.textContent.includes('Open local files') &&
          form.querySelectorAll('p a').length === 2 &&
          !!root.querySelector('[data-desktop-sign-in] > footer button:enabled')
        window.loadingBounds = window.measureSignIn()
        window.loadingBackground = getComputedStyle(document.body).backgroundColor
        observer.disconnect()
      })
      observer.observe(root, { subtree: true, childList: true })
      return true
    })()"#,
    )?;
    view.eval("window.beforeReload = true; location.reload()")?;
    wait(
        &view,
        "!window.beforeReload && document.documentElement.classList.contains('dark') && document.querySelector('footer button')",
    )?;
    wait(
        &controls,
        "window.loadingForm && window.loadingBackground !== 'rgba(0, 0, 0, 0)'",
    )?;
    wait(
        &controls,
        "document.documentElement.classList.contains('dark') && !document.querySelector('[data-sign-in-form]')",
    )?;
    wait(
        &view,
        "document.querySelector('footer')?.innerText.includes(location.host)",
    )?;
    wait(&controls, "window.loadingBounds?.length === 9")?;
    let loading = evaluate(&controls, "window.loadingBounds")?;
    let ready = evaluate(&view, sign_in_bounds)?;
    ensure!(
        loading == ready,
        "Sign-in layout moved: {loading} -> {ready}"
    );
    println!("Packaged and connected sign-in bounds match");
    policy_links(&view)?;
    view.eval("document.querySelector('footer button').click()")?;
    wait(
        &controls,
        &format!(
            "document.querySelector('[role=radio][aria-checked=true]')?.value === {} && document.querySelector('[role=dialog]') && document.documentElement.hasAttribute('data-overlay') && [document.documentElement,document.body].every(el=>getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)') && document.body.innerText.includes('Classy Cloud') && document.body.innerText.includes('app.classy.md') && !document.body.innerText.includes('Official') && getComputedStyle(document.querySelector('[role=radiogroup] bdi')).fontWeight === '500'",
            json!(origin)
        ),
    )?;
    controls.eval("document.querySelector(\"button[aria-label^='Rename ']\").click()")?;
    submit(&controls, "input[maxlength='64']", "Studio")?;
    wait(
        &controls,
        "document.querySelector('[role=radio][aria-checked=true]')?.getAttribute('aria-label')?.includes('Studio')",
    )?;
    close_server_list(&controls)?;
    wait(&controls, "!document.querySelector('[role=radio]')")?;
    wait(
        &view,
        "['Studio', location.host].every(value => document.querySelector('footer')?.innerText.includes(value))",
    )?;
    let saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dir.join("connections.json"))?)?;
    ensure!(
        saved["names"][&origin] == "Studio" && saved["origin"] == origin,
        "Unexpected renamed server"
    );
    println!("Packaged sign-in, server selection and rename passed");
    view.eval(r#"
    ;(async () => {
      if (window.classyFiles) throw Error('Local file operations exposed to the server')
      for (const command of ['settings', 'hosts', 'controls', 'files']) {
        let denied = false
        try { await window.__TAURI__.core.invoke(command, {action:'status',input:{action:'list'}}) }
        catch { denied = true }
        if (!denied) throw Error('Unexpected access to ' + command)
      }
      const result = await window.classyDesktopSignIn.postMessage({provider:'google',challenge:'a'.repeat(64)})
      window.authOK = result === 'b'.repeat(64)
    })().catch(e => window.smokeError=String(e))
    "#)?;
    let browser = dir.join("browser.url");
    for _ in 0..80 {
        if browser.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    ensure!(
        browser.is_file(),
        "Browser callback was not started. Active: {}, reason: {:?}",
        app.state::<Controls>().active(),
        evaluate(&view, "[location.href,window.smokeError]")
    );
    let challenge = "a".repeat(64);
    ensure!(
        std::fs::read_to_string(browser)?
            == format!("{origin}/api/desktop/sign-in/google?challenge={challenge}&client=editor")
    );
    let other = "c".repeat(64);
    let code = "b".repeat(64);
    activate(
        app,
        [Url::parse(&format!(
            "app.classy.editor://sign-in?challenge={other}&code={code}"
        ))?],
    );
    ensure!(app.state::<login::Login>().pending());
    activate(
        app,
        [Url::parse(&format!(
            "app.classy.editor://sign-in?challenge={challenge}&code={code}"
        ))?],
    );
    wait(&view, "window.authOK")?;
    println!("IPC isolation and simulated browser callback passed");
    submit(&view, "input[type=email]", "alice@classy.test")?;
    wait(&view, "document.querySelector('input[data-input-otp]')")?;
    let code = std::io::stdin()
        .lock()
        .lines()
        .next()
        .context("Expected test code")??;
    ensure!(
        code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit()),
        "Invalid test code"
    );
    submit(&view, "input[data-input-otp]", &code)?;
    println!("Submitted sign-in code from local test inbox");
    let servers =
        "document.querySelector('[data-sidebar=footer] [aria-label^=\"Manage servers, \"]')";
    wait(
        &view,
        &format!("location.pathname !== '/login' && !!{servers}"),
    )?;
    wait_for_workspace(app, &controls)?;
    let workspace = std::env::var("CLASSY_TEST_WORKSPACE")?;
    view.eval("void window.classyPendingWork(true).then(() => window.warnOnQuit = true)")?;
    wait(&view, "window.warnOnQuit")?;
    for quit in [false, true] {
        reload_or_quit(app, quit);
        let dialog = "document.querySelector('[role=alertdialog]')";
        let action = if quit { "Quit" } else { "Reload" };
        wait(
            &controls,
            &format!("{dialog}?.innerText.includes('{action} with pending changes?')"),
        )?;
        controls.eval(format!("{dialog}.querySelector('button').click()"))?;
        wait(&controls, &format!("!{dialog}"))?;
        ensure!(
            app.state::<Controls>().has_pending_work(),
            "Cancelled exit dropped warning"
        );
    }
    view.eval("void window.classyPendingWork(false).then(() => window.warnOnQuit = false)")?;
    wait(&view, "window.warnOnQuit === false")?;
    ensure!(
        !app.state::<Controls>().has_pending_work(),
        "Finished work blocked exit"
    );
    wait_for_workspace(app, &controls)?;
    open_local(&view)?;
    wait(&controls, "document.body.innerText.includes('Dropped.md')")?;
    wait(
        &controls,
        &format!("{servers}?.title === {}", json!(origin)),
    )?;
    controls.eval(format!("{servers}.click()"))?;
    wait(
        &controls,
        "document.querySelector('[role=dialog]') && document.querySelector('[data-sidebar=content]')",
    )?;
    close_server_list(&controls)?;
    wait(
        &controls,
        "!document.querySelector('[role=dialog]') && document.body.innerText.includes('Dropped.md')",
    )?;
    controls.eval(r#"
      ;(async () => {
        const invoke = (channel, action, data={}) => window.__TAURI__.core.invoke(channel,{action,input:{action,...data}})
        const { user, origin } = await invoke('settings','spaces')
        const workspace = WORKSPACE_ID
        const { permissions } = await invoke('settings','destination',{workspace,origin,owner:user})
        if (!permissions.canCreateRootEntries) throw Error('Missing workspace permissions')
        const {id} = (await invoke('files','list')).find(row => row.name === 'Dropped.md')
        const selection = {id,workspace,origin,owner:user}
        for (const other of [{owner:'other'}, {origin:'https://other.invalid'}]) {
          const rejected = await invoke('files','copy',{...selection,...other})
          if(rejected.error !== 'session') throw Error('Copied after account or server change')
        }
        const result = await invoke('files','copy',selection)
        if (result.created?.[0]?.kind !== 'note') throw Error('Local copy failed: '+JSON.stringify(result))
        window.copied = true
        await invoke('controls','workspace')
      })().catch(e=>window.smokeError=String(e))
    "#.replace("WORKSPACE_ID", &serde_json::to_string(&workspace)?))?;
    wait(&controls, &format!("window.copied && !{servers}"))?;
    ensure!(dir.join("Dropped.md").is_file(), "Copy removed original");
    println!("Local-to-workspace copy, owner and server checks passed");
    bridge::local(app, "preferences");
    wait(
        &view,
        "location.pathname === '/settings/preferences' && document.querySelector('h1')?.textContent === 'Preferences' && !document.body.innerText.includes('This computer')",
    )?;
    wait(&view, USER_BUTTON)?;
    bridge::navigate(app, &format!("/settings/workspaces/{workspace}"));
    wait(
        &view,
        "[...document.querySelectorAll('button')].some(b=>b.textContent==='Sync this workspace…')",
    )?;
    view.eval("[...document.querySelectorAll('button')].find(b=>b.textContent==='Sync this workspace…').click()")?;
    wait(
        &controls,
        "document.querySelector('[role=dialog] #directory') && !document.querySelector('#selection')",
    )?;
    println!("Desktop settings navigation and workspace file sync passed");
    controls.eval(
        include_str!("smoke.js").replace("WORKSPACE_ID", &serde_json::to_string(&workspace)?),
    )?;
    Ok(())
}

pub fn fixture(
    app: &AppHandle,
    action: &str,
    input: serde_json::Value,
) -> Result<serde_json::Value> {
    if action == "finish" {
        finish(app, input);
        return Ok(serde_json::Value::Null);
    }
    let root = std::path::PathBuf::from(std::env::var("CLASSY_TEST_DIR")?);
    let local = root.join("Classy/Replica/Parent/Nested").canonicalize()?;
    if action == "simulate_upload" {
        std::fs::write(local.join("Published.md"), "Note from desktop\n")?;
        std::fs::copy(local.join("Cover.png"), local.join("Uploaded.png"))?;
        return Ok(serde_json::Value::Null);
    }
    let file = local
        .read_dir()?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .find(|p| p.extension().is_some_and(|x| x == "md"))
        .context("Missing fixture")?;
    std::fs::rename(&file, root.join("held.md"))?;
    Ok(json!(dunce::simplified(&file)))
}

fn finish(app: &AppHandle, input: serde_json::Value) {
    if input == json!(true) {
        println!("Tauri account, folder sync, restore, pause, resume and disconnect passed");
        let app = app.clone();
        std::thread::spawn(move || match logout(&app) {
            Ok(()) => app.exit(0),
            Err(error) => {
                eprintln!("Sign-out test failed: {error:#}");
                app.exit(1)
            }
        });
    } else {
        eprintln!("Desktop lifecycle check failed: {input}");
        app.exit(1)
    }
}

fn logout(app: &AppHandle) -> Result<()> {
    let state = app.state::<Controls>();
    state.close(app)?;
    bridge::navigate(app, "/settings/account");
    let editor = app.get_webview("editor").context("Editor missing")?;
    wait(
        &editor,
        "document.documentElement.classList.contains('dark') && [...document.querySelectorAll('#danger button')].some(b=>b.textContent.trim()==='Sign out')",
    )?;
    if editor.url()?.host_str() == Some("localhost") {
        let controls = app.get_webview("controls").context("Missing controls")?;
        wait_for_workspace(app, &controls)?;
        open_local(&editor)?;
        wait(
            &controls,
            "document.querySelector('[aria-label^=\"Manage servers, \"]')",
        )?;
        user_action(&controls, "Sign out")?;
    } else {
        editor.eval("[...document.querySelectorAll('#danger button')].find(b=>b.textContent.trim()==='Sign out').click()")?;
    }
    for _ in 0..160 {
        if let Some(view) = app.get_webview("editor")
            && matches!(evaluate(&view, "Boolean(location.pathname === '/login' && document.querySelector('input[type=email]:enabled'))").as_deref(), Ok("true" | "1"))
        {
            let state = evaluate(&view, "[history.length,document.documentElement.classList.contains('dark'),document.documentElement.style.colorScheme]")?;
            println!("Fresh sign-in document: {state}");
            ensure!(matches!(evaluate(&view, "Boolean(history.length === 1 && document.documentElement.classList.contains('dark'))")?.as_str(), "true" | "1"), "Unexpected history or theme after sign out");
            wait(&view, "document.querySelector('footer')?.innerText.includes('Studio')")?;
            println!("Sign out returned to dark mode with no workspace history");
            return incompatible_server(app);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    anyhow::bail!("Did not return to sign-in")
}

// An older server returns a full HTML login page without a Classy app root.
fn incompatible_server(app: &AppHandle) -> Result<()> {
    use std::io::{Read, Write};
    let server = std::net::TcpListener::bind("127.0.0.1:0")?;
    let origin = format!("http://{}", server.local_addr()?);
    let (resume, retry) = std::sync::mpsc::channel();
    std::thread::spawn(move || -> std::io::Result<()> {
        for attempt in 0..2 {
            let (mut stream, _) = server.accept()?;
            stream.set_read_timeout(Some(Duration::from_secs(4)))?;
            let mut request = [0; 4096];
            let _ = stream.read(&mut request)?;
            if attempt == 1 {
                // Keep the retry pending until WebKit has displayed the loading toast.
                retry
                    .recv_timeout(Duration::from_secs(5))
                    .map_err(std::io::Error::other)?;
            }
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n<!doctype html><link rel=icon href=data:,><form>Sign in</form>")?;
        }
        Ok(())
    });
    app.state::<Mutex<Registry>>().blocking_lock().origin = origin.clone();
    let controls = app.get_webview("controls").context("No controls")?;
    let start = std::time::Instant::now();
    editor(app, &origin, Start::Home)?;
    let failure = r#"(() => {
        const error = document.querySelector('.toaster[data-x-position=right][data-y-position=bottom] [data-type=error]:not([data-removed=true])')
        return (!window.connectionToast || error === window.connectionToast) &&
          error?.querySelector('[data-title]')?.textContent === 'Couldn’t connect' &&
          !document.querySelector('main [data-sonner-toaster], main [role=status]') &&
          error.querySelector('button[data-variant=destructive][data-size=xs]:enabled')?.textContent === 'Retry' &&
          document.querySelector('footer button:enabled') &&
          document.querySelector('[data-sign-in-form] button:enabled')?.textContent.includes('Open local files')
    })()"#;
    wait(&controls, failure)?;
    controls.eval(
        r#"
        window.connectionToast = document.querySelector('[data-sonner-toast][data-type=error]')
        window.connectionToast.querySelector('button').click()
    "#,
    )?;
    wait(
        &controls,
        r#"window.connectionToast === document.querySelector('[data-sonner-toast][data-type=loading]') &&
           window.connectionToast.querySelector('[data-title]')?.textContent === 'Connecting…' &&
           !window.connectionToast.querySelector('button')"#,
    )?;
    resume.send(())?;
    wait(&controls, failure)?;
    ensure!(
        start.elapsed() < Duration::from_secs(7),
        "Waited for the fallback timeout"
    );
    println!(
        "Incompatible sign-in recovery and retry passed in {:?}",
        start.elapsed()
    );
    policy_links(&controls)?;
    Ok(())
}
