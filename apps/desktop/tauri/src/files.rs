use crate::{
    controls::Controls,
    disk::{self, Catalog, Entry, LIMIT},
};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    time::Instant,
};
use tauri::{AppHandle, Manager, Webview};
use tokio::sync::Mutex as AsyncMutex;

pub struct Directory(pub PathBuf);

pub fn markdown(path: &Path) -> bool {
    path.is_absolute()
        && path.extension().and_then(|s| s.to_str()).is_some_and(|s| {
            ["md", "markdown", "mdown"]
                .iter()
                .any(|ext| s.eq_ignore_ascii_case(ext))
        })
}

#[derive(Default)]
pub struct Files {
    catalog: AsyncMutex<Option<Catalog>>,
    pending: Mutex<Vec<PathBuf>>,
    dropped: Mutex<Option<(Instant, Vec<PathBuf>)>>,
    staged: Mutex<Option<(String, Vec<PathBuf>)>>,
    remote: Mutex<Option<(Instant, Vec<PathBuf>)>>,
}

impl Files {
    pub fn reset_upload(&self) {
        self.remote.lock().unwrap().take();
    }

    pub fn pending(&self) -> bool {
        !self.pending.lock().unwrap().is_empty()
    }

    pub fn enqueue(&self, paths: Vec<PathBuf>) {
        let mut pending = self.pending.lock().unwrap();
        for path in paths {
            if markdown(&path) && !pending.contains(&path) {
                pending.push(path);
            }
        }
    }

    pub fn dropped(&self, paths: Vec<PathBuf>, remote: bool) {
        let slot = if remote { &self.remote } else { &self.dropped };
        *slot.lock().unwrap() = Some((Instant::now(), paths));
    }

    fn take_drop(&self, remote: bool) -> Result<Vec<PathBuf>> {
        let slot = if remote { &self.remote } else { &self.dropped };
        let (time, paths) = slot.lock().unwrap().take().context("missing")?;
        ensure!(time.elapsed().as_secs() < 10, "missing");
        Ok(paths)
    }

    pub fn open_drop(&self) -> Result<()> {
        let paths = self.take_drop(true)?;
        self.dropped(paths, false);
        Ok(())
    }

    // The connected view may only receive the current, explicitly confirmed upload.
    pub async fn upload(&self, app: &AppHandle, view: &Webview, ticket: &str) -> Result<Value> {
        let paths = selections(self.take_drop(true)?)?;
        ensure!(
            !paths.is_empty() && paths.iter().all(|p| p.is_file()),
            "folder"
        );
        let controls = app.state::<Controls>();
        if !controls.ask(app, "upload", &paths).await? {
            return Ok(Value::Null);
        }
        controls.check(view, ticket)?;
        tauri::async_runtime::spawn_blocking(move || upload(paths)).await?
    }

    async fn request(&self, app: &AppHandle, input: Value) -> Result<Value> {
        let field = |name: &str| input[name].as_str().context("failed");
        let action = field("action")?;
        let controls = app.state::<Controls>();
        ensure!(controls.local(), "Open Local files first.");
        if action == "dirty" {
            controls.set_dirty(field("value")? == "true");
            return Ok(json!(true));
        }
        let mut active = self.catalog.lock().await;
        if active.is_none() {
            let scope = app.state::<Directory>().0.join("roots.json");
            *active = Some(Catalog::load(scope)?);
        }
        let files = active.as_mut().context("failed")?;
        match action {
            "list" => return Ok(json!(files.list())),
            "textMatches" => {
                let ids: Vec<Value> = serde_json::from_str(field("ids")?)?;
                return files.text_matches(&ids, field("query")?);
            }
            "download" => {
                download(app, field("name")?, field("text")?).await?;
                return Ok(Value::Null);
            }
            "stageDrop" => {
                let token = uuid::Uuid::new_v4().to_string();
                *self.staged.lock().unwrap() = Some((token.clone(), self.take_drop(false)?));
                return Ok(json!(token));
            }
            "saveNew" => {
                // A folder chosen when the draft was started is only a suggestion.
                // It may have moved before the first save.
                let parent = input["parent"]
                    .as_str()
                    .and_then(|id| files.get(id).ok())
                    .filter(|entry| entry.folder && entry.check().is_ok());
                let directory = parent.as_ref().map(|entry| entry.path.as_path());
                let name = draft_name(field("name")?);
                let Some(path) = destination(app, directory, name, true).await else {
                    return Ok(Value::Null);
                };
                return files.save_as(&path, field("text")?.as_bytes(), None);
            }
            "folder" | "file" => {
                let Some(paths) = pick(app, action == "folder").await? else {
                    return Ok(Value::Null);
                };
                let paths = selections(paths)?;
                return add(files, paths);
            }
            "openWith" => {
                let paths = std::mem::take(&mut *self.pending.lock().unwrap());
                return open_with(files, paths);
            }
            "drop" => return add(files, selections(self.take_drop(false)?)?),
            _ => {}
        }

        let item = source(files, field("id")?, action)?;
        if action == "remove" {
            files.remove(&item)?;
            return Ok(json!(true));
        }
        match action {
            "referenceAvailable" if markdown(&item.path) => {
                Ok(json!(files.reference_available(&item, field("path")?)))
            }
            "reference" if markdown(&item.path) => files.reference(&item, field("path")?),
            "paste" if markdown(&item.path) => {
                let data = field("bytes")?;
                ensure!(data.len() <= LIMIT.div_ceil(3) * 4, "tooLarge");
                Ok(json!(files.paste(
                    &item,
                    field("mime")?,
                    &STANDARD.decode(data)?
                )?))
            }
            "attach" if markdown(&item.path) => {
                let paths = if let Some(token) = input["token"].as_str() {
                    let (key, paths) = self.staged.lock().unwrap().take().context("missing")?;
                    ensure!(key == token, "missing");
                    paths
                } else {
                    let mut picker = rfd::AsyncFileDialog::new()
                        .set_parent(&app.get_window("main").context("missing")?)
                        .set_directory(dunce::simplified(item.path.parent().context("missing")?));
                    if field("mode")? == "image" {
                        picker = picker.add_filter(
                            "Images",
                            &["avif", "bmp", "gif", "jpeg", "jpg", "png", "svg", "webp"],
                        );
                    }
                    let Some(picked) = picker.pick_files().await else {
                        return Ok(Value::Null);
                    };
                    picked
                        .into_iter()
                        .map(|file| file.path().to_owned())
                        .collect()
                };
                item.check()?;
                Ok(json!(files.references(&item, &selections(paths)?)?))
            }
            "relocate" if !item.folder => {
                let name = item
                    .path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .context("missing")?;
                let picked = rfd::AsyncFileDialog::new()
                    .set_parent(&app.get_window("main").context("missing")?)
                    .set_title("Rename or move — moving folders may break relative links")
                    .set_directory(dunce::simplified(item.path.parent().context("missing")?))
                    .set_file_name(name)
                    .save_file()
                    .await;
                match picked {
                    Some(handle) => files.relocate(&item, handle.path()),
                    None => Ok(Value::Null),
                }
            }
            "path" => Ok(json!(dunce::simplified(&item.path))),
            "children" => files.children(&item).map(Value::Array),
            "createFolder" => Ok(files.create_folder(&item, field("name")?)?.summary()),
            "read" if !item.folder => files.open(&item),
            "save" | "saveAs" if !item.folder => {
                let version = field("version")?;
                let bytes = field("text")?.as_bytes();
                if action == "save" {
                    return files.update(&item, bytes, version);
                }
                let name = item
                    .path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .context("missing")?;
                let parent = item.path.parent().filter(|dir| dir.is_dir());
                let Some(path) = destination(app, parent, name, false).await else {
                    return Ok(Value::Null);
                };
                files.save_as(&path, bytes, Some((&item, version)))
            }
            "copy" if !item.folder => {
                let origin = app
                    .state::<AsyncMutex<crate::Registry>>()
                    .lock()
                    .await
                    .origin
                    .clone();
                let session = crate::api::Session::current(app, &origin).await?;
                ensure!(
                    session.user == field("owner")? && origin == field("origin")?,
                    crate::api::SIGN_IN
                );
                let bytes = item.copy_bytes(input["version"].as_str())?;
                let name = item
                    .path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .context("missing")?;
                let folder = input["folder"].as_str().filter(|s| !s.is_empty());
                session
                    .upload(field("workspace")?, folder, name.into(), bytes)
                    .await
            }
            "reveal" => {
                reveal(&item.path)?;
                Ok(json!(true))
            }
            _ => bail!("failed"),
        }
    }
}

#[tauri::command]
pub async fn files(webview: Webview, input: Value) -> Result<Value, String> {
    if webview.label() != "controls" {
        return Err("Invalid view".into());
    }
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(app.state::<Files>().request(&app, input))
            .unwrap_or_else(|error| json!({"error":crate::bridge::file_error(&error)}))
    })
    .await
    .map_err(|_| "Couldn’t access local files".into())
}

fn source(files: &Catalog, id: &str, action: &str) -> Result<Entry> {
    let item = files.get(id)?;
    // Save As writes the editor buffer to a user-chosen path. Only a
    // same-path overwrite needs the original, checked by Catalog::update.
    if !matches!(action, "remove" | "saveAs") {
        item.check()?;
    }
    Ok(item)
}

fn selections(paths: Vec<PathBuf>) -> Result<Vec<PathBuf>> {
    paths.iter().map(|p| disk::selected(p)).collect()
}

fn open_with(files: &mut Catalog, paths: Vec<PathBuf>) -> Result<Value> {
    let mut valid = Vec::new();
    let mut skipped = Vec::new();
    for path in paths {
        match disk::selected(&path) {
            Ok(path) if markdown(&path) && path.is_file() => valid.push(path),
            _ => skipped.push(
                path.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
            ),
        }
    }
    Ok(json!({"entries": add(files, valid)?, "skipped": skipped}))
}

fn add(files: &mut Catalog, paths: Vec<PathBuf>) -> Result<Value> {
    Ok(json!(
        files
            .add(paths)?
            .iter()
            .map(Entry::summary)
            .collect::<Vec<_>>()
    ))
}

fn upload(paths: Vec<PathBuf>) -> Result<Value> {
    let mut remaining = LIMIT;
    let mut items = vec![];
    for path in paths {
        let bytes = disk::read(&path, remaining)?;
        remaining -= bytes.len();
        items.push(json!({"name":path.file_name().and_then(|s| s.to_str()).context("missing")?, "bytes":STANDARD.encode(bytes)}));
    }
    Ok(json!(items))
}

#[cfg(target_os = "macos")]
pub(super) fn open_panel(
    main: objc2::MainThreadMarker,
) -> objc2::rc::Retained<objc2_app_kit::NSOpenPanel> {
    let panel = objc2_app_kit::NSOpenPanel::openPanel(main);
    panel.setCanChooseFiles(true);
    panel.setCanChooseDirectories(true);
    panel.setAllowsMultipleSelection(true);
    panel
}

#[cfg(target_os = "macos")]
async fn pick(app: &AppHandle, _folders_only: bool) -> Result<Option<Vec<PathBuf>>> {
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSModalResponseOK};
    use std::cell::Cell;

    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let Some(main) = MainThreadMarker::new() else {
            return;
        };
        let Some(window) = NSApplication::sharedApplication(main).mainWindow() else {
            return;
        };
        let panel = open_panel(main);
        let selection = panel.clone();
        let send = Cell::new(Some(send));
        let done = RcBlock::new(move |response| {
            let paths = (response == NSModalResponseOK).then(|| {
                selection
                    .URLs()
                    .iter()
                    .map(|url| url.to_file_path().context("missing"))
                    .collect()
            });
            if let Some(sender) = send.take() {
                let _ = sender.send(paths.transpose());
            }
        });
        panel.beginSheetModalForWindow_completionHandler(&window, &done);
    })?;
    receive.await?
}

#[cfg(not(target_os = "macos"))]
async fn pick(app: &AppHandle, folders: bool) -> Result<Option<Vec<PathBuf>>> {
    let dialog = rfd::AsyncFileDialog::new()
        .set_parent(&app.get_window("main").context("missing")?)
        .set_title(if folders { "Open Folder" } else { "Open File" });
    let handles = if folders {
        dialog.pick_folders().await
    } else {
        dialog.pick_files().await
    };
    Ok(handles.map(|items| {
        items
            .into_iter()
            .map(|item| item.path().to_owned())
            .collect()
    }))
}

fn draft_name(name: &str) -> &str {
    if name.ends_with(".md")
        && name.len() <= 255
        && classy_fs::valid_component(name)
        && classy_fs::windows_component(name)
    {
        name
    } else {
        "Untitled.md"
    }
}

#[cfg(feature = "smoke")]
async fn destination(
    app: &AppHandle,
    directory: Option<&Path>,
    name: &str,
    new_note: bool,
) -> Option<PathBuf> {
    let root = &app.state::<Directory>().0;
    let folder = directory.unwrap_or(root);
    (new_note && folder.starts_with(root)).then(|| folder.join(name))
}

#[cfg(not(feature = "smoke"))]
async fn destination(
    app: &AppHandle,
    directory: Option<&Path>,
    name: &str,
    new_note: bool,
) -> Option<PathBuf> {
    let mut dialog = rfd::AsyncFileDialog::new()
        .set_parent(&app.get_window("main")?)
        .set_file_name(name)
        .set_title("Save As");
    if new_note {
        // Let the picker apply the extension before checking for an existing file.
        dialog = dialog.add_filter("Markdown", &["md", "markdown", "mdown"]);
    }
    if let Some(folder) = directory {
        dialog = dialog.set_directory(dunce::simplified(folder));
    }
    let handle = dialog.save_file().await?;
    Some(handle.path().to_owned())
}

pub async fn download(app: &AppHandle, name: &str, text: &str) -> Result<()> {
    ensure!(
        classy_fs::valid_component(name) && (name.ends_with(".md") || name.ends_with(".html")),
        "invalidName"
    );
    ensure!(text.len() <= LIMIT, "tooLarge");
    if let Some(path) = destination(app, None, name, false).await {
        ensure!(
            path.extension() == Path::new(name).extension(),
            "invalidName"
        );
        let bytes = text.as_bytes().to_vec();
        tauri::async_runtime::spawn_blocking(move || disk::download(&path, &bytes)).await??;
    }
    Ok(())
}

fn reveal(path: &Path) -> Result<()> {
    #[cfg(target_os = "macos")]
    std::process::Command::new("/usr/bin/open")
        .arg("-R")
        .arg(path)
        .spawn()?;
    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer.exe")
        .arg("/select,")
        .arg(dunce::simplified(path))
        .spawn()?;
    #[cfg(target_os = "linux")]
    open::that_detached(path.parent().context("missing")?)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn save_as_recovers_edits_even_when_the_original_folder_disappears() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let mut files = Catalog::load(root.join("roots.json"))?;
        let folder = root.join("notes");
        std::fs::create_dir(&folder)?;
        let path = folder.join("a.md");
        let original = files.save_as(&path, b"first", None)?;
        let id = original["entry"]["id"].as_str().unwrap();
        let version = original["version"].as_str().unwrap();
        std::fs::write(&path, b"second")?;
        let item = source(&files, id, "saveAs")?;
        assert!(
            files
                .save_as(&path, b"local", Some((&item, version)))
                .is_err()
        );
        assert_eq!(std::fs::read(&path)?, b"second");
        std::fs::rename(&folder, root.join("archive"))?;
        assert!(source(&files, id, "save").is_err());
        let item = source(&files, id, "saveAs")?;
        let saved = root.join("recovered.md");
        files.save_as(&saved, b"local", Some((&item, version)))?;
        assert_eq!(std::fs::read(&saved)?, b"local");
        Ok(())
    }

    #[test]
    fn copy_guards_the_displayed_version_only_for_the_open_file() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let mut files = Catalog::load(root.join("roots.json"))?;
        let path = root.join("a.md");
        let original = files.save_as(&path, b"first", None)?;
        let item = files.get(original["entry"]["id"].as_str().unwrap())?;
        let version = original["version"].as_str();
        std::fs::write(&path, b"second")?;
        assert!(item.copy_bytes(version).is_err());
        assert_eq!(item.copy_bytes(None)?, b"second");
        Ok(())
    }

    #[test]
    fn a_draft_can_only_suggest_a_markdown_basename() {
        assert_eq!(draft_name("Project résumé.md"), "Project résumé.md");
        for name in [
            "",
            ".md",
            "../Draft.md",
            "/tmp/Draft.md",
            "A\\B.md",
            "CON.md",
            "file.txt",
            "Draft\0.md",
        ] {
            assert_eq!(draft_name(name), "Untitled.md");
        }
    }

    #[test]
    fn missing_open_with_items_do_not_block_valid_siblings() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let mut files = Catalog::load(root.join("roots.json"))?;
        let path = root.join("open.md");
        std::fs::write(&path, b"my draft")?;
        let folder = root.join("folder.md");
        std::fs::create_dir(&folder)?;
        let result = open_with(&mut files, vec![root.join("missing.md"), path, folder])?;
        assert_eq!(result["skipped"], json!(["missing.md", "folder.md"]));
        assert_eq!(result["entries"].as_array().unwrap().len(), 1);
        assert_eq!(result["entries"][0]["name"], "open.md");
        assert!(result["entries"][0].get("path").is_none());
        Ok(())
    }

    #[test]
    fn queues_only_markdown_and_consumes_drops_once() -> Result<()> {
        let files = Files::default();
        let tmp = tempfile::tempdir()?;
        let first = tmp.path().join("Draft.md");
        let other = tmp.path().join("Other.MDOWN");
        let third = tmp.path().join("Third.markdown");
        files.enqueue(vec![
            tmp.path().join("image.png"),
            "relative.md".into(),
            first.clone(),
            first.clone(),
            other.clone(),
        ]);
        files.enqueue(vec![third.clone()]);
        assert_eq!(
            *files.pending.lock().unwrap(),
            vec![first.clone(), other, third]
        );
        files.dropped(vec![first.clone()], false);
        assert!(files.take_drop(true).is_err());
        assert_eq!(files.take_drop(false)?, vec![first.clone()]);
        files.dropped(vec![first.clone()], true);
        files.open_drop()?;
        assert!(files.open_drop().is_err());
        assert!(files.take_drop(true).is_err());
        assert_eq!(files.take_drop(false)?, vec![first]);
        assert!(files.take_drop(false).is_err());
        Ok(())
    }
}
