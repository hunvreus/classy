//! Only skip work when both the file and its durable receipt were stable
//! across a successful reconciliation. A write, replay or install needs a
//! verification pass before becoming eligible. Cache loss is harmless.
use super::*;
use std::collections::HashMap;

#[derive(Serialize, Deserialize, PartialEq, Eq)]
struct Stamp {
    file: [u64; 7],
    receipt: [u64; 7],
}

#[cfg(unix)]
fn identity(path: &Path) -> Option<[u64; 7]> {
    use std::os::unix::fs::MetadataExt;
    let m = path.symlink_metadata().ok()?;
    if !m.is_file() || m.nlink() != 1 || m.ctime_nsec() == 0 {
        return None;
    }
    Some([
        m.dev(),
        m.ino(),
        m.len(),
        m.mtime() as u64,
        m.mtime_nsec() as u64,
        m.ctime() as u64,
        m.ctime_nsec() as u64,
    ])
}

#[cfg(not(unix))]
fn identity(_: &Path) -> Option<[u64; 7]> {
    None
}

fn stamp(path: &Path, receipt: &Path) -> Option<Stamp> {
    Some(Stamp {
        file: identity(path)?,
        receipt: identity(receipt)?,
    })
}

pub(super) struct Check {
    key: String,
    path: PathBuf,
    receipt: PathBuf,
    before: Option<Stamp>,
}

impl Check {
    pub fn new(
        root: &Path,
        parents: &[String],
        name: &str,
        receipt: PathBuf,
        entry: &impl Serialize,
    ) -> Option<Self> {
        if name.starts_with('.')
            || name.contains(['/', '\\', ':', '\0'])
            || receipt.parent()?.is_symlink()
        {
            return None;
        }
        let path = directory(root, parents).ok()?.join(name);
        let before = stamp(&path, &receipt);
        Some(Self {
            key: serde_json::to_string(entry).ok()?,
            path,
            receipt,
            before,
        })
    }
}

type Records = HashMap<String, Stamp>;
pub(super) struct Index {
    path: PathBuf,
    prior: Records,
    next: Records,
    added: bool,
}

impl Index {
    pub fn load(state: &Path, key: &str, recovery: &Recovery) -> Self {
        let path = state.join(format!("clean-{key}.json"));
        let prior = if recovery.restore.is_none() && recovery.resolve.is_none() {
            media::open_regular(&path)
                .ok()
                .and_then(|f| serde_json::from_reader(std::io::BufReader::new(f)).ok())
                .unwrap_or_default()
        } else {
            Records::new()
        };
        Self {
            path,
            prior,
            next: Records::new(),
            added: false,
        }
    }

    pub fn hit(&mut self, check: &Option<Check>) -> bool {
        let Some(check) = check else { return false };
        if let Some(before) = &check.before
            && self.prior.get(&check.key) == Some(before)
        {
            self.next
                .insert(check.key.clone(), self.prior.remove(&check.key).unwrap());
            return true;
        }
        false
    }

    pub fn record(&mut self, check: Option<Check>) {
        if let Some(check) = check
            && let Some(before) = check.before
            && stamp(&check.path, &check.receipt).as_ref() == Some(&before)
        {
            self.added = true;
            self.next.insert(check.key, before);
        }
    }

    pub fn save(self) {
        if self.prior.is_empty() && !self.added {
            return;
        }
        if let Ok(mut temp) = tempfile::NamedTempFile::new_in(self.path.parent().unwrap())
            && let Ok(bytes) = serde_json::to_vec(&self.next)
            && temp.write_all(&bytes).is_ok()
        {
            let _ = temp.persist(&self.path);
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn changed_bytes_receipt_or_remote_version_force_reconciliation() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let path = root.join("A.md");
        let receipt = root.join("receipt");
        fs::write(&path, "old")?;
        fs::write(&receipt, "clean")?;
        let check = |version| Check::new(root, &[], "A.md", receipt.clone(), &version);
        let load = || Index::load(root, "test", &Recovery::default());
        let mut index = load();
        index.record(check(1));
        index.save();
        if identity(&path).is_some() && identity(&receipt).is_some() {
            assert!(load().hit(&check(1)));
        }
        assert!(!load().hit(&check(2)));
        let time = path.metadata()?.modified()?;
        std::thread::sleep(Duration::from_millis(5));
        fs::write(&path, "new")?;
        fs::File::options()
            .write(true)
            .open(&path)?
            .set_modified(time)?;
        assert!(!load().hit(&check(1)));
        let mut index = load();
        index.record(check(1));
        index.save();
        fs::write(&receipt, "pending")?;
        assert!(!load().hit(&check(1)));
        let before = check(1);
        fs::write(&path, "concurrent save")?;
        let mut index = load();
        index.record(before);
        index.save();
        assert!(!load().hit(&check(1)));
        Ok(())
    }
}
