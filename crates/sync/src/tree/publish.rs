use super::*;

#[derive(Deserialize, Serialize)]
pub(super) struct Create {
    pub(super) op: String,
    pub(super) parent: Option<String>,
    pub(super) path: String,
    pub(super) text: String,
}

#[derive(Deserialize, Serialize)]
struct Pending {
    parents: Vec<String>,
    request: Create,
}

#[derive(Deserialize)]
struct Created {
    id: String,
}

#[derive(Deserialize)]
pub(super) struct Creation {
    pub(super) id: String,
    pub(super) hash: String,
    pub(super) size: u64,
    pub(super) updated: Option<String>,
}

pub(super) fn create(
    client: &Client,
    url: &str,
    token: &str,
    request: &Create,
) -> Result<Creation> {
    let created: Creation = client
        .post(format!("{url}/tree/notes?recover=1"))
        .timeout(Duration::from_secs(8))
        .bearer_auth(token)
        .json(request)
        .send()?
        .error_for_status()?
        .json()?;
    ensure!(valid_id(&created.id), "Invalid created note");
    Ok(created)
}

fn select(root: &Path, selected: &Path, tree: &Manifest) -> Result<Pending> {
    let relative = selected
        .strip_prefix(root)
        .context("Select a file in the sync folder")?;
    let mut parts = Vec::new();
    for component in relative.components() {
        let std::path::Component::Normal(name) = component else {
            bail!("Unsafe path")
        };
        parts.push(name.to_str().context("Invalid filename")?.to_owned());
    }
    let path = parts.pop().context("Select a Markdown file")?;
    filename(&path)?;
    let parent = tree
        .directories
        .iter()
        .find(|dir| dir.parents == parts)
        .context("Create this folder in Classy before publishing")?;
    let folder = directory(root, &parts)?;
    let text = read_file(&folder.join(&path))?.context("File missing")?;
    ensure!(
        !text.contains('\0') && text.encode_utf16().count() <= 128_000,
        "Invalid or oversized Markdown"
    );
    Ok(Pending {
        parents: parts,
        request: Create {
            op: Uuid::new_v4().to_string(),
            parent: parent.id.clone(),
            path,
            text,
        },
    })
}

pub(super) fn publish(
    root: &Path,
    state: &Path,
    url: &str,
    token: &str,
    client: &Client,
    tree: &Manifest,
    selected: Option<&Path>,
) -> Result<()> {
    let journal = state.join("publishing.json");
    let pending: Pending = if journal.try_exists()? {
        ensure!(!journal.is_symlink(), "Unsafe publication journal");
        let prior: Pending = serde_json::from_slice(&fs::read(&journal)?)?;
        ensure!(
            selected.is_none(),
            "Sync the previous publication before adding another file"
        );
        prior
    } else if let Some(path) = selected {
        let new = select(root, path, tree)?;
        let mut temp = tempfile::NamedTempFile::new_in(state)?;
        serde_json::to_writer(&mut temp, &new)?;
        temp.as_file().sync_all()?;
        temp.persist_noclobber(&journal)?;
        #[cfg(unix)]
        fs::File::open(state)?.sync_all()?;
        new
    } else {
        return Ok(());
    };
    let request = &pending.request;
    filename(&request.path)?;
    let parent = tree.directories.iter().find(|dir| dir.id == request.parent);
    ensure!(
        parent.is_some_and(|dir| dir.parents == pending.parents),
        "Publication folder moved. Review the pending file."
    );
    let response = client
        .post(format!("{url}/tree/notes"))
        .bearer_auth(token)
        .json(request)
        .send()?;
    if matches!(response.status().as_u16(), 400 | 409 | 413 | 422) {
        fs::remove_file(&journal)?;
        bail!(
            "Publication rejected ({}). Check the name, size and existing notes. Local file retained.",
            response.status()
        );
    }
    let created: Created = response.error_for_status()?.json()?;
    ensure!(valid_id(&created.id), "Invalid created note");
    let endpoint = format!("{url}/files/{}", created.id);
    let child = state.join(format!("note-{}", created.id));
    let _lock = lock_state(&child)?;
    let db = open_replica(&child, &endpoint)?;
    let saved: Option<String> = db.query_row("SELECT head FROM replica", [], |row| row.get(0))?;
    if saved.is_none() {
        let mut head: Head = client
            .get(format!("{endpoint}/head"))
            .bearer_auth(token)
            .send()?
            .error_for_status()?
            .json()?;
        // Only adopt the bytes that were acknowledged. A subsequent local save
        // is compared to this base on the next pass, never overwritten here.
        if head.deleted || head.text != request.text {
            fs::remove_file(&journal)?;
            bail!("Server copy changed during publication. Review both copies before continuing.");
        }
        head.path = request.path.clone();
        head.parents = pending.parents;
        head.updated = None;
        db.execute("UPDATE replica SET head=?", [serde_json::to_string(&head)?])?;
    }
    fs::remove_file(journal)?;
    Ok(())
}

// Include retired replicas. Losing access to a server file must never cause
// its remaining local copy to be published as a new note.
pub(super) fn discover(root: &Path, state: &Path, tree: &Manifest) -> Result<Vec<PathBuf>> {
    use std::collections::HashSet;
    let mut known = HashSet::new();
    for entry in fs::read_dir(state)? {
        let entry = entry?;
        if !entry.file_name().as_encoded_bytes().starts_with(b"note-") {
            continue;
        }
        ensure!(entry.file_type()?.is_dir(), "Unsafe replica directory");
        let db_path = entry.path().join("replica.sqlite");
        ensure!(!db_path.is_symlink(), "Unsafe replica");
        let db = Connection::open_with_flags(db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        // A first download can stop before either path is recorded. During
        // installation both the previous and incoming paths are reserved.
        let mut paths = db.prepare(
            "SELECT json_extract(value,'$.parents'), json_extract(value,'$.path')
             FROM (SELECT head AS value FROM replica UNION ALL SELECT installing FROM replica)
             WHERE value IS NOT NULL",
        )?;
        let mut rows = paths.query([])?;
        while let Some(row) = rows.next()? {
            let parents: Vec<String> = serde_json::from_str(&row.get::<_, String>(0)?)?;
            let name: String = row.get(1)?;
            let mut path = root.to_owned();
            for name in parents {
                ensure!(
                    !name.is_empty() && !name.starts_with('.') && !name.contains(['/', '\\', ':']),
                    "Invalid folder"
                );
                path.push(name);
                ensure!(!path.is_symlink(), "Unsafe directory");
            }
            path.push(filename(&name)?);
            match classy_fs::inspect(&path) {
                Ok(info) => {
                    known.insert(info.id);
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
        }
    }
    let mut candidates = Vec::new();
    for dir in &tree.directories {
        for entry in fs::read_dir(directory(root, &dir.parents)?)? {
            let entry = entry?;
            if !entry.file_type()?.is_file() {
                continue;
            }
            let name = entry.file_name();
            if filename(&name.to_string_lossy()).is_err() {
                continue;
            }
            let meta = entry.metadata()?;
            if !classy_fs::visible(&entry.path(), &meta) {
                continue;
            }
            let info = classy_fs::inspect(&entry.path())?;
            if !known.contains(&info.id) && info.links == 1 {
                candidates.push(entry.path());
            }
        }
    }
    Ok(candidates)
}

#[cfg(test)]
#[test]
fn discovery_after_interrupted_download() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let state = root.join(".classy");
    let child = state.join("note-retired");
    fs::create_dir_all(&child)?;
    let db = open_replica(&child, "https://example.org/files/retired")?;
    let tree = Manifest {
        cursor: None,
        base: None,
        handle: "demo".into(),
        scope: "demo".into(),
        directories: vec![Directory {
            id: None,
            parents: vec![],
        }],
        files: vec![],
        media: vec![],
    };
    let new = root.join("Draft.md");
    fs::write(&new, "new")?;
    assert_eq!(discover(root, &state, &tree)?, vec![new.clone()]);
    let installing = Head {
        updated: None,
        parents: vec![],
        path: "Private.md".into(),
        text: "draft".into(),
        rev: 1,
        deleted: false,
    };
    db.execute(
        "UPDATE replica SET installing=?",
        [serde_json::to_string(&installing)?],
    )?;
    fs::write(root.join("Private.md"), "draft")?;
    assert_eq!(discover(root, &state, &tree)?, vec![new]);
    Ok(())
}
