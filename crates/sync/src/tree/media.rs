use super::*;
use ring::digest::{Context as Hash, SHA256};
use std::io::{Read, Seek};
use tempfile::NamedTempFile;

#[derive(Deserialize, Serialize)]
struct Base {
    parents: Vec<String>,
    name: String,
    revision: u64,
    hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending: Option<Pending>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Pending {
    hash: String,
}

#[derive(Deserialize)]
struct Published {
    revision: u64,
}

pub(super) fn fingerprint(mut reader: impl Read) -> Result<String> {
    let mut digest = Hash::new(&SHA256);
    let mut buffer = [0u8; 65536];
    loop {
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok(digest
        .finish()
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

pub(crate) fn open_regular(path: &Path) -> Result<fs::File> {
    let (file, info) = classy_fs::open_regular(path)?;
    ensure!(info.links == 1, Rejected("Hard links stay local."));
    Ok(file)
}

fn local_hash(path: &Path) -> Result<Option<String>> {
    match fs::symlink_metadata(path) {
        Ok(info) => {
            ensure!(info.is_file(), "Unsafe attachment path");
            Ok(Some(fingerprint(open_regular(path)?)?))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub(super) fn remember(
    state: &Path,
    receipt: &Path,
    asset: &Asset,
    revision: u64,
    hash: String,
) -> Result<()> {
    checkpoint(state, receipt, asset, revision, hash, None)
}

fn checkpoint(
    state: &Path,
    receipt: &Path,
    asset: &Asset,
    revision: u64,
    hash: String,
    pending: Option<Pending>,
) -> Result<()> {
    let mut temp = NamedTempFile::new_in(state)?;
    serde_json::to_writer(
        &mut temp,
        &Base {
            parents: asset.parents.clone(),
            name: asset.name.clone(),
            revision,
            hash,
            pending,
        },
    )?;
    temp.as_file().sync_all()?;
    temp.persist(receipt)?;
    #[cfg(unix)]
    fs::File::open(state)?.sync_all()?;
    Ok(())
}

pub(super) struct Attachment<'a> {
    pub url: String,
    pub token: &'a str,
    pub client: &'a Client,
}

impl Attachment<'_> {
    // A revision may advance because our previous PUT succeeded, or because
    // the file moved without a content change. Never infer either from a name.
    pub fn verify(&self, base: u64, previous: &str, sent: &str) -> Result<Option<(u64, String)>> {
        let current = self
            .client
            .get(&self.url)
            .bearer_auth(self.token)
            .timeout(Duration::from_secs(600))
            .send()?
            .error_for_status()?;
        let Some(revision) = current
            .headers()
            .get("etag")
            .and_then(|tag| tag.to_str().ok())
            .and_then(|tag| tag.strip_prefix('"')?.strip_suffix('"'))
            .and_then(|value| value.parse::<u64>().ok())
        else {
            return Ok(None);
        };
        if revision == base {
            return Ok(Some((base, previous.into())));
        }
        if revision < base {
            return Ok(None);
        }
        let hash = fingerprint(current)?;
        Ok((hash == previous || hash == sent).then_some((revision, hash)))
    }

    pub fn upload(
        &self,
        state: &Path,
        path: &Path,
        hash: &str,
        revision: u64,
        previous: &str,
    ) -> Result<(u64, u64)> {
        // Reopen the same frozen bytes for a conditional retry, even if the
        // user edits the original while the first request is in flight.
        let mut copy = NamedTempFile::new_in(state)?;
        let length = std::io::copy(&mut open_regular(path)?, &mut copy)?;
        copy.rewind()?;
        ensure!(
            fingerprint(copy.as_file())? == hash,
            "Attachment changed during transfer"
        );
        let put = |base: u64| -> Result<_> {
            Ok(self
                .client
                .put(&self.url)
                .bearer_auth(self.token)
                .header("If-Match", format!("\"{base}\""))
                .timeout(Duration::from_secs(600))
                .body(reqwest::blocking::Body::sized(copy.reopen()?, length))
                .send()?)
        };
        let mut base = revision;
        let mut response = put(base)?;
        if response.status() == reqwest::StatusCode::CONFLICT
            && let Some((current, accepted)) = self.verify(base, previous, hash)?
            && current > base
        {
            if accepted == hash {
                return Ok((current, length));
            }
            base = current;
            response = put(current)?;
        }
        let result: Published = response.error_for_status()?.json()?;
        ensure!(result.revision > base, "Invalid publication receipt");
        Ok((result.revision, length))
    }
}

pub(super) fn download(
    folder: &Path,
    url: &str,
    token: &str,
    client: &Client,
    asset: &Asset,
) -> Result<(NamedTempFile, String)> {
    let tag = format!("\"{}\"", asset.revision);
    let response = client
        .get(url)
        .bearer_auth(token)
        .header("If-Match", &tag)
        .timeout(Duration::from_secs(600))
        .send()?
        .error_for_status()?;
    ensure!(
        response
            .headers()
            .get("etag")
            .is_some_and(|value| value == tag.as_str()),
        "Unexpected attachment revision"
    );
    let mut temp = NamedTempFile::new_in(folder)?;
    let received = std::io::copy(&mut response.take(asset.size.saturating_add(1)), &mut temp)?;
    ensure!(received == asset.size, "Incomplete attachment");
    temp.as_file().sync_all()?;
    temp.rewind()?;
    let hash = fingerprint(&temp)?;
    Ok((temp, hash))
}

fn install(
    temp: NamedTempFile,
    path: &Path,
    backup: &replace::Backup,
    expected: Option<&str>,
    keep: bool,
) -> Result<()> {
    if let Some(hash) = expected {
        backup.install(path, path, Some(temp), keep, |saved| {
            Ok(local_hash(saved)?.as_deref() == Some(hash))
        })?;
    } else {
        replace::place(temp, path)?;
    }
    #[cfg(unix)]
    fs::File::open(path.parent().context("Missing folder")?)?.sync_all()?;
    Ok(())
}

fn attachment_path(root: &Path, parents: &[String], name: &str) -> Result<PathBuf> {
    ensure!(
        classy_fs::valid_component(name) && !name.to_ascii_lowercase().ends_with(".md"),
        "Unsafe attachment path"
    );
    Ok(directory(root, parents)?.join(name))
}

pub(super) struct Transfer<'a> {
    asset: &'a Asset,
    state: &'a Path,
    path: PathBuf,
    receipt: PathBuf,
    backup: replace::Backup,
    base: Option<Base>,
}

pub(super) fn prepare<'a>(root: &Path, state: &'a Path, asset: &'a Asset) -> Result<Transfer<'a>> {
    ensure!(valid_id(&asset.id), "Unsafe attachment id");
    let path = attachment_path(root, &asset.parents, &asset.name)?;
    let receipt = state.join(format!("asset-{}.json", asset.id));
    let backup = replace::Backup::new(state, &format!("asset-{}", asset.id));
    let mut base = read_file(&receipt)?
        .as_deref()
        .map(serde_json::from_str::<Base>)
        .transpose()?;
    let previous = match &base {
        Some(b) if b.parents != asset.parents || b.name != asset.name => {
            attachment_path(root, &b.parents, &b.name)?
        }
        _ => path.clone(),
    };
    backup.recover(&previous, &path, |moving| {
        Ok(local_hash(moving)?.as_ref() == base.as_ref().map(|b| &b.hash))
    })?;
    if previous != path
        && let Some(old) = &base
    {
        if previous.try_exists()? {
            backup.relocate(&previous, &path)?;
            checkpoint(
                state,
                &receipt,
                asset,
                old.revision,
                old.hash.clone(),
                old.pending.clone(),
            )?;
        } else {
            // A pre-existing file at the new path is not proven to be ours.
            base = None;
        }
    }
    Ok(Transfer {
        asset,
        state,
        path,
        receipt,
        backup,
        base,
    })
}

impl Transfer<'_> {
    pub(super) fn sync(
        self,
        recovery: &Recovery,
        url: &str,
        token: &str,
        client: &Client,
    ) -> Result<()> {
        let Self {
            asset,
            state,
            path,
            receipt,
            backup,
            base,
        } = self;
        let name = &asset.name;
        let folder = path.parent().context("Missing folder")?;
        let remote = Attachment {
            url: format!("{url}/tree/media/{}", asset.id),
            token,
            client,
        };
        let local = local_hash(&path)?;
        let send = |revision, previous: &str, bytes: &str| -> Result<()> {
            let pending = Pending { hash: bytes.into() };
            checkpoint(
                state,
                &receipt,
                asset,
                revision,
                previous.into(),
                Some(pending),
            )?;
            let (accepted, _) = remote.upload(state, &path, bytes, revision, previous)?;
            remember(state, &receipt, asset, accepted, bytes.into())
        };
        if let (Some(bytes), Some(base)) = (&local, &base)
            && base.revision >= asset.revision
        {
            if bytes == &base.hash && base.pending.is_none() {
                return Ok(());
            }
            // FUSE can retry a dirty file before the next listing refresh.
            if let Some(sent) = &base.pending
                && &sent.hash != bytes
            {
                let (revision, accepted) = remote
                    .verify(base.revision, &base.hash, &sent.hash)?
                    .context("Attachment changed. Refresh the listing before retrying.")?;
                return send(revision, &accepted, bytes);
            }
            return send(base.revision, &base.hash, bytes);
        }
        let (temp, hash) = download(folder, &remote.url, token, client, asset)?;
        if local.as_ref() != Some(&hash) {
            let pending = base.as_ref().and_then(|b| b.pending.as_ref());
            if let Some(bytes) = &local
                && (pending.is_some_and(|sent| sent.hash == hash)
                    || base.as_ref().is_some_and(|old| old.hash == hash))
            {
                return send(asset.revision, &hash, bytes);
            }
            let divergent = local.as_ref().is_some_and(|bytes| {
                pending.is_some() || base.as_ref().is_none_or(|base| &base.hash != bytes)
            });
            if let Some(bytes) = local.as_ref().filter(|_| divergent) {
                let key = format!("{}:{}:{bytes}", asset.id, asset.revision);
                let review = state.join(format!("remote-{}-{}-{name}", asset.id, asset.revision));
                let resolution = recovery.resolve.as_deref().unwrap_or_default();
                let reviewed = local_hash(&review)?.as_ref() == Some(&hash);
                if reviewed && resolution == format!("publish:{key}") {
                    return send(asset.revision, &hash, bytes);
                }
                if !reviewed || resolution != format!("download:{key}") {
                    if !reviewed {
                        temp.persist_noclobber(&review)?;
                    }
                    let copies = serde_json::json!({"local": path, "remote": review});
                    return Err(Review {
                        kind: "attachment",
                        message: format!("Attachment conflict {key} {copies}"),
                        receipt: key,
                        local: path,
                        remote: Some(review),
                    }
                    .into());
                }
            }
            install(temp, &path, &backup, local.as_deref(), divergent)?;
        }
        remember(state, &receipt, asset, asset.revision, hash)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_move_carries_a_local_edit_to_the_new_path_before_upload() -> Result<()> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        let mut asset = Asset {
            id: "asset".into(),
            name: "Cover.png".into(),
            parents: vec![],
            revision: 7,
            size: 4,
        };
        let receipt = state.path().join("asset-asset.json");
        remember(
            state.path(),
            &receipt,
            &asset,
            7,
            fingerprint(&b"base"[..])?,
        )?;
        let original = root.path().join("Cover.png");
        fs::write(&original, b"mine")?;
        asset.name = "Hero.png".into();
        asset.parents = vec!["Archive".into()];
        asset.revision = 8;
        let (url, worker) = crate::tree::test_server::server(vec![
            (
                "GET /tree/media/asset",
                "HTTP/1.1 200 OK\r\nETag: \"8\"\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbase",
            ),
            ("PUT /tree/media/asset", r#"{"revision":9}"#),
        ]);
        prepare(root.path(), state.path(), &asset)?.sync(
            &Recovery::default(),
            &url,
            "test",
            &Client::new(),
        )?;
        assert_eq!(fs::read(root.path().join("Archive/Hero.png"))?, b"mine");
        assert!(!original.exists());
        let saved: Base = serde_json::from_slice(&fs::read(receipt)?)?;
        assert_eq!(saved.revision, 9);
        assert_eq!(saved.name, "Hero.png");
        assert_eq!(saved.hash, fingerprint(&b"mine"[..])?);
        worker.join().unwrap();
        Ok(())
    }

    #[test]
    fn remote_move_with_different_bytes_keeps_both_copies_for_review() -> Result<()> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        let mut asset = Asset {
            id: "asset".into(),
            name: "Cover.png".into(),
            parents: vec![],
            revision: 7,
            size: 4,
        };
        let receipt = state.path().join("asset-asset.json");
        remember(
            state.path(),
            &receipt,
            &asset,
            7,
            fingerprint(&b"base"[..])?,
        )?;
        let original = root.path().join("Cover.png");
        fs::write(&original, b"mine")?;
        asset.name = "Hero.png".into();
        asset.revision = 8;
        let (url, worker) = crate::tree::test_server::server(vec![(
            "GET /tree/media/asset",
            "HTTP/1.1 200 OK\r\nETag: \"8\"\r\nContent-Length: 4\r\nConnection: close\r\n\r\nthem",
        )]);
        let error = prepare(root.path(), state.path(), &asset)?
            .sync(&Recovery::default(), &url, "test", &Client::new())
            .unwrap_err();
        let review = error.downcast::<Review>()?;
        assert_eq!(fs::read(review.local)?, b"mine");
        assert_eq!(fs::read(review.remote.unwrap())?, b"them");
        worker.join().unwrap();
        Ok(())
    }

    #[test]
    fn existing_destination_stops_a_move_without_touching_either_file() -> Result<()> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        let mut asset = Asset {
            id: "asset".into(),
            name: "Cover.png".into(),
            parents: vec![],
            revision: 7,
            size: 4,
        };
        let receipt = state.path().join("asset-asset.json");
        remember(
            state.path(),
            &receipt,
            &asset,
            7,
            fingerprint(&b"base"[..])?,
        )?;
        let original = root.path().join("Cover.png");
        fs::write(&original, b"mine")?;
        let dest = root.path().join("Hero.png");
        fs::write(&dest, b"unrelated")?;
        asset.name = "Hero.png".into();
        assert!(prepare(root.path(), state.path(), &asset).is_err());
        assert_eq!(fs::read(&original)?, b"mine");
        assert_eq!(fs::read(&dest)?, b"unrelated");
        let saved: Base = serde_json::from_slice(&fs::read(receipt)?)?;
        assert_eq!(saved.name, "Cover.png");
        Ok(())
    }

    #[test]
    fn interrupted_first_download_restores_untracked_file_before_comparison() -> Result<()> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        let asset = Asset {
            id: "asset".into(),
            parents: vec![],
            name: "Cover.png".into(),
            size: 4,
            revision: 7,
        };
        let (url, worker) = crate::tree::test_server::server(vec![(
            "GET /tree/media/asset",
            "HTTP/1.1 200 OK\r\nETag: \"7\"\r\nContent-Length: 4\r\nConnection: close\r\n\r\nthem",
        )]);
        // Crash after the user chose download but before installing the file
        // or recording a first receipt. The next pass still sees both copies.
        fs::write(state.path().join("moving-asset-asset"), b"mine")?;
        let error = prepare(root.path(), state.path(), &asset)?
            .sync(&Recovery::default(), &url, "test", &Client::new())
            .unwrap_err();
        let review = error.downcast::<Review>()?;
        assert_eq!(fs::read(review.local)?, b"mine");
        assert_eq!(fs::read(review.remote.unwrap())?, b"them");
        assert!(!state.path().join("moving-asset-asset").exists());
        worker.join().unwrap();
        Ok(())
    }

    #[test]
    fn install_preserves_racing_saves_and_untracked_files() -> Result<()> {
        let root = tempfile::tempdir()?;
        let folder = root.path();
        let file = folder.join("Cover.png");
        fs::write(&file, b"saved")?;
        for expected in [None, Some("prior")] {
            let temp = NamedTempFile::new_in(folder)?;
            assert!(
                install(
                    temp,
                    &file,
                    &replace::Backup::new(folder, "asset-a"),
                    expected,
                    false
                )
                .is_err()
            );
            assert_eq!(fs::read(&file)?, b"saved");
            assert_eq!(local_hash(&file)?, Some(fingerprint(&b"saved"[..])?));
        }
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlinked_assets() -> Result<()> {
        let root = tempfile::tempdir()?;
        let link = root.path().join("Cover.png");
        std::os::unix::fs::symlink("other", &link)?;
        assert!(local_hash(&link).is_err());
        let original = root.path().join("other");
        fs::write(&original, "private")?;
        assert!(open_regular(&link).is_err());
        fs::hard_link(&original, root.path().join("alias"))?;
        assert!(open_regular(&original).unwrap_err().is::<Rejected>());
        Ok(())
    }
}

pub(super) struct NewFile<'a> {
    pub name: &'a str,
    pub parent: Option<&'a str>,
    pub op: &'a str,
}

#[derive(Debug)]
pub(crate) struct Rejected(pub &'static str);
impl std::fmt::Display for Rejected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for Rejected {}

pub(super) fn issue_reason(error: &anyhow::Error) -> &'static str {
    if let Some(rejection) = error.downcast_ref::<Rejected>() {
        return rejection.0;
    }
    if error.is::<reqwest::Error>() {
        return "Couldn’t connect to Classy. Try again.";
    }
    "Couldn’t read the file. Check its permissions and try again."
}

fn accepted(response: reqwest::blocking::Response) -> Result<reqwest::blocking::Response> {
    if response.status().is_success() {
        return Ok(response);
    }
    let status = response.status().as_u16();
    if status >= 500 || matches!(status, 408 | 429) {
        return Ok(response.error_for_status()?);
    }
    let error = response.json::<serde_json::Value>().unwrap_or_default();
    bail!(Rejected(match (error["code"].as_str(), status) {
        (Some("unsupported_type"), _) => "This file type isn’t supported.",
        (Some("uploads_disabled"), _) => "This workspace blocks this type of upload.",
        (Some("file_too_large"), _) | (_, 413) => "The file exceeds the upload limit.",
        (Some("invalid_name"), _) => "Rename the file to sync it.",
        (_, 401 | 403) => "You don’t have permission to upload here.",
        (_, 409) => "A file with this name already exists or has changed.",
        (_, 400 | 422) => "Check the file name and format.",
        _ => "Couldn’t upload the file. Try again.",
    }))
}

impl NewFile<'_> {
    fn request(
        &self,
        url: &str,
        token: &str,
        client: &Client,
    ) -> reqwest::blocking::RequestBuilder {
        let req = client
            .post(format!("{url}/tree/media"))
            .bearer_auth(token)
            .query(&[("op", self.op), ("name", self.name)]);
        match self.parent {
            Some(parent) => req.query(&[("parent", parent)]),
            None => req,
        }
    }

    pub(super) fn check(
        &self,
        url: &str,
        token: &str,
        client: &Client,
        size: u64,
    ) -> Result<Option<Asset>> {
        #[derive(Deserialize)]
        struct Created {
            id: String,
            revision: u64,
            size: u64,
        }
        #[derive(Deserialize)]
        struct Check {
            created: Option<Created>,
        }
        let check: Check = accepted(
            self.request(url, token, client)
                .query(&[("check", size)])
                .send()
                .context("Couldn’t check upload permissions.")?,
        )?
        .json()?;
        let Some(created) = check.created else {
            return Ok(None);
        };
        ensure!(
            valid_id(&created.id) && created.revision > 0,
            "Invalid attachment receipt"
        );
        Ok(Some(Asset {
            id: created.id,
            revision: created.revision,
            size: created.size,
            name: self.name.into(),
            parents: Vec::new(),
        }))
    }

    pub fn send(
        &self,
        state: &Path,
        path: &Path,
        url: &str,
        token: &str,
        client: &Client,
    ) -> Result<(Asset, String, bool)> {
        ensure!(
            !self.name.starts_with(['.', '~']) && !self.name.contains(['/', '\\', '\0']),
            "Invalid attachment name"
        );
        ensure!(
            path.symlink_metadata()?.is_file(),
            "Expected a regular file"
        );
        let mut source = open_regular(path)?;
        let info = source.metadata()?;
        ensure!(info.len() > 0, Rejected("The file is empty."));
        if let Some(asset) = self.check(url, token, client, info.len())? {
            // Recover the committed base, even if the editor has saved again.
            let endpoint = format!("{url}/tree/media/{}", asset.id);
            let (_, hash) = download(state, &endpoint, token, client, &asset)?;
            let changed = fingerprint(source)? != hash;
            return Ok((asset, hash, changed));
        }
        let mut copy = tempfile::tempfile_in(state)?;
        let size = std::io::copy(&mut Read::by_ref(&mut source).take(info.len()), &mut copy)?;
        ensure!(
            size == info.len() && source.metadata()?.modified()? == info.modified()?,
            "File changed while reading."
        );
        copy.rewind()?;
        let hash = fingerprint(&copy)?;
        copy.rewind()?;
        #[derive(Deserialize)]
        struct Receipt {
            id: String,
            revision: u64,
        }
        let receipt: Receipt = accepted(
            self.request(url, token, client)
                .header("X-Classy-SHA256", &hash)
                .timeout(Duration::from_secs(600))
                .body(reqwest::blocking::Body::sized(copy, size))
                .send()
                .context("Couldn’t connect to Classy.")?,
        )?
        .json()?;
        ensure!(
            valid_id(&receipt.id) && receipt.revision > 0,
            "Invalid attachment receipt"
        );
        Ok((
            Asset {
                id: receipt.id,
                parents: vec![],
                name: self.name.into(),
                revision: receipt.revision,
                size,
            },
            hash,
            false,
        ))
    }
}
