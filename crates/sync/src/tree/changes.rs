use super::*;
use reqwest::blocking::{RequestBuilder, Response};
use std::collections::HashMap;

pub(super) fn request(
    client: &Client,
    url: &str,
    token: &str,
    cursor: Option<&str>,
) -> RequestBuilder {
    let request = client.get(format!("{url}/tree")).bearer_auth(token);
    match cursor {
        Some(cursor) => request.query(&[("since", cursor)]),
        None => request,
    }
}

fn merge<T>(items: &mut Vec<T>, incoming: Vec<T>, id: impl Fn(&T) -> &str) {
    let mut positions = items
        .iter()
        .enumerate()
        .map(|(i, item)| (id(item).to_owned(), i))
        .collect::<HashMap<_, _>>();
    for item in incoming {
        let index = *positions.entry(id(&item).to_owned()).or_insert(items.len());
        if index == items.len() {
            items.push(item)
        } else {
            items[index] = item
        }
    }
}

fn apply(prior: Option<Manifest>, mut next: Manifest) -> Result<Manifest> {
    let Some(base) = next.base.take() else {
        return Ok(next);
    };
    let mut tree = prior.context("Missing Drive snapshot")?;
    ensure!(
        tree.cursor.as_ref() == Some(&base) && tree.scope == next.scope && next.cursor.is_some(),
        "Mismatched Drive changes"
    );
    // Directory changes and removals always arrive as a complete snapshot.
    merge(&mut tree.files, next.files, |item| &item.id);
    merge(&mut tree.media, next.media, |item| &item.id);
    tree.cursor = next.cursor;
    Ok(tree)
}

pub(super) fn response(prior: Option<Manifest>, response: Response) -> Result<Manifest> {
    if response.status() == 204 {
        return prior.context("Missing Drive snapshot");
    }
    apply(prior, response.json()?)
}

pub(super) fn load(path: &Path) -> Result<Option<Manifest>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            ensure!(meta.is_file(), "Invalid Drive snapshot");
            Ok(serde_json::from_slice(&fs::read(path)?).ok())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub(super) enum Snapshot {
    Cached(Option<Manifest>),
    Changed(Manifest),
}

pub(super) fn fetch(
    path: &Path,
    client: &Client,
    url: &str,
    token: &str,
    loaded: Option<&str>,
) -> Result<Snapshot> {
    // A mounted catalog already holds the current cursor. Read the disk
    // snapshot only on startup, after a failed refresh, or to apply changes.
    let prior = if loaded.is_none() { load(path)? } else { None };
    let cursor = loaded.or_else(|| prior.as_ref()?.cursor.as_deref());
    let result = request(client, url, token, cursor)
        .send()?
        .error_for_status()?;
    if result.status() == 204 {
        ensure!(cursor.is_some(), "Missing Drive snapshot");
        return Ok(Snapshot::Cached(prior));
    }
    let prior = if loaded.is_some() { load(path)? } else { prior };
    let mut next: Manifest = result.json()?;
    if next.base.is_some()
        && prior.as_ref().and_then(|tree| tree.cursor.as_ref()) != next.base.as_ref()
    {
        // A mount may retain its cursor after a disk snapshot is lost.
        next = request(client, url, token, None)
            .send()?
            .error_for_status()?
            .json()?;
        ensure!(next.base.is_none(), "Expected a complete Drive snapshot");
    }
    Ok(Snapshot::Changed(apply(prior, next)?))
}

impl Snapshot {
    pub(super) fn commit(self, path: &Path) -> Result<Option<Manifest>> {
        let tree = match self {
            Self::Cached(prior) => return Ok(prior),
            Self::Changed(tree) => tree,
        };
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().context("Invalid cache")?)?;
        tmp.write_all(&serde_json::to_vec(&tree)?)?;
        tmp.as_file().sync_all()?;
        tmp.persist(path)?;
        Ok(Some(tree))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(cursor: &str, ids: &[&str]) -> Manifest {
        Manifest {
            cursor: Some(cursor.into()),
            base: None,
            scope: "tree:w:".into(),
            handle: "demo".into(),
            directories: vec![],
            media: vec![],
            files: ids
                .iter()
                .map(|id| Entry {
                    id: id.to_string(),
                    updated: cursor.into(),
                    name: "Test.md".into(),
                    parents: vec![],
                    size: 1,
                })
                .collect(),
        }
    }
    #[test]
    fn a_mount_can_recover_a_lost_disk_snapshot() -> Result<()> {
        let (url, worker) = crate::tree::test_server::server(vec![
            (
                "GET /tree?since=v1 ",
                r#"{"handle":"w","scope":"tree:w:","base":"v1","cursor":"v2","directories":[],"media":[],"files":[]}"#,
            ),
            ("GET /tree ", crate::tree::test_server::VERSIONED),
        ]);
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("manifest");
        fs::write(&path, b"{")?;
        let snapshot = fetch(&path, &Client::new(), &url, "test", Some("v1"))?;
        assert_eq!(snapshot.commit(&path)?.unwrap().files.len(), 1);
        worker.join().unwrap();
        Ok(())
    }

    #[test]
    fn delta_requires_matching_snapshot_and_reset_replaces_it() {
        let prior = sample("1", &["a", "b"]);
        let mut delta = sample("2", &["b", "c"]);
        delta.base = Some("1".into());
        assert!(apply(None, delta.clone()).is_err());
        assert!(apply(Some(sample("0", &[])), delta.clone()).is_err());
        let merged = apply(Some(prior), delta).unwrap();
        assert_eq!(merged.files.len(), 3);
        assert_eq!(merged.files[0].updated, "1");
        assert_eq!(merged.files[1].updated, "2");
        assert_eq!(
            apply(Some(merged), sample("3", &[])).unwrap().files.len(),
            0
        );
    }
}
