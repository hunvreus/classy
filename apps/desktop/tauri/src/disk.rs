use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;

pub const LIMIT: usize = 64 * 1024 * 1024;

pub fn hash(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

// Paths originate from OS selections, directory enumeration or a validated child name.
fn check(path: &Path) -> Result<fs::Metadata> {
    ensure!(path.is_absolute() && path.file_name().is_some(), "missing");
    let meta = path.symlink_metadata().context("missing")?;
    ensure!(
        classy_fs::plain(&meta) && path.canonicalize().context("missing")? == path,
        "missing"
    );
    Ok(meta)
}

pub fn selected(path: &Path) -> Result<PathBuf> {
    ensure!(
        path.is_absolute() && classy_fs::plain(&path.symlink_metadata().context("missing")?),
        "missing"
    );
    let path = path.canonicalize().context("missing")?;
    check(&path)?;
    Ok(path)
}

pub fn read(path: &Path, limit: usize) -> Result<Vec<u8>> {
    read_file(path, limit).map(|(bytes, _)| bytes)
}

fn read_file(path: &Path, limit: usize) -> Result<(Vec<u8>, fs::File)> {
    let file = checked_file(path, limit)?;
    let mut bytes = Vec::new();
    (&file).take((limit + 1) as u64).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= limit, "tooLarge");
    Ok((bytes, file))
}

fn checked_file(path: &Path, limit: usize) -> Result<fs::File> {
    let meta = check(path)?;
    ensure!(meta.is_file(), "missing");
    ensure!(meta.len() <= limit as u64, "tooLarge");
    let (file, info) = classy_fs::open_regular(path)?;
    ensure!(info.links == 1, "missing");
    Ok(file)
}

// Read from the same handle as the document, even if the path is replaced.
fn dates(file: &fs::File) -> Value {
    fn millis(time: SystemTime) -> Option<i64> {
        let value = match time.duration_since(UNIX_EPOCH) {
            Ok(d) => d.as_millis() as i128,
            Err(e) => -(e.duration().as_millis() as i128),
        };
        value.try_into().ok()
    }
    let meta = file.metadata().ok();
    json!({
        "createdAt": meta.as_ref().and_then(|m| m.created().ok()).and_then(millis),
        "updatedAt": meta.as_ref().and_then(|m| m.modified().ok()).and_then(millis),
    })
}

fn save(path: &Path, bytes: &[u8], expected: Option<&str>) -> Result<(String, fs::File)> {
    ensure!(bytes.len() <= LIMIT, "tooLarge");
    let parent = path.parent().context("missing")?;
    ensure!(parent.canonicalize()? == parent, "missing");
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    let file = if let Some(version) = expected {
        ensure!(hash(&read(path, LIMIT)?) == version, "changed");
        let original = check(path)?;
        let permissions = original.permissions();
        ensure!(!permissions.readonly(), "failed");
        // Atomic replacement would otherwise reset the creation date on every edit.
        #[cfg(any(target_os = "macos", windows))]
        if let Ok(created) = original.created() {
            #[cfg(target_os = "macos")]
            use std::os::darwin::fs::FileTimesExt;
            #[cfg(windows)]
            use std::os::windows::fs::FileTimesExt;
            let _ = tmp
                .as_file()
                .set_times(fs::FileTimes::new().set_created(created));
        }
        tmp.as_file().set_permissions(permissions)?;
        tmp.persist(path)?
    } else {
        tmp.persist_noclobber(path).context("changed")?
    };
    Ok((hash(bytes), file))
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub struct Entry {
    pub id: String,
    pub root: String,
    pub path: PathBuf,
    pub folder: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    references: Vec<(PathBuf, PathBuf)>,
}

impl Entry {
    fn new(path: PathBuf, root: Option<&str>) -> Result<Self> {
        let folder = check(&path)?.is_dir();
        let name = path.to_str().context("missing")?;
        let id = match root {
            Some(id) => hash(format!("{id}\0{name}").as_bytes()),
            None => uuid::Uuid::new_v4().to_string(),
        };
        Ok(Self {
            root: root.unwrap_or(&id).into(),
            id,
            path,
            folder,
            references: vec![],
        })
    }

    pub fn summary(&self) -> Value {
        json!({"id":self.id, "root":self.root, "folder":self.folder, "name":self.path.file_name().and_then(|s| s.to_str())})
    }

    pub fn copy_bytes(&self, expected: Option<&str>) -> Result<Vec<u8>> {
        let bytes = read(&self.path, LIMIT)?;
        if let Some(version) = expected {
            ensure!(hash(&bytes) == version, "copyChanged");
        }
        Ok(bytes)
    }

    pub fn check(&self) -> Result<()> {
        ensure!(check(&self.path)?.is_dir() == self.folder, "missing");
        Ok(())
    }
}

// A check followed by fs::rename would overwrite a racing destination on Unix.
fn move_exclusive(from: &Path, to: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use rustix::fs::{CWD, RenameFlags, renameat_with};
        renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE).map_err(std::io::Error::from)?;
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn MoveFileW(from: *const u16, to: *const u16) -> i32;
        }
        let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
        // Both paths are OS selections with a terminating NUL, valid for this call.
        if unsafe { MoveFileW(wide(from).as_ptr(), wide(to).as_ptr()) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    Ok(())
}

fn destination_path(path: &Path) -> Result<PathBuf> {
    Ok(path
        .parent()
        .context("missing")?
        .canonicalize()?
        .join(path.file_name().context("missing")?))
}

fn save_copy(target: &Path, bytes: &[u8]) -> Result<(String, fs::File)> {
    let expected = if target.try_exists()? {
        Some(hash(&read(target, LIMIT)?))
    } else {
        None
    };
    save(target, bytes, expected.as_deref())
}

pub fn download(path: &Path, bytes: &[u8]) -> Result<()> {
    save_copy(&destination_path(path)?, bytes)?;
    Ok(())
}

pub struct Catalog {
    pub scope: PathBuf,
    roots: Vec<Entry>,
    entries: HashMap<String, Entry>,
    versions: HashMap<String, String>,
}

impl Catalog {
    pub fn load(scope: PathBuf) -> Result<Self> {
        let roots: Vec<Entry> = if scope.try_exists()? {
            serde_json::from_slice(&fs::read(&scope)?)?
        } else {
            vec![]
        };
        let entries = roots
            .iter()
            .map(|entry| (entry.id.clone(), entry.clone()))
            .collect();
        Ok(Self {
            scope,
            roots,
            entries,
            versions: HashMap::new(),
        })
    }

    fn persist(&mut self, roots: Vec<Entry>) -> Result<()> {
        let parent = self.scope.parent().context("missing")?;
        classy_fs::mkdir(parent)?;
        let mut tmp = NamedTempFile::new_in(parent)?;
        serde_json::to_writer(&mut tmp, &roots)?;
        tmp.as_file().sync_all()?;
        tmp.persist(&self.scope)?;
        self.roots = roots;
        Ok(())
    }

    pub fn list(&self) -> Vec<Value> {
        self.roots.iter().map(Entry::summary).collect()
    }

    pub fn get(&self, id: &str) -> Result<Entry> {
        self.entries.get(id).cloned().context("missing")
    }

    fn root_entry(roots: &mut Vec<Entry>, path: PathBuf) -> Result<Entry> {
        let item = Entry::new(path, None)?;
        if let Some(root) = roots.iter().find(|r| r.path == item.path) {
            ensure!(item.folder == root.folder, "changed");
            return Ok(root.clone());
        }
        roots.push(item.clone());
        Ok(item)
    }

    pub fn add(&mut self, paths: Vec<PathBuf>) -> Result<Vec<Entry>> {
        let mut roots = self.roots.clone();
        let choices = paths
            .into_iter()
            .map(|path| Self::root_entry(&mut roots, path))
            .collect::<Result<Vec<_>>>()?;
        if roots.len() != self.roots.len() {
            self.persist(roots)?;
        }
        for entry in &choices {
            self.entries.insert(entry.id.clone(), entry.clone());
        }
        Ok(choices)
    }

    pub fn remove(&mut self, item: &Entry) -> Result<()> {
        ensure!(item.id == item.root, "missing");
        let mut roots = self.roots.clone();
        roots.retain(|e| e.id != item.id);
        self.persist(roots)?;
        self.entries.retain(|_, e| e.root != item.id);
        self.versions.retain(|id, _| self.entries.contains_key(id));
        Ok(())
    }

    pub fn create_folder(&mut self, parent: &Entry, name: &str) -> Result<Entry> {
        parent.check()?;
        ensure!(parent.folder, "missing");
        ensure!(
            classy_fs::valid_component(name.trim()) && name.trim() == name,
            "invalidName"
        );
        let path = parent.path.join(name);
        fs::create_dir(&path)?;
        let child = Entry::new(path, Some(&parent.root))?;
        self.entries.insert(child.id.clone(), child.clone());
        Ok(child)
    }

    // A native Save dialog grants the chosen file. Reuse an open tree when it
    // already covers the destination, without granting the rest of its directory.
    fn saved_entry(roots: &mut Vec<Entry>, path: &Path) -> Result<(Entry, Vec<Entry>)> {
        let root = roots
            .iter()
            .filter(|entry| path.starts_with(&entry.path))
            .max_by_key(|entry| entry.path.components().count());
        if let Some(root) = root.filter(|entry| entry.folder && entry.check().is_ok()) {
            let mut parents = vec![root.clone()];
            let mut child = root.path.clone();
            for part in path.strip_prefix(&root.path)? {
                child.push(part);
                if !classy_fs::visible(&child, &child.symlink_metadata()?) {
                    break;
                }
                let entry = Entry::new(child.clone(), Some(&root.id))?;
                if child == path {
                    return Ok((entry, parents));
                }
                parents.push(entry);
            }
        }
        Ok((Self::root_entry(roots, path.to_owned())?, vec![]))
    }

    fn register_saved(
        &mut self,
        mut roots: Vec<Entry>,
        path: &Path,
        source: Option<&Entry>,
    ) -> Result<(Entry, Vec<Value>)> {
        let (entry, parents) = Self::saved_entry(&mut roots, path)?;
        let owner = roots
            .iter_mut()
            .find(|r| r.id == entry.root)
            .context("missing")?;
        owner.references.retain(|(note, _)| note != path);
        // Only a sibling resolves the same relative paths. Never grant a
        // directory or inherit permissions from a file being overwritten.
        if let Some(source) = source.filter(|s| s.path.parent() == path.parent()) {
            let root = self
                .roots
                .iter()
                .find(|r| r.id == source.root)
                .context("missing")?;
            for (note, target) in &root.references {
                if note == &source.path {
                    owner.references.push((path.to_owned(), target.clone()));
                }
            }
        }
        if roots != self.roots {
            self.persist(roots)?;
        }
        let summaries = parents.iter().map(Entry::summary).collect();
        for parent in parents {
            self.entries.insert(parent.id.clone(), parent);
        }
        self.entries.insert(entry.id.clone(), entry.clone());
        Ok((entry, summaries))
    }

    pub fn relocate(&mut self, item: &Entry, destination: &Path) -> Result<Value> {
        ensure!(!item.folder, "missing");
        let name = destination
            .file_name()
            .and_then(|s| s.to_str())
            .context("invalidName")?;
        ensure!(
            classy_fs::valid_component(name) && destination.extension() == item.path.extension(),
            "invalidName"
        );
        let path = destination_path(destination)?;
        item.check()?;
        let version = self.versions.get(&item.id).cloned();
        if let Some(expected) = &version {
            ensure!(&hash(&read(&item.path, LIMIT)?) == expected, "changed");
        }
        if path != item.path {
            move_exclusive(&item.path, &path)?;
        }
        let mut roots = self.roots.clone();
        for root in &mut roots {
            if root.path == item.path {
                root.path = path.clone();
            }
            root.references.retain(|(note, _)| note != &item.path);
        }
        let (next, parents) = match self.register_saved(roots, &path, Some(item)) {
            Ok(pair) => pair,
            Err(error) => {
                if path != item.path {
                    move_exclusive(&path, &item.path)?;
                }
                return Err(error);
            }
        };
        if path != item.path {
            self.entries.retain(|_, e| e.path != item.path);
        }
        self.versions.remove(&item.id);
        if let Some(v) = version {
            self.versions.insert(next.id.clone(), v);
        }
        Ok(json!({"entry":next.summary(),"parents":parents}))
    }

    pub fn text_matches(&self, ids: &[Value], query: &str) -> Result<Value> {
        ensure!(ids.len() <= 12 && !query.trim().is_empty(), "failed");
        let mut hits = vec![];
        let mut incomplete = false;
        let query = query.to_lowercase();
        for id in ids {
            let entry = self.get(id.as_str().context("missing")?)?;
            let ext = entry
                .path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or_default()
                .to_lowercase();
            if entry.folder || !matches!(ext.as_str(), "md" | "mdown" | "markdown" | "txt") {
                continue;
            }
            match read(&entry.path, 2 * 1024 * 1024) {
                Ok(bytes) => {
                    if let Ok(text) = std::str::from_utf8(&bytes)
                        && !text.contains('\0')
                        && text.to_lowercase().contains(&query)
                    {
                        hits.push(entry.id);
                    }
                }
                Err(_) => incomplete = true,
            }
        }
        Ok(json!({"hits":hits,"incomplete":incomplete}))
    }

    pub fn save_as(
        &mut self,
        path: &Path,
        bytes: &[u8],
        source: Option<(&Entry, &str)>,
    ) -> Result<Value> {
        let target = destination_path(path)?;
        if let Some((item, version)) = source.filter(|(entry, _)| entry.path == target) {
            return self.update(item, bytes, version);
        }
        let (version, file) = save_copy(&target, bytes)?;
        let (entry, parents) =
            self.register_saved(self.roots.clone(), &target, source.map(|(item, _)| item))?;
        self.versions.insert(entry.id.clone(), version.clone());
        Ok(
            json!({"version":version, "entry":entry.summary(), "parents":parents, "dates":dates(&file)}),
        )
    }

    pub fn update(&mut self, item: &Entry, bytes: &[u8], expected: &str) -> Result<Value> {
        ensure!(
            self.versions.get(&item.id).is_some_and(|v| v == expected),
            "changed"
        );
        let (version, file) = save(&item.path, bytes, Some(expected))?;
        self.versions.insert(item.id.clone(), version.clone());
        Ok(json!({"version":version, "entry":item.summary(), "dates":dates(&file)}))
    }

    pub fn children(&mut self, item: &Entry) -> Result<Vec<Value>> {
        item.check()?;
        ensure!(item.folder, "missing");
        let mut entries = vec![];
        for child in fs::read_dir(&item.path)? {
            let child = child?;
            if !child
                .metadata()
                .is_ok_and(|meta| classy_fs::visible(&child.path(), &meta))
            {
                continue;
            }
            if let Ok(entry) = Entry::new(child.path(), Some(&item.root)) {
                entries.push(entry);
            }
        }
        entries.sort_by_cached_key(|e| {
            (
                !e.folder,
                e.path.file_name().unwrap().to_string_lossy().to_lowercase(),
            )
        });
        let result = entries.iter().map(Entry::summary).collect();
        self.entries
            .extend(entries.into_iter().map(|e| (e.id.clone(), e)));
        Ok(result)
    }

    pub fn references(&mut self, note: &Entry, paths: &[PathBuf]) -> Result<Vec<String>> {
        let mut roots = self.roots.clone();
        let root = roots
            .iter_mut()
            .find(|r| r.id == note.root)
            .context("missing")?;
        let mut links = vec![];
        for path in paths {
            ensure!(check(path)?.is_file(), "missing");
            let parent = note.path.parent().context("missing")?;
            let (levels, base) = parent
                .ancestors()
                .enumerate()
                .find(|(_, base)| path.starts_with(base))
                .context("volume")?;
            let tail = path
                .strip_prefix(base)?
                .iter()
                .map(|part| part.to_str().context("missing"))
                .collect::<Result<Vec<_>>>()?;
            ensure!(tail.iter().all(|s| !s.contains(['\\', ':'])), "missing");
            links.push("../".repeat(levels) + &tail.join("/"));
            let grant = (note.path.clone(), path.clone());
            if !root.references.contains(&grant) {
                root.references.push(grant);
            }
        }
        self.persist(roots)?;
        Ok(links)
    }

    pub fn paste(&mut self, note: &Entry, mime: &str, bytes: &[u8]) -> Result<String> {
        let ext = match mime {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/gif" => "gif",
            "image/webp" => "webp",
            "image/bmp" => "bmp",
            "image/avif" => "avif",
            _ => anyhow::bail!("image"),
        };
        ensure!(!bytes.is_empty(), "image");
        let name = format!("image-{}.{}", uuid::Uuid::new_v4().simple(), ext);
        let path = note.path.with_file_name(&name);
        save(&path, bytes, None)?;
        self.references(note, &[path])?;
        Ok(name)
    }

    pub fn reference(&self, note: &Entry, relative: &str) -> Result<Value> {
        let path = self.reference_path(note, relative)?;
        Ok(json!({"bytes": STANDARD.encode(read(&path, LIMIT)?)}))
    }

    pub fn reference_available(&self, note: &Entry, relative: &str) -> bool {
        self.reference_path(note, relative)
            .and_then(|path| checked_file(&path, LIMIT))
            .is_ok()
    }

    fn reference_path(&self, note: &Entry, relative: &str) -> Result<PathBuf> {
        let mut path = note.path.parent().context("missing")?.to_owned();
        for part in relative.split('/') {
            match part {
                "." => (),
                ".." => ensure!(path.pop(), "missing"),
                _ => {
                    ensure!(
                        !part.is_empty() && !part.contains(['\\', ':', '\0']),
                        "missing"
                    );
                    path.push(part);
                }
            }
        }
        // Markdown is untrusted. Only the picker, drop or paste may extend access.
        let granted = self.roots.iter().any(|root| {
            root.id == note.root
                && root
                    .references
                    .iter()
                    .any(|(source, target)| source == &note.path && target == &path)
        });
        if !granted {
            let root = self
                .roots
                .iter()
                .find(|r| r.path == path || (r.folder && path.starts_with(&r.path)))
                .context("permission")?;
            root.check()?;
            let mut child = root.path.clone();
            for part in path.strip_prefix(&root.path)? {
                child.push(part);
                ensure!(classy_fs::visible(&child, &check(&child)?), "permission");
            }
        }
        Ok(path)
    }

    pub fn open(&mut self, entry: &Entry) -> Result<Value> {
        let (bytes, file) = read_file(&entry.path, LIMIT)?;
        let version = hash(&bytes);
        self.versions.insert(entry.id.clone(), version.clone());
        Ok(json!({"version":version, "bytes":STANDARD.encode(bytes), "dates":dates(&file)}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moving_a_nested_file_keeps_its_version_and_downloads_do_not_add_roots() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path().canonicalize()?;
        let root = dir.join("notes");
        fs::create_dir(&root)?;
        fs::write(root.join("draft.md"), "Draft")?;
        let mut catalog = Catalog::load(dir.join("roots.json"))?;
        let folder = catalog.add(vec![root.clone()])?.remove(0);
        let child = catalog.children(&folder)?.remove(0);
        let source = catalog.get(child["id"].as_str().unwrap())?;
        catalog.open(&source)?;
        let target = dir.join("out.md");
        let moved = catalog.relocate(&source, &target)?;
        let next = catalog.get(moved["entry"]["id"].as_str().unwrap())?;
        assert!(catalog.get(&source.id).is_err());
        assert_eq!(catalog.versions[&next.id], hash(b"Draft"));
        assert_eq!(fs::read_to_string(target)?, "Draft");
        let copy = dir.join("out.html");
        download(&copy, b"copy")?;
        assert_eq!(fs::read_to_string(copy)?, "copy");
        assert_eq!(catalog.list().len(), 2);
        Ok(())
    }

    #[test]
    fn search_and_move_respect_versions_and_collisions() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path().canonicalize()?;
        let scope = dir.join("roots.json");
        let mut catalog = Catalog::load(scope.clone())?;
        let source = dir.join("Old.md");
        let target = dir.join("New.md");
        fs::write(&source, "Some Text")?;
        fs::write(&target, "Existing")?;
        let entry = catalog.add(vec![source.clone()])?.remove(0);
        catalog.open(&entry)?;
        assert_eq!(
            catalog.text_matches(&[json!(entry.id)], "text")?["hits"],
            json!([entry.id])
        );
        assert!(catalog.relocate(&entry, &target).is_err());
        assert_eq!(fs::read_to_string(&target)?, "Existing");
        fs::remove_file(&target)?;
        fs::write(&source, "changed")?;
        assert!(catalog.relocate(&entry, &target).is_err());
        catalog.open(&entry)?;
        catalog.relocate(&entry, &target)?;
        assert!(!source.exists());
        assert_eq!(Catalog::load(scope)?.get(&entry.id)?.path, target);
        assert_eq!(fs::read_to_string(&target)?, "changed");
        Ok(())
    }

    #[test]
    fn save_as_carries_only_the_sources_grants_to_a_sibling_copy() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path().canonicalize()?;
        let scope = dir.join("roots.json");
        let mut catalog = Catalog::load(scope.clone())?;
        let note = dir.join("source.md");
        fs::write(&note, b"draft")?;
        let source = catalog.add(vec![note])?.remove(0);
        let pasted = catalog.paste(&source, "image/png", b"pixels")?;
        fs::write(dir.join("picked.png"), b"picked")?;
        fs::write(dir.join("other.png"), b"other")?;
        catalog.references(&source, &[dir.join("picked.png")])?;
        let version = hash(b"draft");
        let origin = Some((&source, version.as_str()));
        let copy = catalog.save_as(&dir.join("copy.md"), b"copied", origin)?;
        let copy = catalog.get(copy["entry"]["id"].as_str().unwrap())?;
        fs::create_dir(dir.join("nested"))?;
        let nested = catalog.save_as(&dir.join("nested/copy.md"), b"copied", origin)?;
        let nested = catalog.get(nested["entry"]["id"].as_str().unwrap())?;

        let mut catalog = Catalog::load(scope.clone())?;
        assert!(catalog.reference_available(&source, &pasted));
        assert!(catalog.reference_available(&copy, &pasted));
        assert!(catalog.reference_available(&copy, "picked.png"));
        assert!(!catalog.reference_available(&copy, "other.png"));
        assert!(!catalog.reference_available(&nested, "../picked.png"));
        let moved = catalog.relocate(&copy, &dir.join("renamed.md"))?;
        let moved = catalog.get(moved["entry"]["id"].as_str().unwrap())?;
        catalog.remove(&source)?;
        let catalog = Catalog::load(scope)?;
        assert!(catalog.reference_available(&moved, "picked.png"));
        assert!(!catalog.reference_available(&source, "picked.png"));
        Ok(())
    }

    #[test]
    fn references_stay_scoped_to_the_source_and_survive_restart() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path().canonicalize()?;
        let scope = dir.join("roots.json");
        let mut catalog = Catalog::load(scope.clone())?;
        fs::create_dir(dir.join("notes"))?;
        let note = dir.join("notes/a.md");
        let image = dir.join("a #1.png");
        for path in [&note, &image] {
            fs::write(path, b"test")?;
        }
        let source = catalog.add(vec![note])?.remove(0);
        assert!(!catalog.reference_available(&source, "../a #1.png"));
        assert!(catalog.reference(&source, "../a #1.png").is_err());
        assert_eq!(catalog.references(&source, &[image])?, ["../a #1.png"]);
        let name = catalog.paste(&source, "image/png", b"pixels")?;
        assert_eq!(fs::read(dir.join("notes").join(&name))?, b"pixels");
        assert!(catalog.paste(&source, "text/html", b"bad").is_err());
        let mut catalog = Catalog::load(scope)?;
        assert_eq!(catalog.list().len(), 1);
        assert_eq!(
            catalog.reference(&source, "../a #1.png")?["bytes"],
            STANDARD.encode("test")
        );
        assert!(catalog.reference_available(&source, "../a #1.png"));
        fs::remove_file(dir.join("a #1.png"))?;
        assert!(!catalog.reference_available(&source, "../a #1.png"));
        assert!(catalog.reference(&source, &name).is_ok());
        assert!(catalog.reference(&source, "../roots.json").is_err());
        assert!(catalog.reference(&source, "/a.png").is_err());
        catalog.remove(&source)?;
        assert!(catalog.reference(&source, &name).is_err());
        Ok(())
    }

    #[test]
    fn dates_follow_the_opened_or_saved_file_and_stay_out_of_listings() -> Result<()> {
        use std::time::{Duration, UNIX_EPOCH};
        let temp = tempfile::tempdir()?;
        let root = temp.path().canonicalize()?;
        let mut catalog = Catalog::load(root.join("roots.json"))?;
        let path = root.join("Draft.md");
        let first = catalog.save_as(&path, b"# Draft", None)?;
        let entry = catalog.get(first["entry"]["id"].as_str().unwrap())?;
        assert!(first["dates"]["updatedAt"].is_number());
        assert!(first["entry"].get("dates").is_none());
        assert!(catalog.list()[0].get("dates").is_none());
        let timestamp = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        fs::File::options()
            .write(true)
            .open(&path)?
            .set_modified(timestamp)?;
        let read = catalog.open(&entry)?;
        assert_eq!(read["dates"]["updatedAt"], 1_700_000_000_000_i64);
        assert_eq!(
            read["dates"]["createdAt"].is_number(),
            path.metadata()?.created().is_ok()
        );
        let saved = catalog.update(&entry, b"Changed", read["version"].as_str().unwrap())?;
        assert_ne!(saved["dates"]["updatedAt"], read["dates"]["updatedAt"]);
        #[cfg(any(target_os = "macos", windows))]
        assert_eq!(saved["dates"]["createdAt"], read["dates"]["createdAt"]);
        assert_eq!(saved["dates"], catalog.open(&entry)?["dates"]);
        let copy = catalog.save_as(&root.join("Copy.md"), b"Copy", None)?;
        let target = catalog.get(copy["entry"]["id"].as_str().unwrap())?;
        assert!(copy["dates"]["updatedAt"].is_number());
        assert_eq!(copy["dates"], catalog.open(&target)?["dates"]);
        Ok(())
    }

    #[test]
    fn edits_respect_disk_changes_and_never_clobber_new_files() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().canonicalize()?.join("Draft.md");
        let (first, _) = save(&path, b"draft\r\n", None)?;
        let (changed, _) = save(&path, b"edited\r\n", Some(&first))?;
        assert_ne!(first, changed);
        assert_eq!(
            save(&path, b"stale", Some(&first)).unwrap_err().to_string(),
            "changed"
        );
        assert!(save(&path, b"overwrite", None).is_err());
        assert_eq!(read(&path, LIMIT)?, b"edited\r\n");
        assert_eq!(read(&path, 7).unwrap_err().to_string(), "tooLarge");
        Ok(())
    }

    #[test]
    fn new_items_stay_under_the_open_folder_and_have_disk_versions() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().canonicalize()?;
        let folder = root.join("Notes");
        fs::create_dir(&folder)?;
        let mut catalog = Catalog::load(root.join("roots.json"))?;
        let parent = catalog.add(vec![folder.clone()])?.remove(0);
        let sub = catalog.create_folder(&parent, "Drafts")?;
        ensure!(sub.folder);
        assert_eq!(sub.root, parent.id);
        assert!(catalog.create_folder(&parent, "Drafts").is_err());
        for name in [
            "",
            "  ",
            ".",
            "..",
            ".hidden",
            "../Other",
            "/absolute",
            "a/b",
            "a\\b",
        ] {
            assert!(catalog.create_folder(&parent, name).is_err());
        }
        assert!(!root.join("Other").exists());
        let target = sub.path.join("First.md");
        let saved = catalog.save_as(&target, b"# First", None)?;
        assert_eq!(saved["parents"], json!([parent.summary(), sub.summary()]));
        assert_eq!(catalog.list(), vec![parent.summary()]);
        let file = catalog.get(saved["entry"]["id"].as_str().unwrap())?;
        assert_eq!(file.summary(), catalog.children(&sub)?[0]);
        assert!(catalog.create_folder(&file, "Other").is_err());
        let version = &catalog.versions[&file.id];
        assert_eq!(version, &hash(b"# First"));
        save(&target, b"second", Some(version))?;
        assert!(
            catalog
                .save_as(&target, b"stale", Some((&file, &hash(b"# First"))))
                .is_err()
        );
        assert_eq!(fs::read(&target)?, b"second");
        let elsewhere = catalog.save_as(&root.join("Elsewhere.md"), b"", None)?;
        assert_eq!(elsewhere["parents"], json!([]));
        assert_eq!(catalog.list().len(), 2);
        Ok(())
    }

    #[test]
    fn only_selected_roots_survive_restart() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().canonicalize()?;
        let scope = root.join("a.json");
        let folder = root.join("project");
        fs::create_dir(&folder)?;
        fs::write(folder.join("file.md"), b"text")?;
        fs::write(folder.join(".private"), b"hidden")?;
        fs::create_dir(folder.join("subfolder"))?;
        let mut catalog = Catalog::load(scope.clone())?;
        let item = catalog.add(vec![folder.clone(), folder.clone()])?.remove(0);
        assert_eq!(catalog.list().len(), 1);
        assert!(
            !catalog.list()[0]
                .to_string()
                .contains(root.to_str().unwrap())
        );
        let children = catalog.children(&item)?;
        assert_eq!(children.len(), 2);
        assert_eq!(children[0]["name"], "subfolder");
        let id = children[1]["id"].as_str().unwrap();
        let file = catalog.get(id)?;
        assert!(catalog.remove(&file).is_err());
        assert_eq!(catalog.open(&file)?["bytes"], "dGV4dA==");
        let mut loaded = Catalog::load(scope.clone())?;
        assert_eq!(loaded.list(), catalog.list());
        assert!(loaded.get(id).is_err());
        assert_eq!(loaded.children(&item)?, children);
        assert!(Catalog::load(root.join("b.json"))?.list().is_empty());
        loaded.remove(&item)?;
        assert!(loaded.get(id).is_err());
        assert!(folder.join("file.md").is_file());
        assert!(Catalog::load(scope)?.list().is_empty());
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn rejects_links_and_replaced_parents() -> Result<()> {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir()?;
        let root = temp.path().canonicalize()?;
        let folder = root.join("real");
        fs::create_dir(&folder)?;
        let mut catalog = Catalog::load(root.join("roots.json"))?;
        let parent = catalog.add(vec![folder.clone()])?.remove(0);
        let path = folder.join("file.md");
        let (version, _) = save(&path, b"text", None)?;
        let link = root.join("link");
        symlink(&path, &link)?;
        assert!(read(&link, LIMIT).is_err());
        assert!(selected(&link).is_err());
        assert!(catalog.save_as(&link, b"stale", None).is_err());
        fs::rename(&folder, root.join("moved"))?;
        symlink(root.join("moved"), &folder)?;
        assert!(read(&path, LIMIT).is_err());
        assert!(save(&path, b"stale", Some(&version)).is_err());
        assert!(catalog.create_folder(&parent, "Other").is_err());
        Ok(())
    }
}
