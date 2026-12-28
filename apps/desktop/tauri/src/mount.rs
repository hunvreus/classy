use crate::replica::{Mode, Replica};
#[cfg(target_os = "linux")]
use anyhow::Context;
use anyhow::{Result, ensure};
use std::{env, process::Command};

impl Replica {
    #[cfg(target_os = "linux")]
    pub fn mount_command(&self, _origin: &str) -> Result<Command> {
        ensure!(
            crate::provider::platform().is_some(),
            "Install FUSE 3 and allow access to /dev/fuse."
        );
        let mut command = Command::new(env::current_exe()?.with_file_name("classy-sync"));
        command.env_clear().arg(&self.folder).arg("--drive");
        if self.mode == Mode::Offline {
            command.arg("--offline");
        }
        Ok(command)
    }

    #[cfg(target_os = "linux")]
    pub fn detach(&self, origin: &str) -> Result<()> {
        use sha2::{Digest, Sha256};
        self.check_folder()?;
        // The FUSE helper retains unsent changes in its private per-grant cache.
        let key = Sha256::new()
            .chain_update(format!("{origin}/api/sync\n"))
            .chain_update(self.token(origin)?)
            .finalize();
        let cache = env::home_dir()
            .context("Missing home directory")?
            .join(".classy-drive")
            .join(format!("{key:x}"));
        if cache.try_exists()? {
            for entry in cache.read_dir()? {
                let entry = entry?;
                if entry.file_type()?.is_dir() {
                    ensure!(
                        !entry.path().join("dirty").try_exists()?,
                        "This workspace has unsynced edits. Resume sync and review changes before disconnecting."
                    );
                }
            }
        }
        Ok(())
    }

    #[cfg(windows)]
    fn explorer(&self, origin: &str, action: Option<&str>) -> Result<Command> {
        use sha2::{Digest, Sha256};
        use std::os::windows::process::CommandExt;
        let key = format!("{:x}", Sha256::digest(format!("{origin}#{}", self.device)));
        let mut command = Command::new(env::current_exe()?.with_file_name("classy-drive.exe"));
        command.env_clear().arg(origin).arg(&key[..32]);
        if let Some(action) = action {
            command.arg(action);
        }
        command
            .arg("--editor")
            .env("CLASSY_EDITOR_FOLDER", dunce::simplified(&self.folder))
            .creation_flags(0x0800_0000);
        for name in ["SystemRoot", "USERPROFILE", "LOCALAPPDATA", "TEMP", "TMP"] {
            if let Some(value) = env::var_os(name) {
                command.env(name, value);
            }
        }
        Ok(command)
    }

    #[cfg(windows)]
    pub fn mount_command(&self, origin: &str) -> Result<Command> {
        self.explorer(origin, (self.mode == Mode::Offline).then_some("--offline"))
    }

    #[cfg(windows)]
    pub fn detach(&self, origin: &str) -> Result<()> {
        let result = self.explorer(origin, Some("--disconnect"))?.output()?;
        ensure!(
            result.status.success(),
            "Couldn’t disconnect this workspace. Close open files and check for unsynced changes."
        );
        Ok(())
    }
}
