//! Shared no-clobber installation for the local replica and the FUSE cache.
use super::*;
use std::path::PathBuf;
use tempfile::{NamedTempFile, TempPath};

// The source is user data. A failed no-clobber move must never unlink it.
fn move_file(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut file = TempPath::try_from_path(from)?;
    file.disable_cleanup(true);
    file.persist_noclobber(to).map_err(|error| error.error)
}

fn occupied(path: &Path) -> Attention {
    Attention(format!(
        "Move the existing file at {} aside and retry. Both copies were kept.",
        path.display()
    ))
}

pub(super) fn check_destination(source: &Path, target: &Path) -> Result<()> {
    // Case-only renames may refer to the same file.
    if source != target
        && target.try_exists()?
        && (target.is_symlink() || source.canonicalize()? != target.canonicalize()?)
    {
        bail!(occupied(target));
    }
    Ok(())
}

pub(super) fn place(temp: NamedTempFile, path: &Path) -> Result<()> {
    match temp.persist_noclobber(path) {
        Ok(_) => Ok(()),
        Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => Err(occupied(path).into()),
        Err(e) => Err(e).with_context(|| format!("Could not install {}", path.display())),
    }
}

pub(super) struct Backup {
    moving: PathBuf,
    latest: PathBuf,
}

impl Backup {
    pub fn new(state: &Path, key: &str) -> Self {
        Self {
            moving: state.join(format!("moving-{key}")),
            latest: state.join(format!("original-{key}")),
        }
    }

    fn preserve(&self) -> Result<PathBuf> {
        let copy = self
            .moving
            .with_file_name(format!("original-{}", Uuid::new_v4()));
        move_file(&self.moving, &copy)?;
        Ok(copy)
    }

    pub fn interrupted(&self) -> Result<bool> {
        Ok(self.moving.try_exists()?)
    }

    // A stopped process can leave the original in transit. Restore it before
    // reading the working copy. Never replace a later save or undo a rename.
    pub fn recover(
        &self,
        source: &Path,
        target: &Path,
        completed: impl FnOnce(&Path) -> Result<bool>,
    ) -> Result<()> {
        if !self.interrupted()? {
            return Ok(());
        }
        tree::media::open_regular(&self.moving)?;
        if !source.try_exists()? && !target.try_exists()? {
            move_file(&self.moving, source)?;
        } else if (source == target || !source.try_exists()?) && completed(&self.moving)? {
            self.finish(false)?;
        } else {
            let copy = self.preserve()?;
            bail!(Attention(format!(
                "Interrupted transfer. Review the original at {}",
                copy.display()
            )));
        }
        Ok(())
    }

    pub fn install(
        &self,
        source: &Path,
        target: &Path,
        temp: Option<NamedTempFile>,
        keep: bool,
        verify: impl FnOnce(&Path) -> Result<bool>,
    ) -> Result<()> {
        self.displace(source, target, |moving| {
            ensure!(verify(moving)?, "File changed during transfer");
            if let Some(temp) = temp {
                place(temp, target)?;
            }
            Ok(())
        })?;
        self.finish(keep)
    }

    pub fn relocate(&self, source: &Path, target: &Path) -> Result<()> {
        self.displace(source, target, |moving| {
            tree::media::open_regular(moving)?;
            move_file(moving, target)?;
            Ok(())
        })?;
        #[cfg(unix)]
        for path in [source, target] {
            fs::File::open(path.parent().context("Missing folder")?)?.sync_all()?;
        }
        Ok(())
    }

    fn displace(
        &self,
        source: &Path,
        target: &Path,
        install: impl FnOnce(&Path) -> Result<()>,
    ) -> Result<()> {
        // Avoid repeatedly moving the original and waking a filesystem watcher
        // for a known collision.
        check_destination(source, target)?;
        move_file(source, &self.moving)?;
        let result = install(&self.moving);
        if let Err(error) = result {
            if let Err(restore) = move_file(&self.moving, source) {
                let copy = self.preserve().unwrap_or_else(|_| self.moving.clone());
                bail!(Attention(format!(
                    "Could not restore {} ({restore}). Recovery copy at {}",
                    source.display(),
                    copy.display()
                )));
            }
            return Err(error);
        }
        Ok(())
    }

    fn finish(&self, keep: bool) -> Result<()> {
        if keep {
            self.preserve()?;
        } else {
            // Rotate only ordinary replacements. Conflict decisions, deletions
            // and interrupted saves have their own independent recovery copies.
            fs::rename(&self.moving, &self.latest)?;
        }
        #[cfg(unix)]
        fs::File::open(self.moving.parent().context("Missing backup folder")?)?.sync_all()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn racing_save_after_displacement_keeps_two_independent_files() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("A.md");
        fs::write(&path, "old")?;
        let backup = Backup::new(dir.path(), "note.md");
        let replacement = NamedTempFile::new_in(dir.path())?;
        let error = backup
            .install(&path, &path, Some(replacement), false, |_| {
                fs::write(&path, "new save")?;
                Ok(true)
            })
            .unwrap_err();
        assert!(error.is::<Attention>());
        assert_eq!(read_file(&path)?.as_deref(), Some("new save"));
        let copies = fs::read_dir(dir.path())?
            .map(|e| e.unwrap().path())
            .filter(|file| *file != path)
            .collect::<Vec<_>>();
        assert_eq!(copies.len(), 1);
        assert_eq!(read_file(&copies[0])?.as_deref(), Some("old"));
        Ok(())
    }

    #[test]
    fn clean_replacements_rotate_without_overwriting_conflict_copies() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("A.md");
        let backup = Backup::new(dir.path(), "note.md");
        fs::write(&path, "conflict")?;
        for n in 0..10 {
            let mut next = NamedTempFile::new_in(dir.path())?;
            write!(next, "{n}")?;
            backup.install(&path, &path, Some(next), n == 0, |_| Ok(true))?;
        }
        assert_eq!(read_file(&path)?.as_deref(), Some("9"));
        assert_eq!(read_file(&backup.latest)?.as_deref(), Some("8"));
        let copies = fs::read_dir(dir.path())?
            .map(|e| fs::read_to_string(e?.path()))
            .collect::<std::io::Result<Vec<_>>>()?;
        assert_eq!(copies.len(), 3);
        assert!(copies.iter().any(|v| v == "conflict"));
        Ok(())
    }
}
