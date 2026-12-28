use crate::{
    replica::{Mode, Registry, Replica},
    settings,
};
use anyhow::{Result, ensure};
use std::ffi::{CString, c_char};
use tauri::{AppHandle, Manager};

unsafe extern "C" {
    fn classy_observe_wake(callback: extern "C" fn());
    fn classy_drive_status(device: *const c_char) -> i32;
    fn classy_drive_available() -> i32;
    fn classy_drive(
        op: *const c_char,
        device: *const c_char,
        origin: *const c_char,
        token: *const c_char,
        label: *const c_char,
    ) -> i32;
}

pub fn available() -> bool {
    // The Swift preflight only checks the host bundle’s Drive configuration.
    unsafe { classy_drive_available() == 1 }
}

impl Replica {
    pub fn finder_status(&self) -> &'static str {
        let Ok(device) = CString::new(self.device.as_str()) else {
            return "Stopped";
        };
        // The host reads this device's status synchronously and retains no pointers.
        match unsafe { classy_drive_status(device.as_ptr()) } {
            0 => "Connected",
            2 => "Offline — Sync will resume when you reconnect.",
            3 => "Stopped — Check access and reconnect this workspace.",
            _ => "Sync needs attention. Check the affected files in Finder.",
        }
    }

    pub async fn finder(&self, origin: &str, op: &'static str) -> Result<()> {
        if self.mode == Mode::Local {
            return Ok(());
        }
        let replica = self.clone();
        let origin = origin.to_owned();
        tauri::async_runtime::spawn_blocking(move || -> Result<()> {
            let token = match op {
                "onDemand" | "offline" => replica.token(&origin)?,
                _ => Vec::new(),
            };
            let label = CString::new(replica.label)?;
            let (op, device, origin, token) = (
                CString::new(op)?,
                CString::new(replica.device)?,
                CString::new(origin)?,
                CString::new(token)?,
            );
            // The Swift host copies all arguments before returning. Its callbacks need the main thread.
            let status = unsafe {
                classy_drive(
                    op.as_ptr(),
                    device.as_ptr(),
                    origin.as_ptr(),
                    token.as_ptr(),
                    label.as_ptr(),
                )
            };
            ensure!(
                status == 0,
                "{}",
                match status {
                    2 => "Enable the signed Classy File Provider in System Settings.",
                    3 => "Allow Classy to access the Drive keychain.",
                    4 => "Finder took too long to update Drive. Try again.",
                    5 => "Finder still has unsynced changes. Resume sync and resolve any issues before disconnecting.",
                    _ => "Finder could not update Drive. Try again.",
                }
            );
            Ok(())
        })
        .await?
    }
}

// Reconcile registrations on settings changes and coalesce Finder wakeups.
pub static WAKE: tokio::sync::Notify = tokio::sync::Notify::const_new();

use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
};

static RESUMED: AtomicBool = AtomicBool::new(false);

pub fn observe_wake() {
    extern "C" fn wake() {
        RESUMED.store(true, Ordering::Release);
        WAKE.notify_one();
    }
    // The callback is a process-lifetime function with no captured state.
    unsafe { classy_observe_wake(wake) }
}

pub fn resumed() -> bool {
    RESUMED.swap(false, Ordering::AcqRel)
}

pub struct Watch {
    child: Child,
    pending: Arc<AtomicBool>,
}

impl Watch {
    pub fn start(replica: &Replica, origin: &str) -> Result<Self> {
        let token = replica.token(origin)?;
        let mut child = Command::new(std::env::current_exe()?.with_file_name("classy-sync"))
            .args(["/", "--signals"])
            .env_clear()
            .env("CLASSY_TREE_URL", format!("{origin}/api/sync"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let stdout = child.stdout.take().unwrap();
        let pending = Arc::new(AtomicBool::new(false));
        let mut watch = Self {
            child,
            pending: pending.clone(),
        };
        let input = watch.child.stdin.as_mut().unwrap();
        input.write_all(&token)?;
        input.write_all(b"\n")?;
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if line == "sync" {
                    pending.store(true, Ordering::Release);
                    WAKE.notify_one();
                }
            }
            WAKE.notify_one();
        });
        Ok(watch)
    }

    pub fn exited(&mut self) -> Option<std::process::ExitStatus> {
        self.child.try_wait().ok().flatten()
    }

    pub fn changed(&self) -> bool {
        self.pending.swap(false, Ordering::AcqRel)
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.child.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub fn watch(handle: AppHandle) {
    observe_wake();
    tauri::async_runtime::spawn(async move {
        let shared = handle.state::<tokio::sync::Mutex<Registry>>();
        let mut startup = true;
        let mut unapplied = std::collections::HashSet::new();
        let mut denied = std::collections::HashSet::new();
        let mut watches = std::collections::HashMap::<String, Watch>::new();
        loop {
            {
                let folders = shared.lock().await.folders.clone();
                let resumed = resumed();
                watches.retain(|device, _| {
                    !resumed
                        && folders
                            .iter()
                            .any(|f| &f.device == device && f.mode != Mode::Local && !f.paused)
                });
                denied.retain(|device| folders.iter().any(|f| &f.device == device && !f.paused));
                unapplied.retain(|device| folders.iter().any(|f| &f.device == device));
                for entry in folders {
                    let apply = startup || unapplied.contains(&entry.device);
                    if entry.mode == Mode::Local
                        || (entry.paused && !apply)
                        || denied.contains(&entry.device)
                    {
                        continue;
                    }
                    let _operation = settings::OPERATIONS.lock().await;
                    let registry = shared.lock().await;
                    if !registry.folders.iter().any(|f| {
                        f.device == entry.device && f.paused == entry.paused && f.mode == entry.mode
                    }) {
                        continue;
                    }
                    let origin = registry.origin.clone();
                    let retry = registry.failures.contains_key(&entry.device);
                    drop(registry);
                    if let Some(status) = watches.get_mut(&entry.device).and_then(Watch::exited) {
                        watches.remove(&entry.device);
                        if status.code() == Some(77) {
                            denied.insert(entry.device.clone());
                            let _ = entry.provider(&origin, "pause").await;
                            shared.lock().await.failures.insert(
                                entry.device,
                                "Drive access ended. Reconnect the device.".into(),
                            );
                            continue;
                        }
                    }
                    if !entry.paused {
                        match watches.entry(entry.device.clone()) {
                            std::collections::hash_map::Entry::Occupied(watch) => {
                                if !watch.get().changed() && !retry && !apply {
                                    continue;
                                }
                            }
                            std::collections::hash_map::Entry::Vacant(slot) => {
                                if let Ok(watch) = Watch::start(&entry, &origin) {
                                    slot.insert(watch);
                                }
                            }
                        }
                    }
                    let result = if apply {
                        entry.apply(&origin).await
                    } else {
                        entry.provider(&origin, "refresh").await
                    };
                    let mut registry = shared.lock().await;
                    match result {
                        Ok(()) => {
                            unapplied.remove(&entry.device);
                            registry.failures.remove(&entry.device);
                        }
                        Err(error) => {
                            if apply {
                                unapplied.insert(entry.device.clone());
                            }
                            registry.failures.insert(entry.device, error.to_string());
                        }
                    }
                }
            }
            startup = false;
            let _ = tokio::time::timeout(std::time::Duration::from_secs(30), WAKE.notified()).await;
        }
    });
}
