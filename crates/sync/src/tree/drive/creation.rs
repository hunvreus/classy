use super::*;
use fuser::Errno;

fn failure(error: anyhow::Error) -> Errno {
    if let Some(e) = error.downcast_ref::<reqwest::Error>() {
        return match e.status().map(|s| s.as_u16()) {
            Some(401 | 403) => Errno::EACCES,
            Some(404) => Errno::ENOENT,
            Some(409) => Errno::EEXIST,
            Some(400 | 413 | 422) => Errno::EINVAL,
            _ if e.is_connect() || e.is_timeout() => Errno::ENETUNREACH,
            _ => Errno::EIO,
        };
    }
    let _ = writeln!(std::io::stderr(), "Drive create: {error}");
    Errno::EIO
}

impl Drive {
    pub(super) fn create_note(&self, parent: u64, name: &str) -> std::result::Result<u64, Errno> {
        if !safe(name) || name.len() > 180 || filename(name).is_err() {
            return Err(Errno::EPERM);
        }
        // Serialize manifest changes, without blocking reads and writes on
        // unrelated files behind the network request.
        let mut generation = self.namespace.lock().unwrap();
        if self.stopped.load(Ordering::Acquire) {
            return Err(Errno::EACCES);
        }
        let folder = {
            let catalog = self.catalog.lock().unwrap();
            if catalog
                .names
                .keys()
                .any(|(ino, label)| *ino == parent && label.eq_ignore_ascii_case(name))
            {
                return Err(Errno::EEXIST);
            }
            if parent == 1 {
                None
            } else {
                Some(
                    catalog
                        .keys
                        .iter()
                        .find_map(|(key, &ino)| {
                            (ino == parent)
                                .then(|| key.strip_prefix("folder-"))
                                .flatten()
                                .map(String::from)
                        })
                        .ok_or(Errno::ENOTDIR)?,
                )
            }
        };
        let result = self.reserve(folder.as_deref(), name).map_err(failure);
        *generation += 1;
        result
    }

    fn request_note(
        &self,
        pending: &Path,
        folder: Option<&str>,
        name: &str,
    ) -> Result<publish::Creation> {
        // Reuse the receipt after an ambiguous failure. A definitive 404/409
        // can also mean the original note was deleted or renamed since then.
        let mut receipt = read_file(pending)?;
        let remote = &self.remote;
        loop {
            let recovering = receipt.is_some();
            let op = if let Some(op) = receipt.take() {
                op
            } else {
                let op = Uuid::new_v4().to_string();
                persist(pending, op.as_bytes())?;
                op
            };
            let request = publish::Create {
                op,
                parent: folder.map(String::from),
                path: name.into(),
                text: String::new(),
            };
            let error = match publish::create(&remote.client, &remote.url, &remote.token, &request)
            {
                Ok(created) => return Ok(created),
                Err(error) => error,
            };
            let status = error
                .downcast_ref::<reqwest::Error>()
                .and_then(|e| e.status())
                .map(|s| s.as_u16());
            if matches!(status, Some(400 | 401 | 403 | 404 | 409 | 413 | 422)) {
                fs::remove_file(pending)?;
            }
            if !recovering || !matches!(status, Some(404 | 409)) {
                return Err(error);
            }
        }
    }

    fn reserve(&self, folder: Option<&str>, name: &str) -> Result<u64> {
        let path = self.cache.join("manifest");
        let mut tree: Manifest = serde_json::from_slice(&fs::read(&path)?)?;
        let parent = tree
            .directories
            .iter()
            .find(|d| match folder {
                None => d.parents.is_empty(),
                Some(id) => d.id.as_deref() == Some(id),
            })
            .context("Missing Drive parent")?;
        let key = media::fingerprint(serde_json::to_vec(&(&parent.id, name))?.as_slice())?;
        let pending = self.cache.join(format!("creating-{key}"));
        let remote = &self.remote;
        let created = self.request_note(&pending, parent.id.as_deref(), name)?;
        // A prior create may already be visible under another name. Never
        // seed that ID again, even when talking to an older server.
        if tree.files.iter().any(|entry| entry.id == created.id) {
            fs::remove_file(pending)?;
            bail!("The original note is already in this Drive");
        }
        if created.size != 0
            || created.hash != media::fingerprint(&[][..])?
            || created.updated.is_none()
        {
            fs::remove_file(pending)?;
            bail!("New note already changed");
        }
        let id = created.id;
        let stamp = created.updated.context("Missing creation stamp")?;
        let key = format!("note-{id}");
        let cache = self.cache.join(&key);
        let file = seed(&cache, name, &stamp, &format!("{}/files/{id}", remote.url))?;
        tree.files.push(Entry {
            id,
            parents: parent.parents.clone(),
            name: name.into(),
            size: 0,
            updated: stamp,
        });
        persist(&path, &serde_json::to_vec(&tree)?)?;
        let mut catalog = self.catalog.lock().unwrap();
        // Only the newly created note changed. A concurrent remote refresh
        // owns any deferred updates for other files in this same manifest.
        catalog.refresh(&self.cache, tree)?;
        let ino = *catalog.keys.get(&key).context("New note missing")?;
        let mut item = catalog.items[&ino].lock().unwrap();
        fs::remove_file(pending)?;
        item.handle = Some(file);
        item.opens = 1;
        Ok(ino)
    }
}

// FUSE gives each file its own replica root, regardless of its workspace folder.
fn seed(cache: &Path, name: &str, stamp: &str, url: &str) -> Result<fs::File> {
    let empty = Head {
        rev: 1,
        updated: Some(stamp.to_string()),
        text: String::new(),
        path: name.into(),
        parents: vec![],
        deleted: false,
    };
    let head = serde_json::to_string(&empty)?;
    if cache.try_exists()? {
        // A crash between directory installation and manifest publication can
        // leave a complete seed. Never adopt a dirty or unrelated replica.
        let state = cache.join("journal");
        let file = cache.join("data").join(name);
        ensure!(
            !cache.join("dirty").try_exists()?
                && read_file(&file)?.as_deref() == Some("")
                && read_file(&cache.join("stamp"))?.as_deref() == Some(stamp),
            "Drive cache changed"
        );
        let db = Connection::open_with_flags(
            state.join("replica.sqlite"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        let known:bool=db.query_row(
            "SELECT EXISTS(SELECT 1 FROM replica WHERE url=? AND head=? AND pending IS NULL AND installing IS NULL AND conflict IS NULL)",
            params![url,head],|r|r.get(0),
        )?;
        ensure!(known, "Drive journal changed");
        return Ok(fs::OpenOptions::new().read(true).write(true).open(file)?);
    }
    let parent = cache.parent().context("Missing cache root")?;
    let staged = tempfile::tempdir_in(parent)?;
    let data = staged.path().join("data");
    fs::create_dir(&data)?;
    persist(&data.join(name), &[])?;
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(data.join(name))?;
    let state = staged.path().join("journal");
    fs::create_dir(&state)?;
    let db = open_replica(&state, url)?;
    db.execute("UPDATE replica SET head=?", [head])?;
    drop(db);
    fs::File::open(&state)?.sync_all()?;
    persist(&staged.path().join("stamp"), stamp.as_bytes())?;
    fs::rename(staged.path(), cache)?;
    fs::File::open(parent)?.sync_all()?;
    Ok(file)
}

#[test]
fn seed_recovery_never_overwrites_pending_edits() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let cache = dir.path().join("note-a");
    seed(&cache, "A.md", "1", "server/a")?;
    seed(&cache, "A.md", "1", "server/a")?;
    assert!(seed(&cache, "A.md", "1", "server/b").is_err());
    fs::write(cache.join("data/A.md"), "mine")?;
    assert!(seed(&cache, "A.md", "1", "server/a").is_err());
    assert_eq!(fs::read_to_string(cache.join("data/A.md"))?, "mine");
    Ok(())
}
