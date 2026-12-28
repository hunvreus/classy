use crate::replica::{Mode, Replica};
use anyhow::{Result, ensure};

// The smoke build exclusively uses disposable regular folders.
pub fn platform() -> Option<&'static str> {
    if cfg!(feature = "smoke") {
        return None;
    }
    #[cfg(target_os = "macos")]
    return crate::finder::available().then_some("finder");
    #[cfg(target_os = "linux")]
    {
        use std::{fs::File, path::Path};
        (Path::new("/usr/bin/fusermount3").is_file()
            && File::options()
                .read(true)
                .write(true)
                .open("/dev/fuse")
                .is_ok())
        .then_some("files")
    }
    #[cfg(windows)]
    {
        let system = std::path::PathBuf::from(std::env::var_os("SystemRoot")?);
        (system.join("System32/cldapi.dll").is_file()
            && std::env::current_exe()
                .ok()?
                .with_file_name("classy-drive.exe")
                .is_file())
        .then_some("explorer")
    }
}

impl Replica {
    pub fn uses_process(&self) -> bool {
        self.mode == Mode::Local || !cfg!(target_os = "macos")
    }

    pub async fn provider(&self, origin: &str, op: &'static str) -> Result<()> {
        if self.mode == Mode::Local {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        {
            ensure!(
                platform().is_some(),
                "Finder requires a signed Classy build."
            );
            self.finder(origin, op).await
        }
        #[cfg(not(target_os = "macos"))]
        {
            // Registry::reconcile owns the lifetime of a supervised FUSE or Cloud Files helper.
            match op {
                "open" => {
                    open::that_detached(dunce::simplified(&self.folder))?;
                }
                "remove" => {
                    let entry = self.clone();
                    let origin = origin.to_string();
                    tauri::async_runtime::spawn_blocking(move || entry.detach(&origin)).await??;
                }
                "onDemand" | "offline" => ensure!(
                    platform().is_some(),
                    "On-demand sync isn’t available on this computer."
                ),
                "pause" => {}
                _ => anyhow::bail!("Unsupported file sync operation"),
            }
            Ok(())
        }
    }

    pub async fn apply(&self, origin: &str) -> Result<()> {
        self.provider(
            origin,
            if self.paused {
                "pause"
            } else if self.mode == Mode::Offline {
                "offline"
            } else {
                "onDemand"
            },
        )
        .await
    }
}
