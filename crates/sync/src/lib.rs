mod replace;
mod tree;
mod watch;
use anyhow::{Context, Result, bail, ensure};
use reqwest::blocking::Client;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{env, fs, io::Write, path::Path, time::Duration};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Head {
    #[serde(default)]
    updated: Option<String>,
    #[serde(default)]
    parents: Vec<String>,
    rev: i64,
    path: String,
    text: String,
    deleted: bool,
}
#[derive(Deserialize)]
struct Receipt {
    rev: i64,
    conflict: Option<String>,
}
#[derive(Serialize, Deserialize)]
struct Edit {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    conflict: Option<String>,
    op: String,
    base: i64,
    action: String,
    text: String,
}

// Match driveText in packages/contracts/drive.ts. Its UTF-8 round trip
// strips a leading byte order mark, and the length limit counts UTF-16 units.
fn validate_markdown(text: &str) -> Result<()> {
    ensure!(
        text.encode_utf16().count() <= 128_000,
        Attention("Shorten the Markdown file to 128,000 characters or fewer.".into())
    );
    ensure!(
        !text.contains('\0') && !text.starts_with('\u{feff}'),
        Attention(
            "Remove NUL characters or a leading byte order mark from the Markdown file.".into()
        )
    );
    Ok(())
}

impl Edit {
    fn new(base: i64, text: &str, conflict: Option<String>) -> Result<Self> {
        validate_markdown(text)?;
        Ok(Self {
            action: if conflict.is_some() {
                "resolve"
            } else {
                "edit"
            }
            .into(),
            conflict,
            op: Uuid::new_v4().to_string(),
            base,
            text: text.to_owned(),
        })
    }
}

fn read_file(path: &Path) -> Result<Option<String>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            ensure!(meta.is_file() && meta.len() <= 512000, "Unsupported file");
            let mut text = String::new();
            std::io::Read::read_to_string(&mut tree::media::open_regular(path)?, &mut text)?;
            Ok(Some(text))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn filename(name: &str) -> Result<&str> {
    ensure!(
        name.to_ascii_lowercase().ends_with(".md") && classy_fs::valid_component(name),
        "Unsafe Markdown name"
    );
    Ok(name)
}

fn keep_original(old: &Head, expected: Option<&str>, next: &Head) -> bool {
    next.deleted || (expected != Some(&old.text) && expected != Some(&next.text))
}

// Move the exact file aside before checking it. A racing save at the original
// path then wins over persist_noclobber, and recovery retains the displaced bytes.
fn install(
    root: &Path,
    state: &Path,
    before: Option<&Head>,
    expected: Option<&str>,
    next: &Head,
) -> Result<()> {
    install_with(root, state, before, expected, next, |file, bytes| {
        file.write_all(bytes)?;
        file.sync_all()
    })
}

fn install_with(
    root: &Path,
    state: &Path,
    before: Option<&Head>,
    expected: Option<&str>,
    next: &Head,
    stage: impl FnOnce(&mut fs::File, &[u8]) -> std::io::Result<()>,
) -> Result<()> {
    let folder = tree::directory(root, &next.parents)?;
    let path = folder.join(filename(&next.path)?);
    let temporary = if next.deleted {
        None
    } else {
        let mut temp = tempfile::NamedTempFile::new_in(&folder)?;
        stage(temp.as_file_mut(), next.text.as_bytes())?;
        Some(temp)
    };
    if let Some(old) = before.filter(|old| !old.deleted) {
        let previous = tree::directory(root, &old.parents)?.join(filename(&old.path)?);
        replace::Backup::new(state, "note.md").install(
            &previous,
            &path,
            temporary,
            keep_original(old, expected, next),
            |backup| Ok(read_file(backup)?.as_deref() == expected),
        )?;
        #[cfg(unix)]
        if previous.parent() != Some(&folder) {
            fs::File::open(previous.parent().context("Missing source folder")?)?.sync_all()?;
        }
    } else if let Some(temp) = temporary {
        replace::place(temp, &path)?;
    }
    #[cfg(unix)]
    fs::File::open(folder)?.sync_all()?;
    Ok(())
}

// A matching destination alone does not prove a rename completed. Both
// paths remain reserved until the source is gone or the install succeeds.
fn resume_install(
    root: &Path,
    state: &Path,
    old: Option<&Head>,
    edit: Option<&Edit>,
    next: &Head,
) -> Result<bool> {
    let target = tree::directory(root, &next.parents)?.join(filename(&next.path)?);
    let expected = edit
        .map(|e| e.text.as_str())
        .or_else(|| old.map(|h| h.text.as_str()));
    let mut before = None;
    if let Some(prior) = old.filter(|h| !h.deleted) {
        let source = tree::directory(root, &prior.parents)?.join(filename(&prior.path)?);
        replace::Backup::new(state, "note.md").recover(&source, &target, |moving| {
            Ok(!keep_original(prior, expected, next)
                && read_file(moving)?.as_deref() == expected
                && read_file(&target)?.as_ref() == Some(&next.text))
        })?;
        if let Some(text) = read_file(&source)? {
            if source == target && !next.deleted && text == next.text {
                return Ok(true);
            }
            if Some(text.as_str()) != expected {
                // A racing save won the rollback. Reconcile it from the old
                // journal instead of trying to install the stale download again.
                replace::check_destination(&source, &target)?;
                return Ok(false);
            }
            before = Some(prior);
        }
    }
    if before.is_none() && read_file(&target)?.as_ref() == (!next.deleted).then_some(&next.text) {
        return Ok(true);
    }
    install(root, state, before, expected, next)?;
    Ok(true)
}

fn lock_state(state: &Path) -> Result<fs::File> {
    ensure!(!state.is_symlink(), "Unsafe state directory");
    fs::create_dir_all(state)?;
    classy_fs::folder_id(state)?;
    for name in [
        "lock",
        "replica.sqlite",
        "replica.sqlite-wal",
        "replica.sqlite-shm",
        "replica.sqlite-journal",
    ] {
        ensure!(!state.join(name).is_symlink(), "Unsafe state file");
    }
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(state.join("lock"))?;
    fs2::FileExt::try_lock_exclusive(&lock)?;
    Ok(lock)
}

fn open_replica(state: &Path, url: &str) -> Result<Connection> {
    let db = Connection::open(state.join("replica.sqlite"))?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS replica(url TEXT PRIMARY KEY, head TEXT, pending TEXT, installing TEXT, conflict TEXT);")?;
    let source: Option<String> = db
        .query_row("SELECT url FROM replica", [], |row| row.get(0))
        .optional()?;
    ensure!(
        source.as_deref().is_none_or(|s| s == url),
        "Folder already bound to a different file"
    );
    db.execute("INSERT OR IGNORE INTO replica(url) VALUES (?)", [url])?;
    Ok(db)
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Recovery {
    publish: Option<std::path::PathBuf>,
    restore: Option<String>,
    resolve: Option<String>,
}

impl Recovery {
    fn from_env() -> Self {
        Self {
            publish: env::var_os("CLASSY_PUBLISH").map(Into::into),
            restore: env::var("CLASSY_RESTORE").ok(),
            resolve: env::var("CLASSY_RESOLVE").ok(),
        }
    }
}

#[derive(Debug, Serialize)]
struct Review {
    kind: &'static str,
    receipt: String,
    local: std::path::PathBuf,
    remote: Option<std::path::PathBuf>,
    #[serde(skip)]
    message: String,
}

impl std::fmt::Display for Review {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Review {}

#[derive(Debug)]
struct Attention(String);
impl std::fmt::Display for Attention {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Attention {}

// A supervised pass still needs to report the conflict receipt when another file failed transiently.
#[derive(Debug)]
struct RetryPending;
impl std::fmt::Display for RetryPending {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Other files pending retry")
    }
}

pub fn needs_attention(error: &anyhow::Error) -> bool {
    !error.is::<RetryPending>()
        && (error.is::<Review>()
            || error.is::<Attention>()
            || error.is::<tree::Missing>()
            || error.is::<tree::media::Rejected>()
            || error.downcast_ref::<reqwest::Error>().is_some_and(|e| {
                e.status() == Some(reqwest::StatusCode::CONFLICT)
                    && e.url().is_some_and(|url| url.path().ends_with("/tree"))
            }))
}

fn note_review(root: &Path, state: &Path, prior: &Head, remote: &Head, id: &str) -> Result<Review> {
    let copy = state.join(format!("remote-{}.md", remote.rev));
    if let Some(text) = read_file(&copy)? {
        ensure!(
            text == remote.text,
            Attention(format!(
                "Review copy changed. Move {} aside and retry.",
                copy.display()
            ))
        );
    } else {
        let mut temp = tempfile::NamedTempFile::new_in(state)?;
        temp.write_all(remote.text.as_bytes())?;
        temp.as_file().sync_all()?;
        temp.persist_noclobber(&copy)?;
    }
    let receipt = format!("{id}:{}", remote.rev);
    Ok(Review {
        kind: "note",
        message: format!(
            "Conflict {receipt} requires review. Local copy retained. Server copy at {}",
            copy.display()
        ),
        receipt,
        local: tree::directory(root, &prior.parents)?.join(filename(&prior.path)?),
        remote: Some(copy),
    })
}

fn sync(
    recovery: &Recovery,
    root: &Path,
    state: &Path,
    listing: Option<(&[String], &str)>,
    url: &str,
    token: &str,
    client: &Client,
) -> Result<()> {
    let parents = listing.map_or(&[][..], |(parents, _)| parents);
    let updated = listing.map(|(_, stamp)| stamp);
    let _lock = lock_state(state)?;
    let db = open_replica(state, url)?;
    let (prior, pending, installing, mut conflict): (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    ) = db.query_row(
        "SELECT head,pending,installing,conflict FROM replica",
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    let get = |suffix: &str| -> Result<Head> {
        let mut head: Head = client
            .get(format!("{url}/{suffix}"))
            .bearer_auth(token)
            .send()?
            .error_for_status()?
            .json()?;
        head.parents = parents.to_vec();
        Ok(head)
    };
    let old: Option<Head> = prior.as_deref().map(serde_json::from_str).transpose()?;
    let mut edit: Option<Edit> = pending.as_deref().map(serde_json::from_str).transpose()?;
    if let Some(value) = installing {
        let next: Head = serde_json::from_str(&value)?;
        if resume_install(root, state, old.as_ref(), edit.as_ref(), &next)? {
            db.execute(
                "UPDATE replica SET head=?,pending=NULL,installing=NULL,conflict=NULL",
                [value],
            )?;
            return Ok(());
        }
        db.execute("UPDATE replica SET installing=NULL", [])?;
    }
    let local = if let Some(h) = old.as_ref().filter(|h| !h.deleted) {
        let previous = tree::directory(root, &h.parents)?.join(filename(&h.path)?);
        if let Some(text) = read_file(&previous)? {
            Some(text)
        } else {
            // The user may have moved the file in Finder and then confirmed
            // that same move in Classy. Only adopt an exact, unchanged copy.
            if (h.parents != parents || updated != h.updated.as_deref())
                && edit.is_none()
                && conflict.is_none()
            {
                let remote = get("head?stamp=1")?;
                let destination = tree::directory(root, parents)?.join(filename(&remote.path)?);
                if !remote.deleted
                    && remote.text == h.text
                    && read_file(&destination)?.as_ref() == Some(&remote.text)
                {
                    db.execute(
                        "UPDATE replica SET head=?",
                        [serde_json::to_string(&remote)?],
                    )?;
                    return Ok(());
                }
            }
            let missing = tree::Missing {
                path: previous,
                rev: h.rev,
            };
            let id = url.rsplit('/').next().context("Missing note ID")?;
            if recovery.restore.as_ref() != Some(&format!("{id}:{}", h.rev)) {
                return Err(missing.into());
            }
            // Recreate the last local base without overwriting a concurrent save.
            // Pending edits take precedence over the last acknowledged revision.
            let mut restored = h.clone();
            if let Some(edit) = &edit {
                restored.text.clone_from(&edit.text);
            }
            install(root, state, None, None, &restored)?;
            Some(restored.text)
        }
    } else {
        None
    };
    // Older clients could journal text the API rejects before recording a
    // receipt. Recover the file first, then let its corrected contents win.
    if let Some(request) = &edit
        && validate_markdown(&request.text).is_err()
    {
        conflict = conflict.or_else(|| request.conflict.clone());
        db.execute("UPDATE replica SET pending=NULL,conflict=?", [&conflict])?;
        edit = None;
    }
    // A tree listing is authoritative for membership. Avoid waking a document
    // room on idle passes when neither its checkpoint nor its local bytes changed.
    if let (Some(stamp), Some(previous)) = (updated, &old)
        && previous.updated.as_deref() == Some(stamp)
        && previous.parents == parents
        && local.as_ref() == Some(&previous.text)
        && edit.is_none()
        && conflict.is_none()
    {
        return Ok(());
    }
    if edit.is_none()
        && let Some(id) = conflict
    {
        let remote = get("head")?;
        let prior = old.as_ref().context("Missing local revision")?;
        let review = note_review(root, state, prior, &remote, &id)?;
        if recovery.resolve.as_ref() != Some(&review.receipt) {
            return Err(review.into());
        }
        // An acknowledged merge has no open server conflict. Publish the
        // reviewed text as an edit against the exact revision the user saw.
        let server_conflict = (!id.starts_with("local-")).then_some(id);
        let request = Edit::new(
            remote.rev,
            local.as_deref().context("Missing local copy")?,
            server_conflict,
        )?;
        // Keep the review ID until acceptance. Local comparisons have no
        // server conflict in the request to recover after a rejection.
        db.execute(
            "UPDATE replica SET pending=?",
            [serde_json::to_string(&request)?],
        )?;
        edit = Some(request);
    }
    if edit.is_none()
        && let (Some(old), Some(text)) = (&old, &local)
        && old.text != *text
    {
        let request = Edit::new(old.rev, text, None)?;
        db.execute(
            "UPDATE replica SET pending=?",
            [serde_json::to_string(&request)?],
        )?;
        edit = Some(request);
    }
    let head = if let Some(mut edit) = edit {
        let previous = old.as_ref().context("Missing prior revision")?;
        let saved = local.as_deref().context("Missing local copy")?;
        // At most two submissions: the journaled operation, then the snapshot
        // read at the start of this pass if the first receipt proved its base.
        loop {
            let response = client
                .post(format!("{url}/operations"))
                .bearer_auth(token)
                .json(&edit)
                .send()?;
            // A transport failure can hide a committed edit. Only retire
            // the request when the server definitively refused the input.
            if matches!(response.status().as_u16(), 400 | 413 | 422) {
                db.execute(
                    "UPDATE replica SET pending=NULL,conflict=coalesce(conflict,?)",
                    [&edit.conflict],
                )?;
                bail!(Attention(format!(
                    "Save rejected ({}). Check the Markdown file and retry. Local copy retained.",
                    response.status()
                )));
            }
            if response.status() == reqwest::StatusCode::CONFLICT && edit.conflict.is_some() {
                // A closed conflict needs a new comparison against the current head.
                let id = format!("local-{}", edit.op);
                db.execute("UPDATE replica SET pending=NULL,conflict=?", [&id])?;
                return Err(note_review(root, state, previous, &get("head")?, &id)?.into());
            }
            let receipt: Receipt = response.error_for_status()?.json()?;
            if let Some(id) = receipt.conflict {
                db.execute("UPDATE replica SET pending=NULL,conflict=?", [&id])?;
                return Err(note_review(root, state, previous, &get("head")?, &id)?.into());
            }
            let mut accepted = get(&format!("history/{}?stamp=1", receipt.rev))?;
            ensure!(accepted.rev == receipt.rev, "Unexpected revision");
            if saved == edit.text || (!accepted.deleted && saved == accepted.text) {
                break accepted;
            }
            if accepted.deleted || accepted.text != edit.text {
                // Rebasing the later save onto unseen merged bytes would undo
                // another editor's work. Retire the POST before showing copies.
                let id = format!("local-{}", edit.op);
                db.execute("UPDATE replica SET pending=NULL,conflict=?", [&id])?;
                return Err(note_review(root, state, previous, &accepted, &id)?.into());
            }
            accepted.path.clone_from(&previous.path);
            accepted.parents.clone_from(&previous.parents);
            accepted.updated = None;
            edit = Edit::new(accepted.rev, saved, None)?;
            db.execute(
                "UPDATE replica SET head=?,pending=?,conflict=NULL",
                params![
                    serde_json::to_string(&accepted)?,
                    serde_json::to_string(&edit)?
                ],
            )?;
        }
    } else {
        get("head?stamp=1")?
    };
    let value = serde_json::to_string(&head)?;
    if local.as_ref() != (!head.deleted).then_some(&head.text)
        || old
            .as_ref()
            .is_some_and(|old| old.path != head.path || old.parents != head.parents)
    {
        db.execute("UPDATE replica SET installing=?", [&value])?;
        install(root, state, old.as_ref(), local.as_deref(), &head)?;
    }
    db.execute(
        "UPDATE replica SET head=?,pending=NULL,installing=NULL,conflict=NULL",
        [value],
    )?;
    let _ = writeln!(std::io::stdout(), "{}", head.rev);
    Ok(())
}

pub fn run() -> Result<()> {
    let root = env::args_os()
        .nth(1)
        .context("Usage: classy-sync <folder>")?;
    if env::args_os().nth(2).is_some_and(|v| v == "--provider") {
        return tree::native::cli(Path::new(&root));
    }
    if env::args_os()
        .nth(2)
        .is_some_and(|v| v == "--provider-stream")
    {
        return tree::native::stream(Path::new(&root));
    }
    let signals = env::args_os().nth(2).is_some_and(|v| v == "--signals");
    let drive = env::args_os().nth(2).is_some_and(|v| v == "--drive");
    let watch = match env::args_os().nth(2) {
        None => false,
        _ if signals => false,
        Some(flag) if flag == "--watch" && env::args_os().nth(3).is_none() => true,
        _ if drive
            && (env::args_os().nth(3).is_none_or(|v| v == "--offline"))
            && env::args_os().nth(4).is_none() =>
        {
            false
        }
        _ => bail!("Usage: classy-sync <folder> [--watch | --drive [--offline]]"),
    };
    let root = Path::new(&root);
    ensure!(
        classy_fs::folder_id(root).is_ok(),
        "Missing or symlinked sync root"
    );
    let state = root.join(".classy");
    let tree = env::var("CLASSY_TREE_URL").ok();
    let url = match &tree {
        Some(url) => url.clone(),
        None => env::var("CLASSY_FILE_URL")?,
    };
    let parsed = reqwest::Url::parse(&url)?;
    ensure!(
        parsed.scheme() == "https"
            || (parsed.scheme() == "http"
                && matches!(parsed.host_str(), Some("localhost" | "127.0.0.1"))),
        "Use HTTPS"
    );
    let client = Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let token = match env::var("CLASSY_TOKEN") {
        Ok(value) => value,
        Err(_) => {
            let mut value = String::new();
            std::io::stdin().read_line(&mut value)?;
            value.trim().to_string()
        }
    };
    ensure!(!token.is_empty(), "Missing credential");
    if signals {
        ensure!(tree.is_some(), "Missing sync endpoint");
        return watch::signals(
            root,
            &url,
            &token,
            env::args_os().nth(3).is_some_and(|v| v == "--local"),
        );
    }
    if drive {
        ensure!(tree.is_some(), "Drive requires CLASSY_TREE_URL");
        #[cfg(target_os = "linux")]
        return tree::drive::run(root, url, token, client, env::args_os().nth(3).is_some());
        #[cfg(not(target_os = "linux"))]
        bail!("Use the native Classy Drive client or Linux FUSE");
    }
    if tree.is_some() {
        ensure!(
            !state.join("replica.sqlite").exists(),
            "Already bound to a single file"
        );
        if watch {
            return watch::run(root, &url, &token, &client);
        }
        tree::run(root, &state, &url, &token, &client, &Recovery::from_env())
    } else {
        ensure!(!watch, "Watch requires CLASSY_TREE_URL");
        ensure!(!state.join("binding").exists(), "Already bound to folder");
        sync(
            &Recovery::from_env(),
            root,
            &state,
            None,
            &url,
            &token,
            &client,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn head(text: &str) -> Head {
        Head {
            updated: None,
            parents: vec![],
            rev: 1,
            path: "Plan.md".into(),
            text: text.into(),
            deleted: false,
        }
    }

    #[test]
    fn rename_delete_and_restore_preserve_bytes() -> Result<()> {
        let root = tempfile::tempdir()?;
        let folder = root.path();
        let state = folder.join(".classy");
        fs::create_dir(&state)?;
        let original = head("merged");
        install(folder, &state, None, None, &original)?;
        let mut moved = head("merged");
        moved.path = "Next.md".into();
        install(folder, &state, Some(&original), Some("merged"), &moved)?;
        assert!(!folder.join("Plan.md").exists());
        assert_eq!(fs::read_to_string(folder.join("Next.md"))?, "merged");
        let mut deleted = head("merged");
        deleted.path = moved.path.clone();
        deleted.deleted = true;
        install(folder, &state, Some(&moved), Some("merged"), &deleted)?;
        assert!(!folder.join("Next.md").exists());
        install(folder, &state, Some(&deleted), None, &original)?;
        assert_eq!(fs::read_to_string(folder.join("Plan.md"))?, "merged");
        Ok(())
    }

    #[test]
    fn occupied_rename_restores_original_and_can_retry() -> Result<()> {
        let root = tempfile::tempdir()?;
        let folder = root.path();
        let state = folder.join(".classy");
        fs::create_dir(&state)?;
        let old = head("original");
        let mut next = head("updated");
        next.path = "Other.md".into();
        fs::write(folder.join("Plan.md"), "original")?;
        fs::write(folder.join("Other.md"), "unrelated")?;
        let attempt = || install(folder, &state, Some(&old), Some("original"), &next);
        assert!(attempt().is_err());
        assert_eq!(fs::read_to_string(folder.join("Plan.md"))?, "original");
        assert_eq!(fs::read_to_string(folder.join("Other.md"))?, "unrelated");
        fs::remove_file(folder.join("Other.md"))?;
        attempt()?;
        assert_eq!(fs::read_to_string(folder.join("Other.md"))?, "updated");
        Ok(())
    }

    #[test]
    fn disk_full_after_partial_write_preserves_original() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("Plan.md");
        fs::write(&path, "original")?;
        let error = install_with(
            root.path(),
            root.path(),
            Some(&head("original")),
            Some("original"),
            &head("remote"),
            |file, bytes| {
                file.write_all(&bytes[..2])?;
                Err(std::io::ErrorKind::StorageFull.into())
            },
        )
        .unwrap_err();
        assert_eq!(
            error.downcast_ref::<std::io::Error>().unwrap().kind(),
            std::io::ErrorKind::StorageFull
        );
        assert_eq!(fs::read_to_string(path)?, "original");
        assert_eq!(fs::read_dir(root.path())?.count(), 1);
        Ok(())
    }

    #[test]
    fn interrupted_rename_before_and_after_placement_converges() -> Result<()> {
        for (placed, edited) in [(false, false), (true, false), (false, true), (true, true)] {
            let root = tempfile::tempdir()?;
            let state = tempfile::tempdir_in(root.path())?;
            let old = head("old");
            let mut new = head("remote");
            new.path = "Renamed.md".into();
            let edit = edited
                .then(|| Edit::new(old.rev, &new.text, None))
                .transpose()?;
            let original = if edited { &new.text } else { &old.text };
            fs::write(state.path().join("moving-note.md"), original)?;
            let target = root.path().join(&new.path);
            if placed {
                fs::write(&target, &new.text)?;
            }
            assert!(resume_install(
                root.path(),
                state.path(),
                Some(&old),
                edit.as_ref(),
                &new
            )?);
            assert!(!root.path().join(&old.path).exists());
            assert_eq!(read_file(&target)?.as_ref(), Some(&new.text));
            assert_eq!(
                read_file(&state.path().join("original-note.md"))?.as_ref(),
                Some(original)
            );
            assert_eq!(fs::read_dir(state.path())?.count(), 1);
        }
        Ok(())
    }

    #[test]
    fn interrupted_install_resumes_from_journal_without_network() -> Result<()> {
        let root = tempfile::tempdir()?;
        let state = root.path().join(".classy");
        fs::create_dir(&state)?;
        let url = "https://example.invalid";
        let db = Connection::open(state.join("replica.sqlite"))?;
        db.execute_batch("CREATE TABLE replica(url TEXT PRIMARY KEY, head TEXT, pending TEXT, installing TEXT, conflict TEXT);")?;
        let next = serde_json::to_string(&head("remote"))?;
        db.execute(
            "INSERT INTO replica(url,head,installing) VALUES(?,?,?)",
            params![url, serde_json::to_string(&head("old"))?, next],
        )?;
        fs::write(state.join("backup.md"), "old")?;
        sync(
            &Recovery::default(),
            root.path(),
            &state,
            None,
            url,
            "test",
            &Client::new(),
        )?;
        assert_eq!(fs::read_to_string(root.path().join("Plan.md"))?, "remote");
        assert_eq!(fs::read_to_string(state.join("backup.md"))?, "old");
        let committed: String = db.query_row(
            "SELECT head FROM replica WHERE installing IS NULL",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(committed, next);
        Ok(())
    }

    #[test]
    fn racing_save_is_preserved() -> Result<()> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir_in(root.path())?;
        let path = root.path().join("Plan.md");
        fs::write(&path, "new save")?;
        assert!(
            install(
                root.path(),
                state.path(),
                Some(&head("old")),
                Some("old"),
                &head("remote")
            )
            .is_err()
        );
        assert_eq!(fs::read_to_string(&path)?, "new save");
        assert_eq!(read_file(&path)?.as_deref(), Some("new save"));
        Ok(())
    }

    #[test]
    fn verification_error_restores_the_original() -> Result<()> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir_in(root.path())?;
        let path = root.path().join("Plan.md");
        fs::write(&path, [0xff])?;
        assert!(
            install(
                root.path(),
                state.path(),
                Some(&head("old")),
                Some("old"),
                &head("remote")
            )
            .is_err()
        );
        assert_eq!(fs::read(&path)?, [0xff]);
        tree::media::open_regular(&path)?;
        Ok(())
    }

    #[test]
    fn identical_rename_collision_stays_blocked_across_restarts() -> Result<()> {
        let root = tempfile::tempdir()?;
        let state = root.path().join(".classy");
        fs::create_dir(&state)?;
        let url = "https://example.invalid";
        let db = open_replica(&state, url)?;
        let old = head("same");
        let next = Head {
            path: "Moved.md".into(),
            rev: 2,
            ..old.clone()
        };
        let source = root.path().join(&old.path);
        let target = root.path().join(&next.path);
        fs::write(&source, "same")?;
        fs::write(&target, "same")?;
        db.execute(
            "UPDATE replica SET head=?,installing=?",
            params![serde_json::to_string(&old)?, serde_json::to_string(&next)?],
        )?;
        let pass = || {
            sync(
                &Recovery::default(),
                root.path(),
                &state,
                None,
                url,
                "test",
                &Client::new(),
            )
        };
        for _ in 0..2 {
            let error = pass().unwrap_err();
            assert!(needs_attention(&error), "{error}");
            assert_eq!(read_file(&source)?.as_deref(), Some("same"));
            assert_eq!(read_file(&target)?.as_deref(), Some("same"));
            assert!(
                db.query_row("SELECT installing IS NOT NULL FROM replica", [], |r| r
                    .get::<_, bool>(0))?
            );
        }
        fs::write(&source, "later save")?;
        let blocked = resume_install(root.path(), &state, Some(&old), None, &next).unwrap_err();
        assert!(needs_attention(&blocked));
        assert_eq!(read_file(&source)?.as_deref(), Some("later save"));
        fs::write(&source, "same")?;
        fs::remove_file(&target)?;
        pass()?;
        assert!(!source.exists());
        assert_eq!(read_file(&target)?.as_deref(), Some("same"));
        assert!(
            db.query_row("SELECT installing IS NULL FROM replica", [], |r| r
                .get::<_, bool>(0))?
        );
        Ok(())
    }

    #[test]
    fn never_replaces_untracked_files() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("Plan.md");
        fs::write(&path, "untracked")?;
        assert!(install(root.path(), root.path(), None, None, &head("remote")).is_err());
        assert_eq!(fs::read_to_string(path)?, "untracked");
        Ok(())
    }

    #[test]
    fn rejects_unsafe_paths() {
        for name in [
            "../outside.md",
            ".hidden.md",
            "other/file.md",
            "unsafe\\file.md",
            "bad.txt",
        ] {
            assert!(filename(name).is_err())
        }
    }
}
