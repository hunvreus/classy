use super::{
    api::{Session, id},
    replica::{Mode, Registry, Replica, SyncHealth},
};
use anyhow::{Context, Result, bail, ensure};
use classy_fs::{folder_id, mkdir};
use serde_json::{Value, json};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Webview};
use tokio::sync::Mutex;

// Serialize provider lifecycle changes while keeping status and refresh responsive.
pub static OPERATIONS: Mutex<()> = Mutex::const_new(());

#[tauri::command]
pub async fn settings(window: Webview, action: String, input: Value) -> Result<Value, String> {
    if window.label() != "controls" {
        return Err("Only available in desktop settings".into());
    }
    execute(window.app_handle(), &action, input)
        .await
        .map_err(|e| e.to_string())
}

// Only disclose a coarse status to the active account, never paths, receipts or device IDs.
pub async fn summary(app: &AppHandle, origin: &str, workspace: &str) -> Result<Value> {
    id(workspace)?;
    let shared = app.state::<Mutex<Registry>>();
    if !shared
        .lock()
        .await
        .folders
        .iter()
        .any(|f| f.workspace == workspace)
    {
        return Ok(Value::Null);
    }
    let session = match Session::current(app, origin).await {
        Ok(session) => session,
        Err(error)
            if error
                .downcast_ref::<reqwest::Error>()
                .is_some_and(|e| e.is_connect() || e.is_timeout()) =>
        {
            return Ok(json!(SyncHealth::Offline));
        }
        Err(error) => return Err(error),
    };
    let mut registry = shared.lock().await;
    ensure!(registry.origin == origin, "Server changed");
    let data = registry.status();
    let health = registry
        .folders
        .iter()
        .filter(|f| f.owner == session.user && f.workspace == workspace)
        .map(|folder| {
            let device = &folder.device;
            if folder.paused {
                SyncHealth::Paused
            } else if registry.failures.contains_key(device) {
                SyncHealth::Stopped
            } else if !data["issues"][device].is_null() {
                SyncHealth::Attention
            } else {
                SyncHealth::from_message(data["states"][device].as_str().unwrap_or_default())
            }
        })
        .max();
    Ok(json!(health))
}

async fn stop_helper(shared: &Mutex<Registry>, entry: &Replica) -> Result<()> {
    if !entry.uses_process() {
        return Ok(());
    }
    let stop = async {
        while !shared.lock().await.try_stop(&entry.device)? {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        Ok(())
    };
    match tokio::time::timeout(std::time::Duration::from_secs(35), stop).await {
        Ok(result) => result,
        Err(_) => {
            shared.lock().await.pause_process(&entry.device)?;
            anyhow::bail!("Sync is pausing. Close open files and wait for transfers to finish.")
        }
    }
}

// Only the bundled settings view can remove a device without a server session.
// Provider cleanup still has to succeed, including its checks for pending writes.
async fn disconnect(
    shared: &Mutex<Registry>,
    origin: &str,
    device: &str,
    session: Option<&Session>,
) -> Result<()> {
    let entry = shared
        .lock()
        .await
        .folders
        .iter()
        .find(|entry| entry.device == device)
        .cloned()
        .context("Unknown connection")?;
    if let Some(owner) = session {
        ensure!(owner.user == entry.owner, "Sign in as the connection owner");
    }
    stop_helper(shared, &entry).await?;
    if let Err(error) = entry.provider(origin, "remove").await {
        shared.lock().await.reconcile();
        return Err(error);
    }
    if let Some(owner) = session
        && let Err(error) = owner.revoke(device).await
    {
        if entry.mode != Mode::Local && !entry.paused {
            let _ = entry.apply(origin).await;
        }
        shared.lock().await.reconcile();
        return Err(error);
    }
    shared.lock().await.remove_connection(device)?;
    entry.forget(origin)?;
    remove_mount(entry.mode, &entry.folder, entry.identity);
    Ok(())
}

fn mount_folder(config: &Registry, name: &str) -> Result<PathBuf> {
    let clean: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '-'
            } else {
                c
            }
        })
        .take(60)
        .collect();
    let clean = clean.trim_matches([' ', '.']);
    let base = if classy_fs::valid_component(clean) {
        clean
    } else {
        "Workspace"
    };
    ensure!(!config.root.is_symlink(), "Choose a real directory");
    mkdir(&config.root)?;
    let root = config.root.canonicalize()?;
    for i in 1..=1000 {
        let path = if i == 1 {
            root.join(base)
        } else {
            root.join(format!("{base} ({i})"))
        };
        if path.is_symlink() || path.try_exists()? {
            continue;
        }
        config.check_separate(&path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            std::fs::DirBuilder::new().mode(0o700).create(&path)?;
        }
        #[cfg(not(unix))]
        std::fs::create_dir(&path)?;
        return Ok(path);
    }
    bail!("Couldn’t find a unique folder name")
}

// Only the empty mount point created for a managed provider belongs to Editor.
// A replaced directory, retained local data or a custom destination stays put.
fn remove_mount(mode: Mode, path: &std::path::Path, identity: classy_fs::Id) {
    if mode != Mode::Local && !path.as_os_str().is_empty() && folder_id(path).ok() == Some(identity)
    {
        let _ = std::fs::remove_dir(path);
    }
}

async fn execute(app: &AppHandle, action: &str, input: Value) -> Result<Value> {
    #[cfg(feature = "smoke")]
    if matches!(action, "simulate_missing" | "simulate_upload" | "finish") {
        return crate::smoke::fixture(app, action, input);
    }
    let shared = app.state::<Mutex<Registry>>();
    if action == "status" {
        return Ok(shared.lock().await.status());
    }
    let _operation = OPERATIONS.lock().await;
    let origin = shared.lock().await.origin.clone();
    let field = |name: &str| input[name].as_str().context("Missing selection");
    match action {
        "disconnectLocal" => {
            ensure!(field("origin")? == origin, "Server changed");
            disconnect(&shared, &origin, field("device")?, None).await?;
        }
        "root" => {
            let root = rfd::AsyncFileDialog::new()
                .set_title("Choose the parent folder for new connections")
                .pick_folder()
                .await
                .context("Cancelled")?;
            let mut config = shared.lock().await;
            let previous = config.root.clone();
            config.root = root.path().canonicalize()?;
            if let Err(error) = config.persist() {
                config.root = previous;
                return Err(error);
            }
        }
        "open" | "sync" | "publish" => {
            let device = field("device")?;
            let entry = shared
                .lock()
                .await
                .folders
                .iter()
                .find(|f| f.device == device)
                .context("Unknown Drive")?
                .clone();
            if entry.mode != Mode::Local {
                ensure!(action == "open" && !entry.paused, "Resume Drive first");
                if entry.uses_process() {
                    let mut registry = shared.lock().await;
                    let status = registry.status();
                    ensure!(
                        registry.running.contains_key(device)
                            && status["states"][device] != "Connecting…",
                        "Wait for file sync to connect first."
                    );
                }
                entry.provider(&origin, "open").await?;
            } else if action == "open" {
                entry.check_folder()?;
                open::that_detached(dunce::simplified(&entry.folder))?;
            } else {
                entry.check_folder()?;
                let selected = if action == "publish" {
                    ensure!(
                        Session::current(app, &origin).await?.user == entry.owner,
                        "Sign in as the connection owner"
                    );
                    Some(choose_note(&entry).await?)
                } else {
                    None
                };
                shared
                    .lock()
                    .await
                    .running
                    .get_mut(device)
                    .context("Resume this folder first")?
                    .sync(selected.as_deref())?;
            }
        }
        "recover" => {
            let mut config = shared.lock().await;
            config
                .running
                .get_mut(field("device")?)
                .context("Resume this folder first")?
                .recover(field("choice")?, field("receipt")?)?;
        }
        "retry" => {
            let device = field("device")?;
            let mut config = shared.lock().await;
            let entry = config
                .folders
                .iter()
                .find(|f| f.device == device)
                .context("Unknown connection")?
                .clone();
            if !entry.uses_process() {
                drop(config);
                entry.provider(&origin, "retry").await?;
                entry.provider(&origin, "refresh").await?;
            } else if let Some(running) = config.running.get_mut(device) {
                running.command("retry")?;
            } else {
                config.retry(device)?;
            }
        }
        "toggle" | "offline" => {
            let device = field("device")?;
            let config = shared.lock().await;
            let pos = config
                .folders
                .iter()
                .position(|f| f.device == device)
                .context("Unknown connection")?;
            let previous = config.folders[pos].clone();
            drop(config);
            let mut next = previous.clone();
            if action == "toggle" {
                next.paused = !previous.paused;
            } else {
                ensure!(
                    previous.mode != Mode::Local,
                    "Reconnect this workspace to use on-demand sync."
                );
                next.mode = if input["offline"]
                    .as_bool()
                    .context("Missing offline selection")?
                {
                    Mode::Offline
                } else {
                    Mode::OnDemand
                };
            }
            if action == "toggle" && previous.uses_process() {
                let mut config = shared.lock().await;
                if next.paused {
                    config.pause_process(device)?;
                    drop(config);
                    stop_helper(&shared, &previous).await?;
                    return Ok(shared.lock().await.status());
                }
                ensure!(
                    config.try_stop(device)?,
                    "Close open files and wait for sync to finish."
                );
            }
            if let Err(error) = next.apply(&origin).await {
                let _ = previous.apply(&origin).await;
                shared.lock().await.reconcile();
                return Err(error);
            }
            let mut config = shared.lock().await;
            let switch = action == "offline" && !next.paused && next.uses_process();
            if switch && let Some(running) = config.running.get_mut(device) {
                running.command(if next.mode == Mode::Offline {
                    "offline"
                } else {
                    "onDemand"
                })?;
            }
            config.folders[pos] = next;
            if let Err(error) = config.persist() {
                config.folders[pos] = previous.clone();
                if switch && let Some(running) = config.running.get_mut(device) {
                    let _ = running.command(if previous.mode == Mode::Offline {
                        "offline"
                    } else {
                        "onDemand"
                    });
                }
                config.reconcile();
                drop(config);
                let _ = previous.apply(&origin).await;
                return Err(error);
            }
            config.failures.remove(device);
            config.reconcile();
        }
        _ => {
            let session = Session::current(app, &origin).await?;
            match action {
                "spaces" => {
                    let spaces = session.get("workspaces").await?;
                    let items = spaces["workspaces"]
                        .as_array()
                        .context("No workspaces")?
                        .iter()
                        .filter(|w| w["role"].is_string())
                        .map(|w| json!({"id":w["id"],"name":w["name"],"handle":w["handle"]}))
                        .collect::<Vec<_>>();
                    return Ok(
                        json!({"user":session.user,"profile":session.profile,"origin":origin,"items":items,"provider":super::provider::platform()}),
                    );
                }
                "destination" => {
                    ensure!(
                        session.user == field("owner")? && origin == field("origin")?,
                        "Account changed"
                    );
                    let workspace = id(field("workspace")?)?;
                    let data = session.get(&format!("workspaces/{workspace}")).await?;
                    let entries = session
                        .get(&format!("workspaces/{workspace}/entries"))
                        .await?;
                    return Ok(
                        json!({"workspace":data["workspace"],"permissions":data["permissions"],"folders":entries["folders"]}),
                    );
                }
                "disconnect" => {
                    disconnect(&shared, &origin, field("device")?, Some(&session)).await?;
                }
                "connect" => {
                    ensure!(
                        field("owner")? == session.user,
                        "Account changed. Reload workspaces."
                    );
                    let workspace = id(field("workspace")?)?;
                    ensure!(input["selection"].is_null(), "Choose a whole workspace");
                    let label = field("label")?;
                    ensure!(
                        !shared
                            .lock()
                            .await
                            .folders
                            .iter()
                            .any(|r| r.workspace == workspace && r.owner == session.user),
                        "Already connected"
                    );
                    let mode: Mode = serde_json::from_value(input["mode"].clone())?;
                    ensure!(
                        mode == Mode::Local || super::provider::platform().is_some(),
                        "On-demand sync isn’t available on this computer."
                    );
                    let (folder, identity) = if mode == Mode::Local {
                        let custom = input["custom"] == true;
                        let root = if custom {
                            rfd::AsyncFileDialog::new()
                                .set_title("Choose an empty folder")
                                .pick_folder()
                                .await
                                .context("Cancelled")?
                                .path()
                                .canonicalize()?
                        } else {
                            shared.lock().await.root.clone()
                        };
                        let folder = if custom {
                            root
                        } else {
                            let name = field("name")?.trim();
                            ensure!(
                                classy_fs::valid_component(name),
                                "Choose a simple folder name"
                            );
                            ensure!(!root.is_symlink(), "Choose a real directory");
                            let path = root.join(name);
                            ensure!(!path.is_symlink(), "Choose a real directory");
                            shared.lock().await.check_separate(&path)?;
                            mkdir(&path)?;
                            path.canonicalize()?
                        };
                        shared.lock().await.check_folder(&folder)?;

                        let identity = folder_id(&folder)?;
                        (folder, identity)
                    } else if !cfg!(target_os = "macos") {
                        let folder = mount_folder(&*shared.lock().await, label)?;
                        let identity = folder_id(&folder)?;
                        (folder, identity)
                    } else {
                        (Default::default(), Default::default())
                    };
                    let (device, token) =
                        session.issue(workspace, None).await.inspect_err(|_| {
                            remove_mount(mode, &folder, identity);
                        })?;
                    let replica = Replica {
                        device: device.clone(),
                        owner: session.user.clone(),
                        folder,
                        identity,
                        label: label.into(),
                        paused: false,
                        mode,
                        publish_attachments: mode == Mode::Local,
                        publish_new: mode == Mode::Local && input["publishNew"] == true,
                        workspace: workspace.into(),
                        selection: None,
                    };
                    if let Err(error) = replica.save(&origin, &token) {
                        let _ = session.revoke(&device).await;
                        remove_mount(mode, &replica.folder, identity);
                        return Err(error);
                    }
                    if let Err(error) = replica.apply(&origin).await {
                        let _ = replica.provider(&origin, "remove").await;
                        let _ = replica.forget(&origin);
                        let _ = session.revoke(&device).await;
                        remove_mount(mode, &replica.folder, identity);
                        return Err(error);
                    }
                    let mut config = shared.lock().await;
                    config.folders.push(replica);
                    if let Err(error) = config.persist() {
                        let replica = config.folders.pop().unwrap();
                        drop(config);
                        let _ = replica.provider(&origin, "remove").await;
                        let _ = replica.forget(&origin);
                        let _ = session.revoke(&device).await;
                        remove_mount(mode, &replica.folder, identity);
                        return Err(error);
                    }
                    config.reconcile();
                }
                _ => bail!("Unknown action"),
            }
        }
    }
    Ok(shared.lock().await.status())
}

async fn choose_note(entry: &Replica) -> Result<std::path::PathBuf> {
    #[cfg(not(feature = "smoke"))]
    let selected = rfd::AsyncFileDialog::new()
        .set_directory(dunce::simplified(&entry.folder))
        .set_title("Publish a new Markdown file to Classy")
        .add_filter("Markdown", &["md"])
        .pick_file()
        .await
        .context("Cancelled")?
        .path()
        .to_owned();
    #[cfg(feature = "smoke")]
    let selected = entry.folder.join("Parent/Nested/Published.md");
    entry.check_folder()?;
    let path = crate::disk::selected(&selected)?;
    ensure!(
        path.starts_with(&entry.folder)
            && path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
            && path.is_file(),
        "Choose a new .md file inside the connected folder."
    );
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn releases_only_an_empty_mount_created_by_editor() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let home = temp.path().canonicalize()?;
        let registry = Registry::load(home.join("connections.json"), home.clone())?;
        let path = mount_folder(&registry, "Space")?;
        let identity = folder_id(&path)?;
        remove_mount(Mode::Local, &path, identity);
        assert!(path.is_dir());
        let retained = path.join("local.md");
        std::fs::write(&retained, "retained")?;
        remove_mount(Mode::OnDemand, &path, identity);
        assert_eq!(std::fs::read_to_string(retained)?, "retained");
        std::fs::rename(&path, home.join("moved"))?;
        std::fs::create_dir(&path)?;
        remove_mount(Mode::OnDemand, &path, identity);
        assert!(path.is_dir());
        remove_mount(Mode::Offline, &path, folder_id(&path)?);
        assert!(!path.exists());
        Ok(())
    }

    #[test]
    fn each_mount_is_private_and_does_not_reuse_existing_folders() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let home = temp.path().canonicalize()?;
        let registry = Registry::load(home.join("connections.json"), home.clone())?;
        let first = mount_folder(&registry, "Studio")?;
        assert_eq!(first, home.join("Classy/Studio"));
        assert_eq!(
            mount_folder(&registry, "Studio")?,
            home.join("Classy/Studio (2)")
        );
        assert_eq!(mount_folder(&registry, "../..")?.parent(), first.parent());
        assert_eq!(
            mount_folder(&registry, " .. ")?,
            home.join("Classy/Workspace")
        );
        Ok(())
    }
}
