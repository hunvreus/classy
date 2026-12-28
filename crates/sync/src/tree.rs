mod attachments;
mod changes;
mod clean;
#[cfg(target_os = "linux")]
pub mod drive;
pub(crate) mod media;
pub mod native;
mod publish;
use super::*;
use std::path::PathBuf;

#[derive(Debug)]
pub struct Missing {
    pub path: PathBuf,
    pub rev: i64,
}

impl std::fmt::Display for Missing {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "Local file missing, refusing implicit deletion: {}",
            self.path.display()
        )
    }
}

impl std::error::Error for Missing {}

#[derive(Clone, Serialize, Deserialize)]
struct Manifest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    base: Option<String>,
    handle: String,
    directories: Vec<Directory>,
    scope: String,
    files: Vec<Entry>,
    media: Vec<Asset>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Directory {
    id: Option<String>,
    parents: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Asset {
    id: String,
    parents: Vec<String>,
    name: String,
    size: u64,
    revision: u64,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

#[derive(Clone, Serialize, Deserialize)]
struct Entry {
    name: String,
    size: u64,
    updated: String,
    id: String,
    parents: Vec<String>,
}

pub fn directory(root: &Path, parents: &[String]) -> Result<PathBuf> {
    let mut path = root.to_owned();
    for name in parents {
        ensure!(classy_fs::valid_component(name), "Unsafe sync directory");
        path.push(name);
        ensure!(!path.is_symlink(), "Symlinked directory");
        if !path.exists() {
            fs::create_dir(&path)?;
        }
        let meta = path.symlink_metadata()?;
        ensure!(
            meta.is_dir() && classy_fs::plain(&meta),
            "Expected a directory"
        );
    }
    Ok(path)
}

pub(super) fn run(
    root: &Path,
    state: &Path,
    url: &str,
    token: &str,
    client: &Client,
    recovery: &Recovery,
) -> Result<()> {
    let lock = lock_state(state)?;
    let key = media::fingerprint(format!("{url}\n{token}").as_bytes())?;
    let snapshot = state.join(format!("tree-{key}.json"));
    let tree = changes::fetch(&snapshot, client, url, token, None)?
        .commit(&snapshot)?
        .context("Missing Drive snapshot")?;
    let binding = state.join("binding");
    let expected = format!("{url}\n{}", tree.scope);
    if !binding.exists() {
        let mut temp = tempfile::NamedTempFile::new_in(state)?;
        temp.write_all(expected.as_bytes())?;
        temp.as_file().sync_all()?;
        temp.persist_noclobber(&binding)?;
    }
    ensure!(
        read_file(&binding)?.as_ref() == Some(&expected),
        "Already bound to another folder"
    );
    let mut retry = false;
    let mut errors = Vec::new();
    for folder in &tree.directories {
        if let Err(error) = directory(root, &folder.parents) {
            retry |= !needs_attention(&error);
            errors.push(format!("{}: {error}", folder.parents.join("/")));
        }
    }
    if let Err(error) = publish::publish(
        root,
        state,
        url,
        token,
        client,
        &tree,
        recovery.publish.as_deref(),
    ) {
        retry |= !needs_attention(&error);
        errors.push(error.to_string());
    }
    let mut clean = clean::Index::load(state, &key, recovery);
    let mut review = None;
    let mut missing = Vec::new();
    for file in &tree.files {
        ensure!(valid_id(&file.id), "Invalid file ID");
        let child = state.join(format!("note-{}", file.id));
        let check = clean::Check::new(
            root,
            &file.parents,
            &file.name,
            child.join("replica.sqlite"),
            file,
        );
        if clean.hit(&check) {
            continue;
        }
        let endpoint = format!("{url}/files/{}", file.id);
        if let Err(error) = sync(
            recovery,
            root,
            &child,
            Some((&file.parents, &file.updated)),
            &endpoint,
            token,
            client,
        ) {
            retry |= !needs_attention(&error);
            if let Some(absent) = error.downcast_ref::<Missing>() {
                review.get_or_insert_with(|| Review {
                    kind: "missing",
                    message: error.to_string(),
                    receipt: format!("{}:{}", file.id, absent.rev),
                    local: absent.path.clone(),
                    remote: None,
                });
                missing.push(serde_json::json!({
                    "handle": tree.handle, "id": file.id, "rev": absent.rev,
                    "path": absent.path.strip_prefix(root)?,
                }));
            } else {
                errors.push(format!("{}: {error}", file.id));
                if review.is_none() {
                    review = error.downcast::<Review>().ok();
                }
            }
        } else {
            clean.record(check);
        }
    }
    let publish_attachments = env::var("CLASSY_PUBLISH_ATTACHMENTS").as_deref() == Ok("1")
        || env::var("CLASSY_PUBLISH_NEW").as_deref() == Ok("1");
    if publish_attachments {
        attachments::recover(state, url, token, client, &tree)?;
    }
    // Move existing files before any download can reuse an old path.
    let mut transfers = Vec::new();
    for asset in &tree.media {
        ensure!(valid_id(&asset.id), "Unsafe attachment id");
        let check = clean::Check::new(
            root,
            &asset.parents,
            &asset.name,
            state.join(format!("asset-{}.json", asset.id)),
            asset,
        );
        if clean.hit(&check) {
            continue;
        }
        transfers.push((asset, check, media::prepare(root, state, asset)));
    }
    for (asset, check, transfer) in transfers {
        if let Err(error) = transfer.and_then(|t| t.sync(recovery, url, token, client)) {
            retry |= !needs_attention(&error);
            errors.push(format!("{}: {error}", asset.id));
            if review.is_none() {
                review = error.downcast::<Review>().ok();
            }
        } else {
            clean.record(check);
        }
    }
    clean.save();
    if errors.is_empty()
        && missing.is_empty()
        && env::var("CLASSY_PUBLISH_NEW").as_deref() == Ok("1")
    {
        for path in publish::discover(root, state, &tree)? {
            publish::publish(root, state, url, token, client, &tree, Some(&path))?;
        }
    }
    if publish_attachments {
        let (issues, retry_upload) = attachments::scan(root, state, url, token, client, &tree)?;
        retry |= retry_upload;
        if env::var("CLASSY_ISSUES_FILE").as_deref() != Ok("1") {
            errors.extend(issues);
        }
    }
    drop(lock);
    if let Some(first) = missing.first() {
        errors.insert(
            0,
            format!(
                "Missing {first}\n{} missing local file(s). Server copies retained.",
                missing.len()
            ),
        );
    }
    if env::var_os("CLASSY_SUPERVISED").is_some()
        && let Some(review) = review
    {
        let error = anyhow::Error::new(review);
        return Err(if retry {
            error.context(RetryPending)
        } else {
            error
        });
    }
    if !errors.is_empty() {
        let message = errors.join("\n");
        if !retry {
            bail!(Attention(message));
        }
        bail!(message);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn safe_parents() -> Result<()> {
        let root = tempfile::tempdir()?;
        assert!(directory(root.path(), &["Nested".into(), "Deep".into()])?.is_dir());
        for name in ["../escape", ".", ".classy", "/other", "a:b", "a\\b"] {
            assert!(directory(root.path(), &[name.into()]).is_err())
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.path(), root.path().join("link"))?;
            assert!(directory(root.path(), &["link".into()]).is_err())
        }
        Ok(())
    }
}

#[cfg(test)]
mod test_server;
