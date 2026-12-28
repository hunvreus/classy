//! Project a device manifest into the OS. Only open files and pinned entries
//! enter the replica engine. The filesystem never posts individual write chunks.
mod creation;
mod provider;
use super::*;
use std::{
    collections::{BTreeMap, HashMap},
    os::unix::fs::{DirBuilderExt, MetadataExt},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::SystemTime,
};

struct Remote {
    url: String,
    token: String,
    client: Client,
}

#[derive(Clone)]
enum Source {
    Folder,
    Note(String),
    Media(Asset),
    Temporary,
    Pending(Option<String>),
}

struct Revision {
    name: String,
    size: u64,
    source: Source,
    stamp: String,
}

struct Item {
    deferred: Option<Revision>,
    handle: Option<fs::File>,
    pending: bool,
    truncated: Option<std::time::Instant>,
    name: String,
    size: u64,
    source: Source,
    stamp: String,
    modified: SystemTime,
    opens: u32,
    dir: PathBuf,
}
type Shared = Arc<Mutex<Item>>;

fn persist(path: &Path, data: &[u8]) -> Result<()> {
    let parent = path.parent().context("Missing cache directory")?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    tmp.write_all(data)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    fs::File::open(parent)?.sync_all()?;
    Ok(())
}

impl Item {
    fn update(&mut self, revision: Revision) {
        self.deferred = None;
        if self.dirty() {
            // A dirty file keeps its local path and size, but reconciliation
            // needs the latest remote version to detect a concurrent edit.
            if let (Source::Media(current), Source::Media(next)) =
                (&mut self.source, revision.source)
            {
                current.revision = next.revision;
                current.size = next.size;
            }
            return;
        }
        if self.stamp == revision.stamp {
            return;
        }
        if self.opens != 0 {
            self.deferred = Some(revision);
            return;
        }
        self.name = revision.name;
        self.stamp = revision.stamp;
        self.size = revision.size;
        self.source = revision.source;
        self.modified = SystemTime::now();
    }

    fn path(&self) -> PathBuf {
        self.dir.join("data").join(&self.name)
    }
    fn dirty(&self) -> bool {
        self.pending
    }
    fn mark(&mut self) -> Result<()> {
        if !self.dirty() {
            persist(&self.dir.join("dirty"), self.name.as_bytes())?;
            self.pending = true;
        }
        Ok(())
    }
    fn ready(&self) -> bool {
        self.path().is_file()
            && fs::read(self.dir.join("stamp")).is_ok_and(|v| v == self.stamp.as_bytes())
    }
    fn hydrate(&mut self, remote: &Remote) -> Result<()> {
        if self.opens == 0 && !self.dirty() && !self.ready() {
            self.transfer(remote)?;
        }
        self.size = self.path().metadata()?.len();
        Ok(())
    }
    fn transfer(&mut self, remote: &Remote) -> Result<()> {
        ensure!(self.opens == 0, "File still open");
        let root = self.dir.join("data");
        let state = self.dir.join("journal");
        fs::create_dir_all(&root)?;
        fs::create_dir_all(&state)?;
        let Remote { url, token, client } = remote;
        match &self.source {
            Source::Note(id) => sync(
                &Recovery::from_env(),
                &root,
                &state,
                Some((&[], &self.stamp)),
                &format!("{url}/files/{id}"),
                token,
                client,
            )?,
            Source::Media(asset) => media::prepare(
                &root,
                &state,
                &Asset {
                    name: self.name.clone(),
                    ..asset.clone()
                },
            )?
            .sync(&Recovery::from_env(), url, token, client)?,
            _ => bail!("Not a remote file"),
        }
        if self.dirty() && matches!(self.source, Source::Note(_)) {
            let db = Connection::open(state.join("replica.sqlite"))?;
            let head: String = db.query_row("SELECT head FROM replica", [], |r| r.get(0))?;
            let head: Head = serde_json::from_str(&head)?;
            // A successful idempotent replay may acknowledge an older save.
            let accepted = filename(&head.path)?;
            ensure!(
                read_file(&root.join(accepted))?.as_ref() == Some(&head.text),
                "Newer save pending replay"
            );
            self.name = accepted.to_owned();
        }
        self.size = self.path().metadata()?.len();
        persist(&self.dir.join("stamp"), self.stamp.as_bytes())?;
        if self.dirty() {
            fs::remove_file(self.dir.join("dirty"))?;
            self.pending = false;
        }
        self.modified = SystemTime::now();
        Ok(())
    }
}

#[derive(Default, Clone)]
struct Catalog {
    cursor: Option<String>,
    items: HashMap<u64, Shared>,
    keys: HashMap<String, u64>,
    folders: std::collections::HashSet<u64>,
    names: BTreeMap<(u64, String), u64>,
    children: HashMap<u64, Arc<Vec<(String, u64, bool)>>>,
    next: u64,
}
fn safe(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains(['/', '\\', ':', '\0'])
        && name.len() <= 255
}

impl Catalog {
    fn children(&mut self, parent: u64) -> Arc<Vec<(String, u64, bool)>> {
        self.children
            .entry(parent)
            .or_insert_with(|| {
                Arc::new(
                    self.names
                        .range((parent, String::new())..)
                        .take_while(|((folder, _), _)| *folder == parent)
                        .map(|((_, name), id)| (name.clone(), *id, self.folders.contains(id)))
                        .collect(),
                )
            })
            .clone()
    }

    fn refresh(&mut self, cache: &Path, tree: Manifest) -> Result<Vec<(Shared, Revision)>> {
        let mut busy = Vec::new();
        let old = &self.keys;
        let mut keys = HashMap::new();
        let mut folders_by_id = std::collections::HashSet::new();
        let mut items = HashMap::new();
        let mut names = BTreeMap::new();
        let mut labels = std::collections::HashSet::new();
        let mut next = self.next.max(1);
        let mut add = |key: String,
                       parent: u64,
                       name: String,
                       size: u64,
                       source: Source,
                       stamp: String|
         -> Result<u64> {
            ensure!(safe(&name) && valid_id(&key), "Unsafe Drive name or ID");
            let ino = if key == "root" {
                1
            } else {
                old.get(&key).copied().unwrap_or_else(|| {
                    next += 1;
                    next
                })
            };
            let mut label = name.clone();
            if !labels.insert((parent, label.to_lowercase())) {
                let (base, ext) = name
                    .rsplit_once('.')
                    .map_or((name.as_str(), String::new()), |(stem, ext)| {
                        (stem, format!(".{ext}"))
                    });
                let mut index = 2;
                loop {
                    label = format!("{base} ({index}){ext}");
                    if labels.insert((parent, label.to_lowercase())) {
                        break;
                    }
                    index += 1;
                }
            }
            ensure!(
                names.insert((parent, label), ino).is_none() && !items.contains_key(&ino),
                "Duplicate Drive entry"
            );
            keys.insert(key.clone(), ino);
            if matches!(source, Source::Folder) {
                folders_by_id.insert(ino);
            }
            let dir = cache.join(&key);
            let shared = if let Some(previous) = self.items.get(&ino) {
                let revision = Revision {
                    name,
                    stamp,
                    size,
                    source,
                };
                if let Ok(mut item) = previous.try_lock() {
                    item.update(revision);
                } else if !matches!(revision.source, Source::Pending(_)) {
                    // Pending creations have no remote state to apply. Never wait
                    // on their upload while holding the namespace lock.
                    // Wait for hydration outside the catalog lock so other files remain usable.
                    busy.push((previous.clone(), revision));
                }
                previous.clone()
            } else {
                let dirty = read_file(&dir.join("dirty"))?;
                let local = dirty.as_ref().unwrap_or(&name);
                ensure!(safe(local), "Unsafe recovery path");
                let path = dir.join("data").join(local);
                let size = if dirty.is_some() {
                    path.metadata()?.len()
                } else {
                    size
                };
                Arc::new(Mutex::new(Item {
                    deferred: None,
                    handle: None,
                    pending: dirty.is_some(),
                    truncated: None,
                    name: dirty.unwrap_or(name),
                    size,
                    source,
                    stamp,
                    dir,
                    modified: SystemTime::now(),
                    opens: 0,
                }))
            };
            items.insert(ino, shared);
            Ok(ino)
        };
        add(
            "root".into(),
            0,
            "Classy".into(),
            0,
            Source::Folder,
            String::new(),
        )?;
        let mut folders = HashMap::from([(Vec::new(), 1)]);
        let mut folder_ids = HashMap::new();
        let mut dirs = tree.directories;
        dirs.sort_by_key(|d| d.parents.len());
        for mut d in dirs {
            if let Some(name) = d.parents.pop() {
                let parent = *folders.get(&d.parents).context("Missing parent")?;
                let id = d.id.context("Missing folder ID")?;
                let ino = add(
                    format!("folder-{id}"),
                    parent,
                    name.clone(),
                    0,
                    Source::Folder,
                    String::new(),
                )?;
                d.parents.push(name);
                folders.insert(d.parents, ino);
                folder_ids.insert(Some(id), ino);
            } else {
                folder_ids.insert(d.id, 1);
            }
        }
        // Reattach local creations after a remount, scoped by the original folder ID.
        for entry in cache.read_dir()? {
            let entry = entry?;
            let key = entry.file_name().to_string_lossy().into_owned();
            if !key.starts_with("new-") || !entry.file_type()?.is_dir() {
                continue;
            }
            let Some(name) = read_file(&entry.path().join("dirty"))? else {
                continue;
            };
            let folder: Option<String> =
                serde_json::from_slice(&fs::read(entry.path().join("parent"))?)?;
            if let Some(&parent) = folder_ids.get(&folder) {
                add(key, parent, name, 0, Source::Pending(folder), String::new())?;
            }
        }
        let mut files = tree.files;
        files.sort_by(|a, b| a.id.cmp(&b.id));
        for n in files {
            if !safe(&n.name) || !valid_id(&n.id) {
                let _ = writeln!(std::io::stderr(), "Skipped unsupported note path");
                continue;
            }
            let parent = *folders.get(&n.parents).context("Missing note folder")?;
            add(
                format!("note-{}", n.id),
                parent,
                n.name,
                n.size,
                Source::Note(n.id),
                n.updated,
            )?;
        }
        for mut a in tree.media {
            if !safe(&a.name) || !valid_id(&a.id) {
                let _ = writeln!(std::io::stderr(), "Skipped unsupported media path");
                continue;
            }
            let parent = *folders.get(&a.parents).context("Missing asset folder")?;
            a.parents.clear();
            add(
                format!("asset-{}", a.id),
                parent,
                a.name.clone(),
                a.size,
                Source::Media(a.clone()),
                format!("{}/{}", a.revision, a.name),
            )?;
        }
        for (key, ino) in &self.keys {
            if items.contains_key(ino) {
                continue;
            }
            let v = &self.items[ino];
            if key.starts_with("temp-") {
                if let Some((path, _)) = self.names.iter().find(|(_, id)| *id == ino) {
                    names.entry(path.clone()).or_insert(*ino);
                }
            } else if let Ok(item) = v.try_lock()
                && item.opens == 0
            {
                if item.dirty() {
                    let _ = writeln!(
                        std::io::stderr(),
                        "Drive access changed. Recover unsent edits at {}",
                        item.dir.display()
                    );
                } else if item.dir.exists() {
                    fs::remove_dir_all(&item.dir)?;
                }
                continue;
            }
            // Keep the handle until close but remove its name immediately.
            keys.insert(key.clone(), *ino);
            items.insert(*ino, v.clone());
        }
        *self = Self {
            cursor: tree.cursor,
            items,
            names,
            children: HashMap::new(),
            next,
            keys,
            folders: folders_by_id,
        };
        Ok(busy)
    }
}

struct Drive {
    remote: Remote,
    cache: PathBuf,
    catalog: Mutex<Catalog>,
    // Increment when a local publication can invalidate an in-flight listing.
    namespace: Mutex<u64>,
    changed: mpsc::Sender<u64>,
    prune_needed: AtomicBool,
    stopped: AtomicBool,
}
fn denied(err: &anyhow::Error) -> bool {
    err.downcast_ref::<reqwest::Error>()
        .and_then(|e| e.status())
        .is_some_and(|s| matches!(s.as_u16(), 401 | 403 | 404))
}
impl Drive {
    // None means the last known listing is still usable without a server.
    fn refresh(&self, offline: bool) -> Result<Option<Vec<u64>>> {
        let mut cached = false;
        let path = self.cache.join("manifest");
        let remote = &self.remote;
        let mut retried = false;
        let (guard, tree) = loop {
            let generation = *self.namespace.lock().unwrap();
            let cursor = self.catalog.lock().unwrap().cursor.clone();
            let fetched = changes::fetch(
                &path,
                &remote.client,
                &remote.url,
                &remote.token,
                cursor.as_deref(),
            );
            let guard = self.namespace.lock().unwrap();
            let tree = match fetched {
                Ok(_) if generation != *guard => {
                    ensure!(!retried, "Local changes during refresh, retrying later");
                    retried = true;
                    continue;
                }
                Ok(snapshot) => snapshot.commit(&path)?,
                Err(error) if denied(&error) => {
                    let _ = fs::remove_file(path);
                    if self.catalog.lock().unwrap().items.is_empty() {
                        prune(&self.cache, &Catalog::default(), 0)?;
                    }
                    self.stopped.store(true, Ordering::Release);
                    return Err(error);
                }
                Err(error)
                    if path.is_file()
                        && error
                            .downcast_ref::<reqwest::Error>()
                            .is_some_and(|e| e.is_connect() || e.is_timeout()) =>
                {
                    if !self.catalog.lock().unwrap().items.is_empty() {
                        return Ok(None);
                    }
                    cached = true;
                    Some(serde_json::from_slice(&fs::read(path)?)?)
                }
                Err(error) => return Err(error),
            };
            break (guard, tree);
        };
        let mut catalog = self.catalog.lock().unwrap();
        let rebuild = tree.is_some();
        let busy = if let Some(tree) = tree {
            catalog.cursor = None;
            catalog.refresh(&self.cache, tree)?
        } else {
            Vec::new()
        };
        drop(catalog);
        // Network transfers hold an item lock. Let unrelated creates and
        // promotions proceed while waiting, then take a fresh pruning snapshot.
        drop(guard);
        for (shared, revision) in busy {
            shared.lock().unwrap().update(revision);
        }
        if cached {
            return Ok(None);
        }
        let _guard = self.namespace.lock().unwrap();
        let catalog = self.catalog.lock().unwrap();
        let mut queue = vec![];
        for (&ino, shared) in &catalog.items {
            let Ok(item) = shared.try_lock() else {
                continue;
            };
            if matches!(
                item.source,
                Source::Note(_) | Source::Media(_) | Source::Pending(_)
            ) {
                if item.dirty() {
                    self.changed.send(ino)?;
                } else if offline && !item.ready() {
                    queue.push(ino);
                }
            }
        }
        let prune_needed = self.prune_needed.swap(false, Ordering::AcqRel);
        if queue.is_empty() && (offline || (!rebuild && !prune_needed)) {
            return Ok(Some(queue));
        }
        let snapshot = catalog.clone();
        drop(catalog);
        if !offline {
            if let Err(error) = prune(&self.cache, &snapshot, 512 * 1024 * 1024) {
                self.prune_needed.store(true, Ordering::Release);
                return Err(error);
            }
        }
        queue.sort_by_key(|id| {
            !snapshot.items[id]
                .try_lock()
                .is_ok_and(|i| matches!(i.source, Source::Note(_)))
        });
        Ok(Some(queue))
    }
    // Local note creation rebuilds the catalog from this same snapshot.
    // Publish the new attachment there under the namespace lock, retaining
    // the server cursor so the next delta can still include concurrent edits.
    fn record_attachment(&self, parent: &Option<String>, asset: &Asset) -> Result<()> {
        let path = self.cache.join("manifest");
        let mut tree = changes::load(&path)?.context("Missing Drive snapshot")?;
        if tree.media.iter().any(|current| current.id == asset.id) {
            return Ok(());
        }
        let folder = tree
            .directories
            .iter()
            .find(|dir| &dir.id == parent)
            .context("Missing attachment folder")?;
        tree.media.push(Asset {
            parents: folder.parents.clone(),
            ..asset.clone()
        });
        persist(&path, &serde_json::to_vec(&tree)?)
    }

    fn transfer(&self, ino: u64, pin: bool) -> Result<()> {
        let Some(shared) = self.catalog.lock().unwrap().items.get(&ino).cloned() else {
            return Ok(());
        };
        let mut item = shared.lock().unwrap();
        ensure!(!self.stopped.load(Ordering::Acquire), "Drive stopped");
        // A queued retry can race a new O_TRUNC even before the kernel sends open.
        if item
            .truncated
            .is_some_and(|at| at.elapsed() < Duration::from_secs(1))
        {
            return Ok(());
        }
        if pin && item.opens > 0 && !item.ready() {
            bail!("Waiting for open file");
        }
        if item.opens == 0 && item.dirty() != pin && (!pin || !item.ready()) {
            self.prune_needed.store(true, Ordering::Release);
            if let Source::Pending(parent) = &item.source {
                let op = item
                    .dir
                    .file_name()
                    .and_then(|v| v.to_str())
                    .context("Missing operation")?;
                let request = media::NewFile {
                    op,
                    name: &item.name,
                    parent: parent.as_deref(),
                };
                let remote = &self.remote;
                let result = request.send(
                    &item.dir,
                    &item.path(),
                    &remote.url,
                    &remote.token,
                    &remote.client,
                );
                let (asset, hash, changed) = match result {
                    Ok(value) => value,
                    Err(error) => {
                        let issue = serde_json::json!({"path":item.path(),"reason":media::issue_reason(&error)});
                        persist(&item.dir.join("issue.json"), &serde_json::to_vec(&issue)?)?;
                        return Err(error.context(format!(
                            "{} retained at {}",
                            item.name,
                            item.dir.display()
                        )));
                    }
                };
                // The item lock protects the local bytes. Serialize only the
                // promotion, after the upload, with refresh and creation.
                let mut namespace = self.namespace.lock().unwrap();
                ensure!(!self.stopped.load(Ordering::Acquire), "Drive stopped");
                let key = format!("asset-{}", asset.id);
                let target = self.cache.join(&key);
                let mut catalog = self.catalog.lock().unwrap();
                ensure!(
                    catalog.keys.get(op) == Some(&ino)
                        && catalog.names.values().any(|id| *id == ino),
                    "Drive folder changed"
                );
                // A refresh may already have observed our successful POST.
                let duplicate = catalog.keys.get(&key).copied();
                if let Some(other) = duplicate {
                    ensure!(
                        Arc::strong_count(&catalog.items[&other]) == 1,
                        "Attachment in use"
                    );
                    let replica = catalog.items[&other]
                        .try_lock()
                        .map_err(|_| anyhow::anyhow!("Attachment busy"))?;
                    ensure!(
                        replica.opens == 0
                            && !replica.dirty()
                            && !target.join("dirty").try_exists()?
                            && replica.stamp == format!("{}/{}", asset.revision, asset.name),
                        "Attachment changed"
                    );
                    if target.exists() {
                        fs::remove_dir_all(&target)?;
                    }
                }
                let state = item.dir.join("journal");
                fs::create_dir_all(&state)?;
                media::remember(
                    &state,
                    &state.join(format!("{key}.json")),
                    &asset,
                    asset.revision,
                    hash,
                )?;
                let stamp = format!("{}/{}", asset.revision, asset.name);
                persist(&item.dir.join("stamp"), stamp.as_bytes())?;
                ensure!(!target.exists(), "Attachment already materialized");
                self.record_attachment(parent, &asset)?;
                fs::rename(&item.dir, &target)?;
                let previous = op.to_owned();
                item.dir = target;
                item.source = Source::Media(asset);
                item.stamp = stamp;
                let _ = fs::remove_file(item.dir.join("issue.json"));
                if !changed {
                    fs::remove_file(item.dir.join("dirty"))?;
                    item.pending = false;
                }
                if let Some(other) = duplicate {
                    catalog.items.remove(&other);
                    catalog.names.retain(|_, id| *id != other);
                    catalog.children.clear();
                }
                catalog.keys.remove(&previous);
                catalog.keys.insert(key, ino);
                *namespace += 1;
                if changed {
                    self.changed.send(ino)?;
                }
                return Ok(());
            }
            let result = item.transfer(&self.remote);
            if !pin {
                let key = item
                    .dir
                    .file_name()
                    .and_then(|s| s.to_str())
                    .context("Missing item key")?;
                let report = self.cache.join(format!("issue-{key}.json"));
                match &result {
                    Err(error) if needs_attention(error) => {
                        let reason = if error.is::<Review>() {
                            "Conflict. Run classy-drive status to compare both copies."
                        } else {
                            "Sync paused for this file. Run classy-drive status for details."
                        };
                        let issue = serde_json::json!({"path":item.path(),"reason":reason,"detail":error.to_string()});
                        persist(&report, &serde_json::to_vec(&issue)?)?;
                    }
                    Ok(()) => {
                        let _ = fs::remove_file(report);
                    }
                    _ => {}
                }
            }
            result.with_context(|| {
                format!(
                    "Drive file {} retained at {}",
                    item.name,
                    item.dir.display()
                )
            })?;
        }
        Ok(())
    }
}

// Only clean, closed replicas are expendable. Never evict journaled edits.
fn prune(cache: &Path, catalog: &Catalog, limit: u64) -> Result<()> {
    let mut total = 0;
    let mut clean = vec![];
    for entry in fs::read_dir(cache)? {
        let entry = entry?;
        let key = entry.file_name();
        let key = key.to_string_lossy();
        if !key.starts_with("note-") && !key.starts_with("asset-") {
            continue;
        }
        let dir = entry.path();
        if dir.join("dirty").try_exists()? {
            continue;
        }
        let Some(ino) = catalog.keys.get(key.as_ref()) else {
            fs::remove_dir_all(dir)?;
            continue;
        };
        let Ok(item) = catalog.items[ino].try_lock() else {
            continue;
        };
        if item.opens == 0
            && let Ok(meta) = dir.join("stamp").metadata()
        {
            total += item.size;
            clean.push((meta.modified()?, *ino));
        }
    }
    clean.sort_unstable();
    for (_, ino) in clean {
        if total <= limit {
            break;
        }
        let Ok(item) = catalog.items[&ino].try_lock() else {
            continue;
        };
        if item.opens == 0 && !item.dir.join("dirty").try_exists()? {
            fs::remove_dir_all(&item.dir)?;
            total = total.saturating_sub(item.size);
        }
    }
    Ok(())
}

fn private(path: &Path) -> Result<()> {
    if !path.exists() {
        fs::DirBuilder::new().mode(0o700).create(path)?;
    }
    let meta = path.symlink_metadata()?;
    ensure!(
        meta.is_dir() && meta.uid() == unsafe { libc::geteuid() } && meta.mode() & 0o077 == 0,
        "Expected private directory (0700): {}",
        path.display()
    );
    Ok(())
}

fn separate_paths(root: &Path, cache: &Path) -> Result<()> {
    let root = root.canonicalize()?;
    let cache = cache.canonicalize()?;
    ensure!(
        !cache.starts_with(&root) && !root.starts_with(&cache),
        "Drive overlaps cache"
    );
    Ok(())
}

pub fn run(root: &Path, url: String, token: String, client: Client, offline: bool) -> Result<()> {
    private(root)?;
    ensure!(
        root.read_dir()?.next().is_none(),
        "Choose an empty Drive folder"
    );
    let base = PathBuf::from(env::var_os("HOME").context("Missing HOME")?).join(".classy-drive");
    private(&base)?;
    separate_paths(root, &base)?;
    let hash = ring::digest::digest(&ring::digest::SHA256, format!("{url}\n{token}").as_bytes());
    let cache = base.join(
        hash.as_ref()
            .iter()
            .map(|v| format!("{v:02x}"))
            .collect::<String>(),
    );
    private(&cache)?;
    let _lock = lock_state(&cache)?;
    let supervised = env::var_os("CLASSY_SUPERVISED").is_some();
    // Only the standalone service owns the active device marker used by its CLI.
    if !supervised {
        persist(
            &base.join("active"),
            cache.file_name().unwrap().as_encoded_bytes(),
        )?;
    }
    for entry in cache.read_dir()? {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with("temp-") {
            if entry.path().join("dirty").try_exists()? {
                let _ = writeln!(
                    std::io::stderr(),
                    "Interrupted editor save retained at {}",
                    entry.path().display()
                );
            } else {
                fs::remove_dir_all(entry.path())?;
            }
        }
    }
    // A fresh credential must never acquire another device's pending edits.
    for entry in base.read_dir()? {
        let dir = entry?.path();
        if dir != cache
            && dir.symlink_metadata()?.is_dir()
            && dir
                .read_dir()?
                .flatten()
                .any(|v| v.path().join("dirty").is_file())
        {
            let _ = writeln!(
                std::io::stderr(),
                "Unsent edits from another Drive registration remain at {}",
                dir.display()
            );
        }
    }
    let (changed, dirty) = mpsc::channel();
    let drive = Arc::new(Drive {
        remote: Remote { url, token, client },
        cache,
        catalog: Mutex::default(),
        namespace: Mutex::default(),
        changed,
        prune_needed: AtomicBool::new(true),
        stopped: AtomicBool::new(false),
    });
    let queue = drive.refresh(offline)?;
    let mut config = fuser::Config::default();
    config.n_threads = Some(4);
    config.mount_options = vec![
        fuser::MountOption::FSName("classy-drive".into()),
        fuser::MountOption::NoDev,
        fuser::MountOption::NoSuid,
        fuser::MountOption::NoExec,
    ];
    let session = fuser::spawn_mount(provider::Provider(drive.clone()), root, &config)
        .context("Classy Drive requires Linux FUSE")?;
    let (tx, rx) = mpsc::sync_channel(1);
    let stop = drive.clone();
    let wake = tx.clone();
    ctrlc::set_handler(move || {
        stop.stopped.store(true, Ordering::Release);
        let _ = wake.try_send(());
    })?;
    let keep_offline = Arc::new(AtomicBool::new(offline));
    if supervised {
        let stop = drive.clone();
        let wake = tx.clone();
        let policy = keep_offline.clone();
        thread::spawn(move || {
            use std::io::BufRead;
            for line in std::io::stdin()
                .lock()
                .lines()
                .map_while(std::io::Result::ok)
            {
                match line.as_str() {
                    "offline" => policy.store(true, Ordering::Release),
                    "onDemand" => policy.store(false, Ordering::Release),
                    "retry" => {}
                    _ => break,
                }
                let _ = wake.try_send(());
            }
            stop.stopped.store(true, Ordering::Release);
            let _ = wake.try_send(());
        });
    }
    let wake = tx.clone();
    let connected = watch::listen(&drive.remote.url, &drive.remote.token, tx, false);
    // A failed transfer may have no subsequent filesystem or server event.
    let retry_needed = Arc::new(AtomicBool::new(queue.is_none()));
    let retry_due = retry_needed.clone();
    let retry = drive.clone();
    thread::spawn(move || {
        let mut last = std::time::Instant::now();
        while !retry.stopped.load(Ordering::Acquire) {
            if fs::remove_file(retry.cache.join("retry")).is_ok()
                || (last.elapsed() >= Duration::from_secs(30)
                    && retry_due.swap(false, Ordering::AcqRel))
            {
                last = std::time::Instant::now();
                let _ = wake.try_send(());
            }
            thread::sleep(Duration::from_secs(2));
        }
    });
    let retry_write = retry_needed.clone();
    let writer = drive.clone();
    let pin_writes = keep_offline.clone();
    thread::spawn(move || {
        while let Ok(ino) = dirty.recv() {
            let result = writer.transfer(ino, false).and_then(|_| {
                if pin_writes.load(Ordering::Acquire) {
                    writer.transfer(ino, true)
                } else {
                    Ok(())
                }
            });
            if let Err(e) = result {
                if !needs_attention(&e) {
                    retry_write.store(true, Ordering::Release);
                }
                let _ = writeln!(std::io::stderr(), "{e:#}");
            }
        }
    });
    let initial = if queue.is_some() {
        "Drive connected"
    } else {
        "Drive offline"
    };
    let _ = writeln!(std::io::stdout(), "{initial}");
    // Keep prefetch independent of membership refreshes and interactive saves.
    let (pins, requests) = mpsc::sync_channel::<Vec<u64>>(1);
    let retry_pin = retry_needed.clone();
    let pinned = drive.clone();
    if offline || supervised {
        let policy = keep_offline.clone();
        thread::spawn(move || {
            while let Ok(queue) = requests.recv() {
                let mut complete = true;
                for ino in queue {
                    if pinned.stopped.load(Ordering::Acquire) {
                        return;
                    }
                    if !policy.load(Ordering::Acquire) {
                        complete = false;
                        break;
                    }
                    if let Err(e) = pinned.transfer(ino, true) {
                        retry_pin.store(true, Ordering::Release);
                        complete = false;
                        let _ = writeln!(std::io::stderr(), "{e:#}");
                    }
                }
                if complete
                    && pinned.catalog.lock().unwrap().items.values().all(|item| {
                        item.try_lock().is_ok_and(|v| {
                            matches!(v.source, Source::Temporary | Source::Folder)
                                || (!v.dirty() && v.ready())
                        })
                    })
                {
                    let _ = writeln!(std::io::stdout(), "synced");
                }
            }
        });
        if offline && let Some(queue) = queue {
            let _ = pins.try_send(queue);
        }
    }
    while !drive.stopped.load(Ordering::Acquire) {
        let _ = rx.recv_timeout(watch::interval(&connected));
        if drive.stopped.load(Ordering::Acquire) {
            break;
        }
        let offline = keep_offline.load(Ordering::Acquire);
        match drive.refresh(offline) {
            Ok(None) => {
                retry_needed.store(true, Ordering::Release);
                let _ = writeln!(std::io::stdout(), "Drive offline");
            }
            Ok(Some(next)) if offline => {
                if pins.try_send(next).is_err() {
                    retry_needed.store(true, Ordering::Release);
                }
            }
            Ok(_) => {
                if supervised {
                    let _ = writeln!(std::io::stdout(), "Drive connected");
                }
            }
            Err(e) => {
                if !needs_attention(&e) {
                    retry_needed.store(true, Ordering::Release);
                }
                let _ = writeln!(std::io::stderr(), "{e:#}");
            }
        }
    }
    session.umount_and_join()?;
    if !drive.cache.join("manifest").exists() {
        prune(&drive.cache, &Catalog::default(), 0)?;
        bail!(
            "Drive access revoked. Unsent edits retained in {}",
            drive.cache.display()
        )
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_are_distinct_and_ids_survive_rename() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let tree: Manifest = serde_json::from_str(
            r#"{"handle":"w","scope":"tree:w:","directories":[],"media":[],"files":[{"id":"a","size":0,"name":"Test.md","updated":"1","parents":[]},{"id":"b","size":0,"name":"test.md","updated":"1","parents":[]},{"id":"c","size":0,"name":"../x.md","updated":"1","parents":[]}]}"#,
        )?;
        let mut catalog = Catalog::default();
        catalog.refresh(dir.path(), tree.clone())?;
        assert_eq!(catalog.items.len(), 3);
        let ino = catalog.names[&(1, "test (2).md".into())];
        let mut renamed = tree;
        renamed.files[1].name = "New.md".into();
        renamed.files[1].updated = "2".into();
        catalog.refresh(dir.path(), renamed)?;
        assert_eq!(catalog.names[&(1, "New.md".into())], ino);
        assert_eq!(dir.path().read_dir()?.count(), 0);
        Ok(())
    }
}
