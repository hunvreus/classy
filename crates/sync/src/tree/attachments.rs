use super::*;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default, Serialize, Deserialize)]
struct Index {
    local: BTreeSet<PathBuf>,
    tracked: BTreeSet<PathBuf>,
    pending: BTreeMap<PathBuf, String>,
}

#[derive(Serialize)]
struct Issue {
    path: PathBuf,
    reason: String,
}

fn read_index(path: &Path) -> Result<Option<String>> {
    match path.symlink_metadata() {
        Ok(meta) => {
            ensure!(
                meta.is_file() && classy_fs::plain(&meta),
                "Invalid attachment index"
            );
            Ok(Some(fs::read_to_string(path)?))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn store(state: &Path, name: &str, value: &impl Serialize) -> Result<()> {
    let path = state.join(name);
    let data = serde_json::to_string(value)?;
    if read_index(&path)?.as_ref() == Some(&data) {
        return Ok(());
    }
    let mut temp = tempfile::NamedTempFile::new_in(state)?;
    temp.write_all(data.as_bytes())?;
    temp.as_file().sync_all()?;
    temp.persist(path)?;
    #[cfg(unix)]
    fs::File::open(state)?.sync_all()?;
    Ok(())
}

fn candidate(name: &str) -> bool {
    !name.starts_with(['.', '~'])
        && !name.ends_with('~')
        && !matches!(
            name.to_ascii_lowercase().rsplit('.').next(),
            Some("md" | "tmp" | "swp" | "part" | "crdownload" | "download" | "ini")
        )
}

// A lost create response can put the new remote entry in the next manifest
// before the scanner gets to retry. Only adopt our own unchanged publication.
pub(super) fn recover(
    state: &Path,
    url: &str,
    token: &str,
    client: &Client,
    tree: &Manifest,
) -> Result<()> {
    let Some(raw) = read_index(&state.join("attachments.json"))? else {
        return Ok(());
    };
    let index: Index = serde_json::from_str(&raw)?;
    if index.pending.is_empty() {
        return Ok(());
    }
    for asset in &tree.media {
        ensure!(valid_id(&asset.id), "Unsafe attachment id");
        let path = asset.parents.iter().collect::<PathBuf>().join(&asset.name);
        let Some(op) = index.pending.get(&path) else {
            continue;
        };
        let receipt = state.join(format!("asset-{}.json", asset.id));
        if receipt.try_exists()? {
            continue;
        }
        let Some(dir) = tree
            .directories
            .iter()
            .find(|dir| dir.parents == asset.parents)
        else {
            continue;
        };
        let request = media::NewFile {
            name: &asset.name,
            parent: dir.id.as_deref(),
            op,
        };
        match request.check(url, token, client, asset.size) {
            Ok(Some(created)) if created.id == asset.id && created.revision == asset.revision => {
                let endpoint = format!("{url}/tree/media/{}", asset.id);
                let (_, hash) = media::download(state, &endpoint, token, client, asset)?;
                media::remember(state, &receipt, asset, asset.revision, hash)?;
            }
            Err(error) if !error.is::<media::Rejected>() => return Err(error),
            _ => {} // A different creator or revision goes through conflict review.
        }
    }
    Ok(())
}

pub(super) fn scan(
    root: &Path,
    state: &Path,
    url: &str,
    token: &str,
    client: &Client,
    tree: &Manifest,
) -> Result<(Vec<String>, bool)> {
    let mut retry = false;
    let file = "attachments.json";
    let saved = read_index(&state.join(file))?;
    let mut index: Index = saved
        .as_deref()
        .map(serde_json::from_str)
        .transpose()?
        .unwrap_or_default();
    let mut issues = Vec::new();
    let remote: BTreeSet<PathBuf> = tree
        .media
        .iter()
        .map(|a| a.parents.iter().collect::<PathBuf>().join(&a.name))
        .collect();
    index.tracked.extend(remote.iter().cloned());
    let mut found = BTreeSet::new();
    let mut uploads = Vec::new();
    for dir in &tree.directories {
        if dir.parents.iter().any(|s| s.starts_with('.')) {
            continue;
        }
        let Ok(folder) = directory(root, &dir.parents) else {
            continue;
        };
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let Some(name) = entry.file_name().to_str().map(String::from) else {
                continue;
            };
            let path = entry.path().strip_prefix(root)?.to_owned();
            if !candidate(&name)
                || remote.contains(&path)
                || !entry.file_type()?.is_file()
                || !classy_fs::visible(&path, &entry.metadata()?)
            {
                continue;
            }
            found.insert(path.clone());
            if index.tracked.contains(&path) {
                issues.push(Issue {
                    path,
                    reason: "Moved or removed in Classy. Local copy retained.".into(),
                });
            } else if saved.is_none() || index.local.contains(&path) {
                index.local.insert(path.clone());
                issues.push(Issue {
                    path,
                    reason:
                        "Already here when sync started. Move out and back after a sync to upload."
                            .into(),
                });
            } else {
                let op = index
                    .pending
                    .entry(path.clone())
                    .or_insert_with(|| Uuid::new_v4().to_string());
                uploads.push((path, name, dir, op.clone()));
            }
        }
    }
    // Persist identities before any request. A crash after publication must
    // never turn a remote deletion into a fresh local upload.
    index.local.retain(|p| !matches!(root.join(p).symlink_metadata(),Err(e) if e.kind() == std::io::ErrorKind::NotFound));
    index
        .tracked
        .retain(|p| remote.contains(p) || found.contains(p) || root.join(p).exists());
    index.pending.retain(|p, _| found.contains(p));
    store(state, file, &index)?;
    for (path, name, dir, op) in uploads {
        let upload = media::NewFile {
            name: &name,
            parent: dir.id.as_deref(),
            op: &op,
        };
        let result = upload
            .send(state, &root.join(&path), url, token, client)
            .and_then(|(mut asset, hash, changed)| {
                retry |= changed;
                asset.parents = dir.parents.clone();
                media::remember(
                    state,
                    &state.join(format!("asset-{}.json", asset.id)),
                    &asset,
                    asset.revision,
                    hash,
                )
            });
        match result {
            Ok(()) => {
                index.pending.remove(&path);
                index.tracked.insert(path);
            }
            Err(e) => {
                retry |= !needs_attention(&e);
                issues.push(Issue {
                    path,
                    reason: media::issue_reason(&e).into(),
                })
            }
        }
    }
    store(state, file, &index)?;
    store(state, "issues.json", &issues)?;
    Ok((
        issues
            .into_iter()
            .map(|i| format!("{}: {}", i.path.display(), i.reason))
            .collect(),
        retry,
    ))
}
