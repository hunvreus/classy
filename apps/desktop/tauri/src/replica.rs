use crate::credentials;
use anyhow::{Context, Result, ensure};
use classy_fs::folder_id;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    thread,
};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Local,
    OnDemand,
    Offline,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Replica {
    pub mode: Mode,
    pub device: String,
    pub label: String,
    pub folder: PathBuf,
    pub identity: classy_fs::Id,
    pub paused: bool,
    pub publish_new: bool,
    // Older connections opted into notes and attachments together.
    #[serde(default)]
    pub publish_attachments: bool,
    pub owner: String,
    pub workspace: String,
    pub selection: Option<String>,
}

pub struct Running {
    child: Option<Child>,
    mounted: bool,
    stopping: bool,
    status: Arc<Mutex<Status>>,
}

#[derive(Deserialize)]
struct Status {
    message: String,
    issue: Option<Review>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Review {
    kind: String,
    receipt: String,
    local: PathBuf,
    remote: Option<PathBuf>,
}

// Ordered by priority for workspaces that still have multiple connections.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SyncHealth {
    Paused,
    Connected,
    Offline,
    Attention,
    Stopped,
}

impl SyncHealth {
    pub fn from_message(message: &str) -> Self {
        match message {
            "Paused" => Self::Paused,
            "Connecting…" | "Connected" | "Watching" | "Syncing…" => Self::Connected,
            _ if message.starts_with("Stopped") => Self::Stopped,
            _ if message.starts_with("Offline")
                || message.contains("offline")
                || message.contains("network")
                || message.contains("request for url") =>
            {
                Self::Offline
            }
            _ => Self::Attention,
        }
    }
}

impl Status {
    fn text(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            issue: None,
        }
    }

    fn progress(line: &str) -> Option<Self> {
        // Numeric lines acknowledge individual files, not the entire folder.
        if line == "Drive connected"
            || line.starts_with("Classy Drive connected at ")
            || line == "refreshed"
        {
            Some(Self::text("Connected"))
        } else if line == "Drive offline" {
            Some(Self::text("Offline"))
        } else if line == "synced" {
            Some(Self::text("Watching"))
        } else {
            serde_json::from_str(line).ok()
        }
    }

    fn recovery(&self, choice: &str, receipt: &str) -> Result<serde_json::Value> {
        let issue = self
            .issue
            .as_ref()
            .filter(|issue| issue.receipt == receipt)
            .context("This issue has changed. Review it again.")?;
        Ok(match (issue.kind.as_str(), choice) {
            ("missing", "restore") => serde_json::json!({"restore":receipt}),
            ("note", "publish") => serde_json::json!({"resolve":receipt}),
            ("attachment", "publish" | "download") => {
                serde_json::json!({"resolve":format!("{choice}:{receipt}")})
            }
            _ => anyhow::bail!("Invalid recovery choice"),
        })
    }
}

impl Running {
    pub fn command(&mut self, command: &str) -> Result<()> {
        ensure!(self.mounted, "Expected a mounted workspace");
        let stdin = self
            .child
            .as_mut()
            .and_then(|child| child.stdin.as_mut())
            .context("Sync stopped")?;
        writeln!(stdin, "{command}")?;
        Ok(())
    }

    pub fn recover(&mut self, choice: &str, receipt: &str) -> Result<()> {
        let mut status = self.status.lock().unwrap();
        let action = status.recovery(choice, receipt)?;
        Self::send(self.child.as_mut(), &mut status, action)
    }

    pub fn sync(&mut self, publish: Option<&Path>) -> Result<()> {
        let mut status = self.status.lock().unwrap();
        let action = serde_json::json!({"publish":publish});
        Self::send(self.child.as_mut(), &mut status, action)
    }

    fn send(
        child: Option<&mut Child>,
        status: &mut Status,
        action: serde_json::Value,
    ) -> Result<()> {
        let stdin = child
            .and_then(|child| child.stdin.as_mut())
            .context("Watcher stopped")?;
        writeln!(stdin, "{action}")?;
        *status = Status::text("Syncing…");
        Ok(())
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let Some(mut child) = self.child.take() else {
            return;
        };
        drop(child.stdin.take());
        let mounted = self.mounted;
        thread::spawn(move || {
            if mounted {
                // Supervised providers unmount and finish outstanding transfers on EOF.
                let _ = child.wait();
                return;
            }
            for _ in 0..20 {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                thread::sleep(std::time::Duration::from_millis(25));
            }
            let _ = child.kill();
            let _ = child.wait();
        });
    }
}

impl Replica {
    fn key(&self, origin: &str) -> String {
        format!("{origin}#{}", self.device)
    }

    pub fn save(&self, origin: &str, token: &str) -> Result<()> {
        credentials::save(&self.key(origin), token)
    }

    pub fn forget(&self, origin: &str) -> Result<()> {
        credentials::forget(&self.key(origin))
    }

    pub fn token(&self, origin: &str) -> Result<Vec<u8>> {
        credentials::read(&self.key(origin))
    }

    pub fn check_folder(&self) -> Result<()> {
        ensure!(
            self.folder.canonicalize()? == self.folder && folder_id(&self.folder)? == self.identity,
            "Folder moved or replaced"
        );
        Ok(())
    }

    fn start(&self, origin: &str) -> Result<Running> {
        self.check_folder()?;
        let token = self.token(origin)?;
        let mut command = if self.mode == Mode::Local {
            let helper = std::env::current_exe()?
                .with_file_name(format!("classy-sync{}", std::env::consts::EXE_SUFFIX));
            let mut command = Command::new(helper);
            command.env_clear().arg(&self.folder).arg("--watch");
            command
        } else {
            #[cfg(target_os = "macos")]
            anyhow::bail!("Finder owns this connection");
            #[cfg(not(target_os = "macos"))]
            self.mount_command(origin)?
        };
        command
            .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
            .env(
                "HOME",
                std::env::home_dir().context("Missing home directory")?,
            )
            .env("TMPDIR", std::env::temp_dir())
            .env("CLASSY_TREE_URL", format!("{origin}/api/sync"))
            .env("CLASSY_SUPERVISED", "1");
        if self.publish_attachments {
            command.env("CLASSY_PUBLISH_ATTACHMENTS", "1");
        }
        if self.publish_new {
            command.env("CLASSY_PUBLISH_NEW", "1");
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
            for name in ["SystemRoot", "USERPROFILE", "LOCALAPPDATA", "TEMP", "TMP"] {
                if let Some(value) = std::env::var_os(name) {
                    command.env(name, value);
                }
            }
        }
        let child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let status = Arc::new(Mutex::new(Status::text("Connecting…")));
        let mut running = Running {
            child: Some(child),
            stopping: false,
            mounted: self.mode != Mode::Local,
            status: status.clone(),
        };
        let child = running.child.as_mut().unwrap();
        let stdin = child.stdin.as_mut().context("No helper input")?;
        stdin.write_all(&token)?;
        stdin.write_all(b"\n")?;
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let success = status.clone();
        thread::spawn(move || {
            let mut rejected = std::collections::BTreeMap::new();
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                match line.splitn(3, '\t').collect::<Vec<_>>().as_slice() {
                    ["issue", path, why] => {
                        rejected.insert(path.to_string(), why.to_string());
                    }
                    ["resolved", path] => {
                        rejected.remove(*path);
                    }
                    _ => {}
                }
                if let Some((path, why)) = rejected.first_key_value() {
                    *success.lock().unwrap() = Status::text(format!("{path} — {why}"));
                } else if line.starts_with("resolved\t") {
                    *success.lock().unwrap() = Status::text("Connected");
                } else if let Some(next) = Status::progress(&line) {
                    *success.lock().unwrap() = next;
                }
            }
        });
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                *status.lock().unwrap() = Status::text(line);
            }
        });
        Ok(running)
    }
}

#[derive(Serialize, Deserialize)]
pub struct Registry {
    pub origin: String,
    #[serde(default)]
    pub hosts: Vec<String>,
    #[serde(default)]
    pub names: HashMap<String, String>,
    pub root: PathBuf,
    pub folders: Vec<Replica>,
    #[serde(skip)]
    pub running: HashMap<String, Running>,
    #[serde(skip)]
    pub failures: HashMap<String, String>,
    #[serde(skip)]
    path: PathBuf,
}

impl Registry {
    pub fn load(path: PathBuf, home: PathBuf) -> Result<Self> {
        let mut registry: Self = if path.try_exists()? {
            serde_json::from_slice(&fs::read(&path)?)?
        } else {
            Self {
                origin: option_env!("CLASSY_DEFAULT_SERVER")
                    .unwrap_or(crate::hosts::CLOUD)
                    .into(),
                hosts: vec![],
                names: HashMap::new(),
                root: home.join("Classy"),
                folders: vec![],
                running: HashMap::new(),
                failures: HashMap::new(),
                path: path.clone(),
            }
        };
        if registry.origin == "https://classy.md" {
            registry.origin = crate::hosts::CLOUD.into();
        }
        registry.hosts.retain(|host| host != "https://classy.md");
        registry.path = path;
        Ok(registry)
    }

    pub fn persist(&self) -> Result<()> {
        let mut file = tempfile::NamedTempFile::new_in(self.path.parent().unwrap())?;
        serde_json::to_writer(file.as_file_mut(), self)?;
        file.as_file().sync_all()?;
        file.persist(&self.path)?;
        Ok(())
    }

    pub fn reconcile(&mut self) {
        #[cfg(target_os = "macos")]
        crate::finder::WAKE.notify_one();
        self.running.retain(|id, proc| {
            proc.stopping || self.folders.iter().any(|f| f.device == *id && !f.paused)
        });
        for replica in &self.folders {
            if !replica.uses_process()
                || replica.paused
                || self.failures.contains_key(&replica.device)
                || self.running.contains_key(&replica.device)
            {
                continue;
            }
            match replica.start(&self.origin) {
                Ok(child) => {
                    self.failures.remove(&replica.device);
                    self.running.insert(replica.device.clone(), child);
                }
                Err(e) => {
                    self.failures.insert(replica.device.clone(), e.to_string());
                }
            }
        }
    }

    // Closing stdin cannot be undone. Persist the intent before asking a
    // supervised helper to finish its transfers and release the mount.
    pub fn pause_process(&mut self, device: &str) -> Result<()> {
        let index = self
            .folders
            .iter()
            .position(|f| f.device == device && f.uses_process())
            .context("Unknown connection")?;
        if !self.folders[index].paused {
            self.folders[index].paused = true;
            if let Err(error) = self.persist() {
                self.folders[index].paused = false;
                return Err(error);
            }
        }
        self.failures.remove(device);
        self.try_stop(device)?;
        Ok(())
    }

    // The child remains registered until exit, including after a stop timeout.
    pub fn try_stop(&mut self, device: &str) -> Result<bool> {
        let Some(running) = self.running.get_mut(device) else {
            return Ok(true);
        };
        let child = running.child.as_mut().context("Sync stopped")?;
        running.stopping = true;
        drop(child.stdin.take());
        if child.try_wait()?.is_none() {
            return Ok(false);
        }
        self.running.remove(device);
        Ok(true)
    }

    pub fn remove_connection(&mut self, device: &str) -> Result<()> {
        ensure!(!self.running.contains_key(device), "Sync is still running");
        let pos = self
            .folders
            .iter()
            .position(|f| f.device == device)
            .context("Unknown connection")?;
        let entry = self.folders.remove(pos);
        if let Err(error) = self.persist() {
            self.folders.insert(pos, entry);
            self.failures
                .insert(device.to_owned(), "Stopped — retry disconnecting.".into());
            return Err(error);
        }
        self.failures.remove(device);
        Ok(())
    }

    pub fn retry(&mut self, device: &str) -> Result<()> {
        ensure!(
            self.folders
                .iter()
                .any(|f| f.device == device && f.uses_process() && !f.paused)
                && !self.running.contains_key(device)
                && self.failures.remove(device).is_some(),
            "Connection is not stopped"
        );
        self.reconcile();
        Ok(())
    }

    pub fn status(&mut self) -> serde_json::Value {
        // An exited watcher needs an explicit retry. Never loop on revoked credentials.
        self.running.retain(|device, proc| {
            if let Ok(Some(_)) = proc.child.as_mut().unwrap().try_wait() {
                if !proc.stopping {
                    let message = proc.status.lock().unwrap().message.clone();
                    self.failures
                        .insert(device.clone(), format!("Stopped — {message}"));
                }
                return false;
            }
            true
        });
        let mut retryable = Vec::new();
        let mut states = HashMap::new();
        let mut issues = HashMap::new();
        for f in &self.folders {
            let text = if self
                .running
                .get(&f.device)
                .is_some_and(|proc| proc.stopping)
            {
                "Stopping… Close open files and wait for sync to finish.".into()
            } else if f.paused {
                "Paused".into()
            } else if let Some(proc) = self.running.get_mut(&f.device) {
                let status = proc.status.lock().unwrap();
                if proc.mounted
                    && SyncHealth::from_message(&status.message) != SyncHealth::Connected
                {
                    retryable.push(&f.device);
                }
                if let Some(issue) = &status.issue {
                    issues.insert(
                        f.device.clone(),
                        serde_json::json!({
                            "kind": issue.kind, "receipt": issue.receipt,
                            "local": dunce::simplified(&issue.local),
                            "remote": issue.remote.as_deref().map(dunce::simplified),
                        }),
                    );
                }
                status.message.clone()
            } else if let Some(failure) = self.failures.get(&f.device) {
                if f.uses_process() {
                    retryable.push(&f.device);
                }
                failure.clone()
            } else if f.uses_process() {
                "Stopped".into()
            } else {
                #[cfg(target_os = "macos")]
                {
                    let status = f.finder_status();
                    if status.starts_with("Sync needs attention") {
                        retryable.push(&f.device);
                    }
                    status.into()
                }
                #[cfg(not(target_os = "macos"))]
                unreachable!("All providers use a helper process on this platform")
            };
            states.insert(f.device.clone(), text);
        }
        let folders: Vec<_> = self.folders.iter().map(|item| serde_json::json!({
            "device":item.device, "owner":item.owner, "workspace":item.workspace, "selection":item.selection, "mode":item.mode, "label":item.label, "paused":item.paused,
            "folder":dunce::simplified(&item.folder), "publish_new":item.publish_new,
            "publish_attachments":item.publish_attachments,
        })).collect();
        serde_json::json!({
            "config": { "origin": self.origin, "root": dunce::simplified(&self.root), "folders": folders },
            "states": states, "issues": issues, "retryable": retryable,
        })
    }

    pub fn check_separate(&self, folder: &Path) -> Result<()> {
        for existing in self.folders.iter().filter(|f| f.uses_process()) {
            ensure!(
                !existing.folder.starts_with(folder) && !folder.starts_with(&existing.folder),
                "Choose a folder outside existing connections"
            );
        }
        Ok(())
    }

    pub fn check_folder(&self, folder: &Path) -> Result<()> {
        self.check_separate(folder)?;
        ensure!(
            folder.is_dir() && folder.read_dir()?.next().is_none(),
            "Choose an empty directory"
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sync_health_separates_network_and_file_errors() {
        use SyncHealth::*;
        for (line, expected) in [
            ("Paused", Paused),
            ("Watching", Connected),
            ("Connected", Connected),
            ("Offline — Sync will resume when you reconnect.", Offline),
            ("error sending request for url", Offline),
            ("Report.md — check the file", Attention),
            ("Stopped — access revoked", Stopped),
        ] {
            assert_eq!(SyncHealth::from_message(line), expected);
        }
        assert!(
            Stopped > Attention && Attention > Offline && Offline > Connected && Connected > Paused
        );
    }

    #[test]
    fn review_is_bound_to_the_current_issue() -> Result<()> {
        assert_eq!(
            Status::progress("Drive offline").unwrap().message,
            "Offline"
        );
        assert_eq!(Status::progress("refreshed").unwrap().message, "Connected");
        assert!(Status::progress("23").is_none());
        let state = Status::progress(r#"{"message":"missing","issue":{"kind":"missing","receipt":"a:42","local":"report.md"}}"#).unwrap();
        assert_eq!(state.recovery("restore", "a:42")?["restore"], "a:42");
        assert!(state.recovery("restore", "a:41").is_err());
        assert!(state.recovery("publish", "a:42").is_err());
        assert!(
            Status::progress("synced")
                .unwrap()
                .recovery("restore", "a:42")
                .is_err()
        );
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn a_slow_stop_retains_the_helper_until_exit() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let mut registry = Registry::load(tmp.path().join("settings.json"), tmp.path().into())?;
        let folder = tmp.path().to_owned();
        registry.folders.push(Replica {
            mode: Mode::Local,
            device: "device".into(),
            workspace: "w".into(),
            owner: "user".into(),
            label: "Test".into(),
            identity: folder_id(&folder)?,
            folder,
            selection: None,
            paused: false,
            publish_new: false,
            publish_attachments: false,
        });
        let child = Command::new("sleep")
            .arg("1")
            .stdin(Stdio::piped())
            .spawn()?;
        registry.running.insert(
            "device".into(),
            Running {
                child: Some(child),
                stopping: false,
                mounted: true,
                status: Arc::new(Mutex::new(Status::text("Connected"))),
            },
        );
        registry.path = tmp.path().join("missing/settings.json");
        assert!(registry.pause_process("device").is_err());
        assert!(!registry.folders[0].paused && !registry.running["device"].stopping);
        registry.path = tmp.path().join("settings.json");
        registry.pause_process("device")?;
        registry.reconcile();
        assert!(
            registry.status()["states"]["device"]
                .as_str()
                .unwrap()
                .starts_with("Stopping")
        );
        let restored = Registry::load(tmp.path().join("settings.json"), tmp.path().into())?;
        assert!(restored.folders[0].paused);
        assert!(!registry.try_stop("device")?);
        assert!(registry.remove_connection("device").is_err());
        assert!(registry.retry("device").is_err());
        let running = registry.running.get_mut("device").unwrap();
        running.child.as_mut().unwrap().wait()?;
        assert_eq!(registry.status()["states"]["device"], "Paused");
        assert!(!registry.failures.contains_key("device"));
        assert!(registry.try_stop("device")?);
        assert!(!registry.running.contains_key("device"));
        Ok(())
    }

    #[test]
    fn survives_restart_and_rejects_overlapping_folders() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let home = tmp.path().to_owned();
        let path = tmp.path().join("settings.json");
        let mut registry = Registry::load(path.clone(), home.clone())?;
        let folder = registry.root.join("Project");
        fs::create_dir_all(&folder)?;
        registry.check_folder(&folder)?;
        registry.folders.push(Replica {
            mode: Mode::Local,
            device: "test".into(),
            workspace: "w".into(),
            label: "Project".into(),
            identity: folder_id(&folder)?,
            folder: folder.clone(),
            owner: "user".into(),
            selection: None,
            paused: true,
            publish_new: false,
            publish_attachments: true,
        });
        registry.persist()?;
        let mut loaded = Registry::load(path, home)?;
        assert!(loaded.folders[0].publish_attachments);
        let mut old = serde_json::to_value(&loaded.folders[0])?;
        old.as_object_mut().unwrap().remove("publish_attachments");
        let legacy: Replica = serde_json::from_value(old)?;
        assert!(!legacy.publish_attachments && !legacy.publish_new);
        loaded.reconcile();
        assert_eq!(loaded.status()["states"]["test"], "Paused");
        assert!(loaded.retry("test").is_err());
        loaded.folders[0].paused = false;
        let mut child = Command::new(std::env::current_exe()?)
            .arg("--list")
            .stdout(Stdio::null())
            .spawn()?;
        child.wait()?;
        loaded.running.insert(
            "test".into(),
            Running {
                child: Some(child),
                stopping: false,
                mounted: false,
                status: Arc::new(Mutex::new(Status::text("Folder unavailable"))),
            },
        );
        assert_eq!(loaded.status()["retryable"][0], "test");
        loaded.reconcile();
        assert!(loaded.running.is_empty());
        assert_eq!(
            loaded.status()["states"]["test"],
            "Stopped — Folder unavailable"
        );
        assert!(loaded.check_folder(&folder).is_err());
        assert!(loaded.check_folder(&loaded.root).is_err());
        let child = folder.join("Nested");
        fs::create_dir(&child)?;
        assert!(loaded.check_folder(&child).is_err());

        let original = loaded.path.clone();
        loaded.path = folder;
        assert!(loaded.remove_connection("test").is_err());
        assert_eq!(loaded.folders[0].device, "test");
        loaded.path = original.clone();
        loaded.remove_connection("test")?;
        assert!(
            Registry::load(original, tmp.path().into())?
                .folders
                .is_empty()
        );
        Ok(())
    }
}
