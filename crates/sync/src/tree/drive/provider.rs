use super::*;
use fuser::*;
use std::{ffi::OsStr, os::unix::fs::FileExt};
const TTL: Duration = Duration::from_millis(250);
type Outcome<T> = std::result::Result<T, Errno>;
fn io(err: impl std::fmt::Display) -> Errno {
    let _ = writeln!(std::io::stderr(), "Drive: {err}");
    Errno::EIO
}

pub(super) struct Provider(pub(super) Arc<Drive>);
impl Item {
    fn attr(&self, ino: INodeNo) -> FileAttr {
        let folder = matches!(self.source, Source::Folder);
        FileAttr {
            ino,
            size: self.size,
            blocks: self.size.div_ceil(512),
            atime: self.modified,
            mtime: self.modified,
            ctime: self.modified,
            crtime: self.modified,
            kind: if folder {
                FileType::Directory
            } else {
                FileType::RegularFile
            },
            perm: if folder { 0o700 } else { 0o600 },
            nlink: 1,
            uid: unsafe { libc::geteuid() },
            gid: unsafe { libc::getegid() },
            rdev: 0,
            blksize: 4096,
            flags: 0,
        }
    }
    fn edit(&mut self, action: impl FnOnce(&fs::File) -> std::io::Result<()>) -> Result<()> {
        self.mark()?;
        let standalone;
        let file = if let Some(file) = &self.handle {
            file
        } else {
            standalone = fs::OpenOptions::new().write(true).open(self.path())?;
            &standalone
        };
        action(file)?;
        self.size = file.metadata()?.len();
        self.modified = SystemTime::now();
        Ok(())
    }
}

impl Provider {
    fn active(&self) -> Outcome<()> {
        if self.0.stopped.load(Ordering::Acquire) {
            return Err(Errno::EACCES);
        }
        Ok(())
    }
    fn node(&self, ino: INodeNo) -> Outcome<Shared> {
        self.active()?;
        let catalog = self.0.catalog.lock().unwrap();
        catalog.items.get(&ino.0).cloned().ok_or(Errno::ENOENT)
    }
    fn find(&self, parent: INodeNo, name: &OsStr) -> Outcome<INodeNo> {
        self.0
            .catalog
            .lock()
            .unwrap()
            .names
            .get(&(parent.0, name.to_str().ok_or(Errno::EINVAL)?.into()))
            .copied()
            .map(INodeNo)
            .ok_or(Errno::ENOENT)
    }
    fn stat(&self, ino: INodeNo) -> Outcome<FileAttr> {
        Ok(self.node(ino)?.lock().unwrap().attr(ino))
    }
    fn finish(&self, ino: INodeNo, close: bool) -> Outcome<()> {
        let node = self.node(ino)?;
        let mut item = node.lock().unwrap();
        if close {
            self.0.prune_needed.store(true, Ordering::Release);
            item.opens = item.opens.saturating_sub(1);
            if item.opens == 0 {
                item.handle = None;
                item.truncated = None;
                if let Some(revision) = item.deferred.take() {
                    item.update(revision);
                    if !item.dirty() {
                        // The offline writer also pins the new revision after the last close.
                        self.0.changed.send(ino.0).map_err(io)?;
                    }
                }
            }
        }
        if item.dirty() {
            fs::File::open(item.path())
                .and_then(|f| f.sync_all())
                .map_err(io)?;
            if item.opens == 0 && !matches!(item.source, Source::Temporary) {
                self.0.changed.send(ino.0).map_err(io)?;
            }
        }
        Ok(())
    }
    fn truncate(&self, ino: INodeNo, item: &mut Item, size: u64) -> Outcome<()> {
        if !matches!(item.source, Source::Temporary) {
            item.hydrate(&self.0.remote).map_err(io)?;
        }
        item.edit(|f| f.set_len(size)).map_err(io)?;
        if item.opens == 0 && !matches!(item.source, Source::Temporary) {
            if size == 0 {
                // FUSE can send setattr before open. Close publishes even
                // intentional empty saves. Standalone truncates retry on refresh.
                item.truncated = Some(std::time::Instant::now());
            } else {
                item.truncated = None;
                self.0.changed.send(ino.0).map_err(io)?;
            }
        }
        Ok(())
    }
    fn create_local(&self, parent: INodeNo, name: &OsStr) -> Outcome<FileAttr> {
        let name = name.to_str().filter(|n| safe(n)).ok_or(Errno::EPERM)?;
        let temporary = name.starts_with(['.', '~'])
            || name.ends_with('~')
            || matches!(
                name.to_ascii_lowercase().rsplit('.').next(),
                Some("tmp" | "part" | "swp" | "crdownload")
            );
        let _namespace = (!temporary).then(|| self.0.namespace.lock().unwrap());
        let mut catalog = self.0.catalog.lock().unwrap();
        self.active()?;
        let key = (parent.0, name.to_owned());
        if catalog.names.contains_key(&key) {
            return Err(Errno::EEXIST);
        }
        let source = if temporary {
            Source::Temporary
        } else {
            let folder = if parent.0 == 1 {
                let data = fs::read(self.0.cache.join("manifest")).map_err(io)?;
                let tree: Manifest = serde_json::from_slice(&data).map_err(io)?;
                tree.directories
                    .into_iter()
                    .find(|d| d.parents.is_empty())
                    .ok_or(Errno::ENOENT)?
                    .id
            } else {
                Some(
                    catalog
                        .keys
                        .iter()
                        .find_map(|(k, v)| {
                            (*v == parent.0)
                                .then(|| k.strip_prefix("folder-"))
                                .flatten()
                        })
                        .ok_or(Errno::ENOENT)?
                        .to_owned(),
                )
            };
            Source::Pending(folder)
        };
        let id = format!(
            "{}-{}",
            if temporary { "temp" } else { "new" },
            Uuid::new_v4()
        );
        let dir = self.0.cache.join(&id);
        fs::create_dir_all(dir.join("data")).map_err(io)?;
        let mut item = Item {
            deferred: None,
            handle: None,
            pending: false,
            truncated: None,
            name: name.into(),
            source,
            size: 0,
            opens: 1,
            modified: SystemTime::now(),
            dir,
            stamp: String::new(),
        };
        item.handle = Some(fs::File::create_new(item.path()).map_err(io)?);
        if let Source::Pending(folder) = &item.source {
            persist(
                &item.dir.join("parent"),
                &serde_json::to_vec(folder).map_err(io)?,
            )
            .map_err(io)?;
            item.mark().map_err(io)?;
        }
        catalog.next += 1;
        let ino = catalog.next;
        let attr = item.attr(INodeNo(ino));
        catalog.children.remove(&parent.0);
        catalog.names.insert(key, ino);
        catalog.keys.insert(id, ino);
        catalog.items.insert(ino, Arc::new(Mutex::new(item)));
        Ok(attr)
    }
    fn replacement(&self, parent: INodeNo, name: &OsStr) -> Outcome<INodeNo> {
        match self.find(parent, name) {
            Ok(ino) => {
                let node = self.node(ino)?;
                let mut target = node.lock().unwrap();
                if !matches!(target.source, Source::Note(_) | Source::Media(_)) {
                    return Err(Errno::EPERM);
                }
                target.hydrate(&self.0.remote).map_err(io)?;
                Ok(ino)
            }
            Err(Errno::ENOENT) => {
                let name = name.to_str().ok_or(Errno::EINVAL)?;
                let ino = INodeNo(self.0.create_note(parent.0, name)?);
                // Only the temporary file has a real writer in this case.
                self.finish(ino, true)?;
                Ok(ino)
            }
            Err(error) => Err(error),
        }
    }

    fn remove_temp(&self, parent: INodeNo, name: &OsStr, dest: Option<&OsStr>) -> Outcome<()> {
        let source = self.find(parent, name)?;
        if !matches!(self.node(source)?.lock().unwrap().source, Source::Temporary) {
            return Err(Errno::EPERM);
        }
        let replacement = dest.map(|to| self.replacement(parent, to)).transpose()?;
        // Hydration and creation may block. Recheck both identities under
        // the catalog lock before consuming either file.
        let mut catalog = self.0.catalog.lock().unwrap();
        self.active()?;
        let key = (parent.0, name.to_str().ok_or(Errno::EINVAL)?.to_owned());
        let ino = source.0;
        if catalog.names.get(&key) != Some(&ino) {
            return Err(Errno::EBUSY);
        }
        let node = catalog.items[&ino].clone();
        let mut src = node.try_lock().map_err(|_| Errno::EBUSY)?;
        if src.opens > 0 && dest.is_none() {
            return Err(Errno::EBUSY);
        }
        if let (Some(to), Some(INodeNo(id))) = (dest, replacement) {
            let destination = (parent.0, to.to_str().ok_or(Errno::EINVAL)?.to_owned());
            if catalog.names.get(&destination) != Some(&id) {
                return Err(Errno::EBUSY);
            }
            let mut target = catalog.items[&id].try_lock().map_err(|_| Errno::EBUSY)?;
            if !matches!(target.source, Source::Note(_) | Source::Media(_)) || target.opens > 0 {
                return Err(Errno::EBUSY);
            }
            if !target.ready() && !target.dirty() {
                return Err(Errno::EBUSY);
            }
            if let Some(file) = &src.handle {
                file.sync_all().map_err(io)?;
            }
            target.mark().map_err(io)?;
            fs::rename(src.path(), target.path()).map_err(io)?;
            fs::File::open(target.dir.join("data"))
                .and_then(|d| d.sync_all())
                .map_err(io)?;
            target.truncated = None;
            target.size = src.size;
            target.modified = SystemTime::now();
            target.opens = src.opens;
            target.handle = src.handle.take();
            drop(target);
            // The kernel keeps the source inode across rename, including
            // lookups after the last close. Move the replica to that inode.
            let replica = catalog.items.remove(&id).unwrap();
            catalog.items.insert(ino, replica);
            catalog.names.insert(destination, ino);
            catalog.keys.retain(|_, slot| {
                if *slot == ino {
                    return false;
                }
                if *slot == id {
                    *slot = ino;
                }
                true
            });
            if src.opens == 0 {
                self.0.changed.send(ino).map_err(io)?;
            }
        } else {
            catalog.keys.retain(|_, id| *id != ino);
            catalog.items.remove(&ino);
        }
        catalog.children.remove(&parent.0);
        catalog.names.remove(&key);
        fs::remove_dir_all(&src.dir).map_err(io)
    }
}
fn done(reply: ReplyEmpty, result: Outcome<()>) {
    match result {
        Ok(()) => reply.ok(),
        Err(e) => reply.error(e),
    }
}

impl Filesystem for Provider {
    fn destroy(&self) {
        self.0.stopped.store(true, Ordering::Release);
    }
    fn lookup(&self, _: &Request, parent: INodeNo, name: &OsStr, reply: ReplyEntry) {
        match self.find(parent, name).and_then(|ino| self.stat(ino)) {
            Ok(attr) => reply.entry(&TTL, &attr, Generation(0)),
            Err(e) => reply.error(e),
        }
    }
    fn getattr(&self, _: &Request, ino: INodeNo, _: Option<FileHandle>, reply: ReplyAttr) {
        match self.stat(ino) {
            Ok(attr) => reply.attr(&TTL, &attr),
            Err(e) => reply.error(e),
        }
    }
    fn open(&self, _: &Request, ino: INodeNo, _: OpenFlags, _: bool, reply: ReplyOpen) {
        match self.node(ino).and_then(|node| {
            let mut item = node.lock().unwrap();
            if matches!(item.source, Source::Folder) {
                return Err(Errno::EISDIR);
            }
            if !matches!(item.source, Source::Temporary) {
                item.hydrate(&self.0.remote).map_err(io)?;
            }
            if item.handle.is_none() {
                item.handle = Some(
                    fs::OpenOptions::new()
                        .read(true)
                        .write(true)
                        .open(item.path())
                        .map_err(io)?,
                );
            }
            item.opens += 1;
            Ok(())
        }) {
            Ok(()) => reply.opened(FileHandle(ino.0), FopenFlags::FOPEN_DIRECT_IO),
            Err(e) => reply.error(e),
        }
    }
    fn read(
        &self,
        _: &Request,
        ino: INodeNo,
        _: FileHandle,
        offset: u64,
        size: u32,
        _: OpenFlags,
        _: Option<LockOwner>,
        reply: ReplyData,
    ) {
        let mut buf = vec![0; size as usize];
        match self.node(ino).and_then(|node| {
            node.lock()
                .unwrap()
                .handle
                .as_ref()
                .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::NotFound))
                .and_then(|file| file.read_at(&mut buf, offset))
                .map_err(io)
        }) {
            Ok(n) => reply.data(&buf[..n]),
            Err(e) => reply.error(e),
        }
    }
    fn write(
        &self,
        _: &Request,
        ino: INodeNo,
        _: FileHandle,
        offset: u64,
        data: &[u8],
        _: WriteFlags,
        _: OpenFlags,
        _: Option<LockOwner>,
        reply: ReplyWrite,
    ) {
        match self.node(ino).and_then(|node| {
            node.lock()
                .unwrap()
                .edit(|file| file.write_all_at(data, offset))
                .map_err(io)
        }) {
            Ok(()) => reply.written(data.len() as u32),
            Err(e) => reply.error(e),
        }
    }
    fn setattr(
        &self,
        _: &Request,
        ino: INodeNo,
        _: Option<u32>,
        _: Option<u32>,
        _: Option<u32>,
        size: Option<u64>,
        _: Option<TimeOrNow>,
        _: Option<TimeOrNow>,
        _: Option<SystemTime>,
        _: Option<FileHandle>,
        _: Option<SystemTime>,
        _: Option<SystemTime>,
        _: Option<SystemTime>,
        _: Option<BsdFileFlags>,
        _: bool,
        reply: ReplyAttr,
    ) {
        match self.node(ino).and_then(|node| {
            let mut item = node.lock().unwrap();
            if let Some(size) = size {
                self.truncate(ino, &mut item, size)?;
            }
            Ok(item.attr(ino))
        }) {
            Ok(attr) => reply.attr(&TTL, &attr),
            Err(e) => reply.error(e),
        }
    }
    fn release(
        &self,
        _: &Request,
        ino: INodeNo,
        _: FileHandle,
        _: OpenFlags,
        _: Option<LockOwner>,
        _: bool,
        reply: ReplyEmpty,
    ) {
        done(reply, self.finish(ino, true))
    }
    fn flush(&self, _: &Request, ino: INodeNo, _: FileHandle, _: LockOwner, reply: ReplyEmpty) {
        done(reply, self.finish(ino, false))
    }
    fn fsync(&self, _: &Request, ino: INodeNo, _: FileHandle, _: bool, reply: ReplyEmpty) {
        done(reply, self.finish(ino, false))
    }
    fn readdir(
        &self,
        _: &Request,
        ino: INodeNo,
        _: FileHandle,
        offset: u64,
        mut reply: ReplyDirectory,
    ) {
        if let Err(error) = self.active() {
            return reply.error(error);
        }
        let rows = self.0.catalog.lock().unwrap().children(ino.0);
        for (idx, (name, id, folder)) in rows.iter().enumerate().skip(offset as usize) {
            let kind = if *folder {
                FileType::Directory
            } else {
                FileType::RegularFile
            };
            if reply.add(INodeNo(*id), idx as u64 + 1, kind, name) {
                break;
            }
        }
        reply.ok();
    }
    fn create(
        &self,
        _: &Request,
        parent: INodeNo,
        name: &OsStr,
        _: u32,
        _: u32,
        _: i32,
        _: bool,
        _: Owner,
        _: &[SecurityContext<'_>],
        reply: ReplyCreate,
    ) {
        let result = match name.to_str().filter(|s| filename(s).is_ok()) {
            Some(name) => self
                .0
                .create_note(parent.0, name)
                .and_then(|ino| self.stat(INodeNo(ino))),
            None => self.create_local(parent, name),
        };
        match result {
            Ok(attr) => reply.created(
                &TTL,
                &attr,
                Generation(0),
                FileHandle(attr.ino.0),
                FopenFlags::FOPEN_DIRECT_IO,
            ),
            Err(e) => reply.error(e),
        }
    }
    fn unlink(&self, _: &Request, parent: INodeNo, name: &OsStr, reply: ReplyEmpty) {
        done(reply, self.remove_temp(parent, name, None))
    }
    fn rename(
        &self,
        _: &Request,
        parent: INodeNo,
        name: &OsStr,
        newparent: INodeNo,
        newname: &OsStr,
        flags: RenameFlags,
        _: Option<Owner>,
        reply: ReplyEmpty,
    ) {
        if parent != newparent || !flags.is_empty() {
            reply.error(Errno::EPERM);
        } else {
            done(reply, self.remove_temp(parent, name, Some(newname)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tree::test_server::*;
    const EMPTY: &str = r#"{"handle":"w","scope":"tree:w:folder","directories":[{"id":"folder","parents":[]}],"media":[],"files":[]}"#;
    const CREATED: &str = r#"{"id":"a","size":0,"hash":"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855","updated":"1"}"#;
    fn setup(dir: &Path, url: String) -> (Provider, mpsc::Receiver<u64>) {
        let (changed, rx) = mpsc::channel();
        (
            Provider(Arc::new(Drive {
                cache: dir.to_owned(),
                remote: Remote {
                    url,
                    client: Client::new(),
                    token: "test".into(),
                },
                catalog: Mutex::default(),
                namespace: Mutex::default(),
                changed,
                prune_needed: AtomicBool::new(true),
                stopped: AtomicBool::new(false),
            })),
            rx,
        )
    }
    #[test]
    fn listing_fetch_does_not_lock_creates_or_install_an_obsolete_response() -> Result<()> {
        let (started, wait) = mpsc::channel();
        let (release, paused) = mpsc::channel();
        let (url, worker) = server_with_hook(
            vec![
                ("GET /tree", VERSIONED),
                ("GET /tree?since=v1 ", TREE),
                ("GET /tree?since=v1 ", ""),
            ],
            move |response| {
                if response == TREE {
                    started.send(()).unwrap();
                    paused.recv_timeout(Duration::from_secs(10)).unwrap();
                }
            },
        );
        let dir = tempfile::tempdir()?;
        let (provider, _rx) = setup(dir.path(), url);
        provider.0.refresh(false)?;
        let drive = provider.0.clone();
        let refresh = thread::spawn(move || drive.refresh(false));
        wait.recv_timeout(Duration::from_secs(10))?;
        *provider
            .0
            .namespace
            .try_lock()
            .expect("network held namespace") += 1;
        release.send(())?;
        refresh.join().unwrap()?;
        worker.join().unwrap();
        assert_eq!(
            changes::load(&dir.path().join("manifest"))?
                .unwrap()
                .cursor
                .as_deref(),
            Some("v1")
        );
        assert!(
            !provider
                .0
                .catalog
                .lock()
                .unwrap()
                .keys
                .contains_key("note-b")
        );
        Ok(())
    }

    #[test]
    fn directory_pages_reuse_sorted_rows_until_mutation_and_reject_revocation() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let (provider, _rx) = setup(dir.path(), "http://localhost".into());
        let rows = || provider.0.catalog.lock().unwrap().children(1);
        provider.create_local(INodeNo(1), "z.tmp".as_ref()).unwrap();
        let initial = rows();
        assert!(Arc::ptr_eq(&initial, &rows()));
        provider.create_local(INodeNo(1), "a.tmp".as_ref()).unwrap();
        assert_eq!(rows()[0].0, "a.tmp");
        assert_eq!(initial.len(), 1);
        provider.0.stopped.store(true, Ordering::Release);
        assert_eq!(provider.active(), Err(Errno::EACCES));
        assert!(matches!(
            provider.create_local(INodeNo(1), "b.tmp".as_ref()),
            Err(Errno::EACCES)
        ));
        assert_eq!(
            provider.remove_temp(INodeNo(1), "a.tmp".as_ref(), None),
            Err(Errno::EACCES)
        );
        assert_eq!(rows().len(), 2);
        Ok(())
    }

    #[test]
    fn mount_and_cache_must_be_disjoint_even_through_aliases() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let cache = dir.path().join("cache");
        let alias = dir.path().join("alias");
        fs::create_dir_all(cache.join("child"))?;
        std::os::unix::fs::symlink(&cache, &alias)?;
        assert!(separate_paths(&alias.join("child"), &cache).is_err());
        assert!(separate_paths(dir.path(), &alias).is_err());
        assert!(separate_paths(&cache, &alias).is_err());
        fs::create_dir(dir.path().join("mount"))?;
        separate_paths(&dir.path().join("mount"), &cache)
    }

    #[test]
    fn unchanged_manifest_retries_pins_and_dirty_files() -> Result<()> {
        let (url, worker) = server(vec![
            ("GET /tree", VERSIONED),
            ("GET /tree?since=v1 ", ""),
            ("GET /files/a/head", HEAD),
            ("GET /tree?since=v1 ", ""),
        ]);
        let dir = tempfile::tempdir()?;
        let (provider, rx) = setup(dir.path(), url);
        let drive = &provider.0;
        let pins = drive.refresh(true)?.unwrap();
        assert_eq!(pins.len(), 1);
        assert_eq!(drive.refresh(true)?.unwrap(), pins);
        let item = provider.node(INodeNo(pins[0])).unwrap();
        let mut item = item.lock().unwrap();
        item.hydrate(&drive.remote)?;
        item.edit(|file| file.write_all_at(b"new", 0))?;
        drop(item);
        assert!(drive.refresh(true)?.unwrap().is_empty());
        assert_eq!(rx.try_recv()?, pins[0]);
        worker.join().unwrap();
        Ok(())
    }

    #[test]
    fn dirty_attachment_uses_refreshed_revision_and_clears_review_on_resolution() -> Result<()> {
        const OLD: &str = r#"{"handle":"w","scope":"tree:w:","directories":[],"media":[{"id":"a","name":"A.png","parents":[],"revision":7,"size":4}],"files":[]}"#;
        const NEW: &str = r#"{"handle":"w","scope":"tree:w:","directories":[],"media":[{"id":"a","name":"B.png","parents":[],"revision":8,"size":4}],"files":[]}"#;
        const REMOTE: &str =
            "HTTP/1.1 200 OK\r\nETag: \"8\"\r\nContent-Length: 4\r\nConnection: close\r\n\r\nthem";
        let (url, worker) = server(vec![
            ("GET /tree", OLD),
            (
                "GET /tree/media/a",
                "HTTP/1.1 200 OK\r\nETag: \"7\"\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbase",
            ),
            ("GET /tree", NEW),
            ("GET /tree/media/a", REMOTE),
            ("GET /tree/media/a", REMOTE),
        ]);
        let dir = tempfile::tempdir()?;
        let (provider, rx) = setup(dir.path(), url);
        let drive = &provider.0;
        let ino = drive.refresh(true)?.unwrap()[0];
        let item = provider.node(INodeNo(ino)).unwrap();
        item.lock().unwrap().hydrate(&drive.remote)?;
        item.lock()
            .unwrap()
            .edit(|file| file.write_all_at(b"mine", 0))?;
        drive.refresh(false)?;
        assert_eq!(rx.try_recv()?, ino);
        let error = drive.transfer(ino, false).unwrap_err();
        assert!(needs_attention(&error));
        let review = error.downcast::<Review>()?;
        assert_eq!(fs::read(review.local)?, b"mine");
        assert_eq!(fs::read(review.remote.unwrap())?, b"them");
        let report = dir.path().join("issue-asset-a.json");
        assert!(fs::read_to_string(&report)?.contains(&review.receipt));
        item.lock()
            .unwrap()
            .edit(|file| file.write_all_at(b"them", 0))?;
        drive.transfer(ino, false)?;
        assert!(!report.exists());
        assert!(!item.lock().unwrap().dirty());
        worker.join().unwrap();
        Ok(())
    }

    #[test]
    fn pending_upload_allows_creates_and_reconciles_refresh() -> Result<()> {
        const RECEIPT: &str = r#"{"id":"asset","revision":7}"#;
        let (started, wait) = mpsc::channel();
        let (release, paused) = mpsc::channel();
        let (url, worker) = server_with_hook(
            vec![
                ("GET /tree", EMPTY),
                ("POST /tree/media?", r#"{"allowed":true}"#),
                ("POST /tree/media?", RECEIPT),
            ],
            move |response| {
                if response == RECEIPT {
                    started.send(()).unwrap();
                    paused.recv_timeout(Duration::from_secs(5)).unwrap();
                }
            },
        );
        let dir = tempfile::tempdir()?;
        let (provider, rx) = setup(dir.path(), url);
        provider.0.refresh(false)?;
        let ino = provider
            .create_local(INodeNo(1), "A.png".as_ref())
            .unwrap()
            .ino;
        provider
            .node(ino)
            .unwrap()
            .lock()
            .unwrap()
            .edit(|file| file.write_all_at(&[0, 255, 1, 2], 0))?;
        provider.finish(ino, true).unwrap();
        let drive = provider.0.clone();
        let id = rx.try_recv()?;
        let upload = thread::spawn(move || drive.transfer(id, false));
        wait.recv_timeout(Duration::from_secs(5))?;
        assert!(provider.0.namespace.try_lock().is_ok());
        provider.create_local(INodeNo(1), "B.png".as_ref()).unwrap();
        {
            let _namespace = provider.0.namespace.lock().unwrap();
            let mut tree: Manifest = serde_json::from_str(EMPTY)?;
            tree.media.push(serde_json::from_str(
                r#"{"id":"asset","name":"A.png","parents":[],"size":4,"revision":7}"#,
            )?);
            let busy = provider
                .0
                .catalog
                .lock()
                .unwrap()
                .refresh(dir.path(), tree)?;
            assert!(busy.is_empty());
        }
        release.send(())?;
        upload.join().unwrap()?;
        worker.join().unwrap();
        let catalog = provider.0.catalog.lock().unwrap();
        assert_eq!(catalog.keys["asset-asset"], ino.0);
        assert_eq!(catalog.names.len(), 3);
        assert_eq!(
            fs::read(dir.path().join("asset-asset/data/A.png"))?,
            [0, 255, 1, 2]
        );
        Ok(())
    }

    #[test]
    fn new_attachment_survives_remount_and_publishes_on_close() -> Result<()> {
        let (url, worker) = server(vec![
            ("GET /tree", EMPTY),
            ("GET /tree", EMPTY),
            ("POST /tree/media?", r#"{"allowed":true}"#),
            ("POST /tree/media?", r#"{"id":"asset","revision":7}"#),
            ("POST /tree/notes?recover=1", CREATED),
        ]);
        let dir = tempfile::tempdir()?;
        {
            let (provider, rx) = setup(dir.path(), url.clone());
            provider.0.refresh(false)?;
            let ino = provider
                .create_local(INodeNo(1), "A.png".as_ref())
                .unwrap()
                .ino;
            provider
                .node(ino)
                .unwrap()
                .lock()
                .unwrap()
                .edit(|file| file.write_all_at(&[0, 255, 1, 2], 0))?;
            assert!(rx.try_recv().is_err());
            provider.finish(ino, true).unwrap();
            assert_eq!(rx.try_recv()?, ino.0);
        }
        let (provider, rx) = setup(dir.path(), url);
        provider.0.refresh(false)?;
        let ino = rx.try_recv()?;
        provider.0.transfer(ino, false)?;
        assert_eq!(
            fs::read(dir.path().join("asset-asset/data/A.png"))?,
            [0, 255, 1, 2]
        );
        assert!(!provider.node(INodeNo(ino)).unwrap().lock().unwrap().dirty());
        // Creating a note rebuilds the catalog before any server refresh.
        let key = media::fingerprint(br#"["folder","A.md"]"#.as_slice())?;
        persist(
            &dir.path().join(format!("creating-{key}")),
            media::fingerprint(b"intent".as_slice())?.as_bytes(),
        )?;
        provider.0.create_note(1, "A.md").unwrap();
        assert_eq!(provider.find(INodeNo(1), "A.png".as_ref()).unwrap().0, ino);
        worker.join().unwrap();
        Ok(())
    }
    #[test]
    fn an_old_create_receipt_cannot_duplicate_a_renamed_note() -> Result<()> {
        const MOVED: &str = r#"{"handle":"w","scope":"tree:w:folder","directories":[{"id":"folder","parents":[]}],"media":[],"files":[{"id":"a","name":"B.md","size":0,"updated":"1","parents":[]}]}"#;
        let (url, worker) = server(vec![
            ("GET /tree", MOVED),
            ("POST /tree/notes?recover=1", CREATED),
        ]);
        let dir = tempfile::tempdir()?;
        let (provider, _rx) = setup(dir.path(), url);
        provider.0.refresh(false)?;
        let key = media::fingerprint(br#"["folder","A.md"]"#.as_slice())?;
        let pending = dir.path().join(format!("creating-{key}"));
        persist(
            &pending,
            media::fingerprint(b"intent".as_slice())?.as_bytes(),
        )?;
        assert!(provider.0.create_note(1, "A.md").is_err());
        assert!(!pending.exists());
        let tree: Manifest = serde_json::from_slice(&fs::read(dir.path().join("manifest"))?)?;
        assert_eq!(tree.files.len(), 1);
        assert_eq!(tree.files[0].name, "B.md");
        worker.join().unwrap();
        Ok(())
    }

    #[test]
    fn last_close_applies_the_latest_clean_revision() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let (provider, rx) = setup(dir.path(), "http://localhost".into());
        let mut tree: Manifest = serde_json::from_str(TREE)?;
        let mut catalog = provider.0.catalog.lock().unwrap();
        catalog.refresh(dir.path(), tree.clone())?;
        let ino = INodeNo(catalog.names[&(1, "A.md".into())]);
        let shared = catalog.items[&ino.0].clone();
        let mut locked = shared.lock().unwrap();
        locked.opens = 2;
        tree.files[0].updated = "next".into();
        let mut busy = catalog.refresh(dir.path(), tree.clone())?;
        assert_eq!(busy.len(), 1);
        locked.update(busy.pop().unwrap().1);
        drop(locked);
        tree.files[0].updated = "latest".into();
        catalog.refresh(dir.path(), tree)?;
        drop(catalog);
        provider.finish(ino, true).unwrap();
        assert_ne!(shared.lock().unwrap().stamp, "latest");
        provider.finish(ino, true).unwrap();
        assert_eq!(shared.lock().unwrap().stamp, "latest");
        assert_eq!(rx.try_recv()?, ino.0);
        Ok(())
    }

    #[test]
    fn an_expired_creation_receipt_can_be_replaced_once() -> Result<()> {
        let (url, worker) = server(vec![
            ("GET /tree", EMPTY),
            (
                "POST /tree/notes?recover=1",
                "HTTP/1.1 409 Conflict\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            ),
            ("POST /tree/notes?recover=1", CREATED),
        ]);
        let dir = tempfile::tempdir()?;
        let (provider, _) = setup(dir.path(), url);
        provider.0.refresh(false)?;
        let key = media::fingerprint(br#"["folder","A.md"]"#.as_slice())?;
        let pending = dir.path().join(format!("creating-{key}"));
        persist(
            &pending,
            media::fingerprint(b"intent".as_slice())?.as_bytes(),
        )?;
        let ino = provider.0.create_note(1, "A.md").unwrap();
        assert_eq!(provider.find(INodeNo(1), "A.md".as_ref()).unwrap().0, ino);
        assert!(!pending.exists());
        worker.join().unwrap();
        Ok(())
    }

    #[test]
    fn atomic_rename_can_save_a_new_note_before_last_close() -> Result<()> {
        let (url, worker) = server(vec![
            ("GET /tree", EMPTY),
            ("POST /tree/notes?recover=1", CREATED),
            ("POST /files/a/operations", r#"{"rev":2}"#),
            ("GET /files/a/history/2", SAVED),
        ]);
        let dir = tempfile::tempdir()?;
        let (provider, rx) = setup(dir.path(), url);
        provider.0.refresh(false)?;
        let root = INodeNo(1);
        let key = media::fingerprint(br#"["folder","A.md"]"#.as_slice())?;
        persist(
            &dir.path().join(format!("creating-{key}")),
            media::fingerprint(b"intent".as_slice())?.as_bytes(),
        )?;
        let temp = provider
            .create_local(root, ".A.md.tmp".as_ref())
            .unwrap()
            .ino;
        provider
            .node(temp)
            .unwrap()
            .lock()
            .unwrap()
            .edit(|f| f.write_all_at(b"save", 0))?;
        provider
            .remove_temp(root, ".A.md.tmp".as_ref(), Some("A.md".as_ref()))
            .unwrap();
        let ino = provider.find(root, "A.md".as_ref()).unwrap();
        assert!(rx.try_recv().is_err());
        provider
            .node(temp)
            .unwrap()
            .lock()
            .unwrap()
            .edit(|f| f.write_all_at(b"d", 4))?;
        provider.finish(temp, true).unwrap();
        assert_eq!(rx.try_recv()?, ino.0);
        assert_eq!(ino, temp);
        assert_eq!(provider.stat(temp).unwrap().size, 5);
        provider.0.transfer(ino.0, false)?;
        assert!(!provider.node(ino).unwrap().lock().unwrap().dirty());
        worker.join().unwrap();
        Ok(())
    }
    #[test]
    fn create_recovers_operation_and_journals_first_save() -> Result<()> {
        let (url, worker) = server(vec![
            ("GET /tree", EMPTY),
            ("POST /tree/notes?recover=1", CREATED),
            ("POST /files/a/operations", r#"{"rev":2}"#),
            ("GET /files/a/history/2", SAVED),
        ]);
        let dir = tempfile::tempdir()?;
        let (provider, rx) = setup(dir.path(), url);
        let drive = &provider.0;
        drive.refresh(false)?;
        let key = media::fingerprint(br#"["folder","A.md"]"#.as_slice())?;
        let pending = dir.path().join(format!("creating-{key}"));
        persist(
            &pending,
            media::fingerprint(b"intent".as_slice())?.as_bytes(),
        )?;
        let ino = INodeNo(drive.create_note(1, "A.md").unwrap());
        assert!(!pending.exists());
        assert_eq!(drive.create_note(1, "a.md"), Err(Errno::EEXIST));
        assert_eq!(drive.create_note(1, "../evil.md"), Err(Errno::EPERM));
        assert_eq!(provider.find(INodeNo(1), "A.md".as_ref()).unwrap(), ino);
        let shared = provider.node(ino).unwrap();
        shared
            .lock()
            .unwrap()
            .edit(|file| file.write_all_at(b"saved", 0))?;
        provider.finish(ino, true).unwrap();
        assert_eq!(rx.try_recv()?, ino.0);
        drive.transfer(ino.0, false)?;
        assert!(!shared.lock().unwrap().dirty());
        worker.join().unwrap();
        Ok(())
    }
    #[test]
    fn lazy_reads_atomic_save_and_offline_queue() -> Result<()> {
        let (url, worker) = server(vec![
            ("GET /tree", TREE),
            ("GET /files/a/head", HEAD),
            ("POST /files/a/operations", r#"{"rev":2}"#),
            ("GET /files/a/history/2", SAVED),
            ("GET /tree", TREE),
        ]);
        let dir = tempfile::tempdir()?;
        let (provider, rx) = setup(dir.path(), url);
        let drive = &provider.0;
        assert!(drive.refresh(false)?.unwrap().is_empty());
        assert!(!dir.path().join("note-a").exists());
        let root = INodeNo(1);
        let ino = provider.find(root, "A.md".as_ref()).unwrap();
        let a = provider.node(ino).unwrap();
        a.lock().unwrap().hydrate(&drive.remote)?;
        a.lock().unwrap().hydrate(&drive.remote)?;
        assert!(!dir.path().join("note-b").exists());
        let temp = provider.create_local(root, ".save".as_ref()).unwrap().ino;
        provider
            .node(temp)
            .unwrap()
            .lock()
            .unwrap()
            .edit(|f| f.write_all_at(b"saved", 0))?;
        provider.finish(temp, false).unwrap();
        assert!(rx.try_recv().is_err());
        provider
            .remove_temp(root, ".save".as_ref(), Some("A.md".as_ref()))
            .unwrap();
        assert!(rx.try_recv().is_err());
        provider.finish(temp, true).unwrap();
        assert!(provider.node(ino).is_err());
        let ino = provider.find(root, "A.md".as_ref()).unwrap();
        assert_eq!(ino, temp);
        assert_eq!(rx.try_recv()?, ino.0);
        prune(dir.path(), &drive.catalog.lock().unwrap(), 0)?;
        assert!(a.lock().unwrap().dirty());
        drive.transfer(ino.0, false)?;
        assert!(!a.lock().unwrap().dirty());
        assert_eq!(
            drive.refresh(true)?.unwrap(),
            vec![provider.find(root, "B.md".as_ref()).unwrap().0]
        );
        worker.join().unwrap();
        prune(dir.path(), &drive.catalog.lock().unwrap(), 0)?;
        assert!(!a.lock().unwrap().ready());
        Ok(())
    }
    #[test]
    fn truncate_before_open_waits_for_close_even_on_empty_save() -> Result<()> {
        let (url, worker) = server(vec![("GET /tree", TREE), ("GET /files/a/head", HEAD)]);
        let dir = tempfile::tempdir()?;
        let (provider, rx) = setup(dir.path(), url);
        provider.0.refresh(false)?;
        let ino = provider.find(INodeNo(1), "A.md".as_ref()).unwrap();
        let shared = provider.node(ino).unwrap();
        provider
            .truncate(ino, &mut shared.lock().unwrap(), 0)
            .unwrap();
        worker.join().unwrap();
        assert!(rx.try_recv().is_err());
        provider.0.transfer(ino.0, false)?;
        shared.lock().unwrap().opens = 1;
        provider.finish(ino, true).unwrap();
        assert_eq!(rx.try_recv()?, ino.0);
        let mut item = shared.lock().unwrap();
        assert!(item.truncated.is_none() && item.dirty() && item.size == 0);
        provider.truncate(ino, &mut item, 0).unwrap();
        provider.truncate(ino, &mut item, 2).unwrap();
        assert!(item.truncated.is_none());
        assert_eq!(rx.try_recv()?, ino.0);
        Ok(())
    }
    #[test]
    fn newer_offline_save_survives_acknowledgement_and_loss_of_access() -> Result<()> {
        let (url, worker) = server(vec![
            ("GET /tree", TREE),
            ("GET /files/a/head", HEAD),
            ("POST /files/a/operations", r#"{"rev":2}"#),
            ("GET /files/a/history/2", SAVED),
        ]);
        let dir = tempfile::tempdir()?;
        let (provider, _rx) = setup(dir.path(), url.clone());
        let drive = &provider.0;
        drive.refresh(false)?;
        let ino = provider.find(INodeNo(1), "A.md".as_ref()).unwrap();
        let a = provider.node(ino).unwrap();
        let path;
        {
            let mut item = a.lock().unwrap();
            item.hydrate(&drive.remote)?;
            path = item.path();
            item.mark()?;
            fs::write(&path, "latest")?;
            let db = open_replica(&item.dir.join("journal"), &format!("{url}/files/a"))?;
            db.execute(
                "UPDATE replica SET pending=?",
                [r#"{"op":"old","base":1,"action":"edit","text":"saved"}"#],
            )?;
        }
        assert!(drive.transfer(ino.0, false).is_err());
        worker.join().unwrap();
        assert!(a.lock().unwrap().dirty());
        let mut tree: Manifest = serde_json::from_str(TREE)?;
        tree.files.clear();
        drive.catalog.lock().unwrap().refresh(dir.path(), tree)?;
        assert!(provider.node(ino).is_err());
        assert_eq!(fs::read_to_string(path)?, "latest");
        Ok(())
    }
}
