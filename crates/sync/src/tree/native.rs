//! Native providers own placeholders and offline pinning. Persist only metadata,
//! exact hydrated revisions and idempotency receipts in the private device cache.
use super::*;
use serde_json::{Value, json};
mod listing;
use listing::flatten;
use std::ffi::{CStr, CString, c_char};
use std::sync::OnceLock;

#[derive(Debug)]
enum Failure {
    Missing,
    Stale,
    Conflict(String),
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Missing => f.write_str("Missing Drive file"),
            Self::Stale => f.write_str("Stale Drive version; refresh listing"),
            Self::Conflict(id) => write!(f, "Conflict {id} requires review"),
        }
    }
}

impl std::error::Error for Failure {}

fn error_code(err: &anyhow::Error) -> &'static str {
    if err.is::<media::Rejected>() {
        return "rejected";
    }
    if let Some(e) = err.downcast_ref::<reqwest::Error>() {
        return match e.status().map(|s| s.as_u16()) {
            Some(401) => "auth",
            Some(403) => "paused",
            Some(404) => "missing",
            Some(409 | 412) => "conflict",
            Some(400 | 413 | 422) => "invalid",
            _ => "connection",
        };
    }
    match err.downcast_ref::<Failure>() {
        Some(Failure::Missing) => "missing",
        Some(Failure::Stale) => "version",
        Some(Failure::Conflict(_)) => "conflict",
        None => "invalid",
    }
}

#[derive(Deserialize)]
struct Request {
    token: String,
    #[serde(flatten)]
    action: Action,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Action {
    List,
    // The shared Finder domain can enumerate paused workspaces without contacting the server.
    Cached,
    Create {
        id: String,
        parent: String,
        name: String,
        path: PathBuf,
    },
    Read {
        id: String,
        path: PathBuf,
        version: Option<String>,
    },
    Write {
        id: String,
        path: PathBuf,
        version: String,
        writer: Option<Writer>,
    },
}

#[derive(Serialize, Deserialize, Clone, Copy)]
struct Writer {
    file: i64,
    usn: i64,
}

enum Origin<'a> {
    Create(&'a str),
    Update(Option<Writer>),
}

#[derive(Serialize, Deserialize, Clone)]
struct Item {
    id: String,
    parent: String,
    name: String,
    kind: String,
    size: u64,
    version: String,
}

// One row per file. Retain only metadata while the provider owns dirty bytes.
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Save {
    Pending {
        base: i64,
        #[serde(default)]
        previous: String,
    },
    Complete {
        item: Item,
        merged: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        writer: Option<Writer>,
    },
}
fn local_text(path: &Path) -> Result<String> {
    use std::io::Read;
    let file = media::open_regular(path)?;
    ensure!(file.metadata()?.len() <= 512000, "Invalid Markdown file");
    let mut text = String::new();
    file.take(512001).read_to_string(&mut text)?;
    ensure!(
        text.encode_utf16().count() <= 128000 && !text.contains('\0'),
        "Invalid Markdown text"
    );
    Ok(text)
}

struct Provider<'a> {
    db: Connection,
    cache: &'a Path,
    url: &'a str,
    token: &'a str,
    client: &'static Client,
}
impl<'a> Provider<'a> {
    fn new(cache: &'a Path, url: &'a str, token: &'a str) -> Result<Self> {
        let parsed = reqwest::Url::parse(url)?;
        ensure!(
            parsed.scheme() == "https"
                || (parsed.scheme() == "http"
                    && matches!(parsed.host_str(), Some("localhost" | "127.0.0.1"))),
            "Use HTTPS"
        );
        ensure!(
            parsed.username().is_empty()
                && parsed.password().is_none()
                && parsed.query().is_none()
                && parsed.fragment().is_none(),
            "Invalid endpoint"
        );
        ensure!(
            !token.is_empty() && cache.is_absolute() && cache.is_dir() && !cache.is_symlink(),
            "Invalid device cache"
        );
        static CLIENT: OnceLock<Client> = OnceLock::new();
        if CLIENT.get().is_none() {
            let _ = CLIENT.set(
                Client::builder()
                    .timeout(Duration::from_secs(20))
                    .redirect(reqwest::redirect::Policy::none())
                    .build()?,
            );
        }
        let client = CLIENT.get().context("No HTTP client")?;
        let key = media::fingerprint(format!("{url}\n{token}").as_bytes())?;
        let db = Connection::open(cache.join(format!("{key}.sqlite")))?;
        db.busy_timeout(Duration::from_secs(3))?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS listing(id TEXT PRIMARY KEY,item TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS root(id TEXT);
        CREATE TABLE IF NOT EXISTS bases(id TEXT, version TEXT, revision INTEGER, hash TEXT, PRIMARY KEY(id,version));
        CREATE TABLE IF NOT EXISTS media_creates(op TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, parent TEXT, name TEXT NOT NULL, version TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS manifest(slot INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE IF NOT EXISTS snapshot(slot INTEGER PRIMARY KEY, digest TEXT);
        CREATE TABLE IF NOT EXISTS listing_generation(slot INTEGER PRIMARY KEY, value INTEGER NOT NULL);
        INSERT OR IGNORE INTO listing_generation VALUES(1,0);
        CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, version TEXT, hash TEXT, result TEXT);")?;
        Ok(Self {
            db,
            cache,
            url,
            token,
            client,
        })
    }
    fn generation(db: &Connection) -> Result<i64> {
        Ok(db.query_row(
            "SELECT value FROM listing_generation WHERE slot=1",
            [],
            |row| row.get(0),
        )?)
    }

    fn list(&mut self) -> Result<Value> {
        for _ in 0..3 {
            if let Some(list) = self.try_list()? {
                return Ok(list);
            }
        }
        Err(Failure::Stale.into())
    }

    fn cached_listing(&mut self, generation: i64, offline: bool) -> Result<Option<Value>> {
        let tx = self.db.transaction()?;
        if Self::generation(&tx)? != generation {
            return Ok(None);
        }
        let mut stmt = tx.prepare("SELECT item FROM listing ORDER BY rowid")?;
        let items = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .map(|r| Ok(serde_json::from_str::<Value>(&r?)?))
            .collect::<Result<Vec<_>>>()?;
        if offline {
            ensure!(
                !items.is_empty()
                    || tx.query_row("SELECT EXISTS(SELECT 1 FROM snapshot)", [], |r| r
                        .get::<_, bool>(0))?,
                "Drive offline"
            );
            return Ok(Some(json!({"items":items,"offline":true})));
        }
        Ok(Some(json!({"items":items})))
    }
    fn try_list(&mut self) -> Result<Option<Value>> {
        let generation = Self::generation(&self.db)?;
        let prior: Option<Manifest> = self
            .db
            .query_row("SELECT data FROM manifest WHERE slot=1", [], |r| {
                r.get::<_, Vec<u8>>(0)
            })
            .optional()?
            .and_then(|bytes| serde_json::from_slice(&bytes).ok());
        let request = changes::request(
            self.client,
            self.url,
            self.token,
            prior.as_ref().and_then(|tree| tree.cursor.as_deref()),
        )
        .send()
        .and_then(|r| r.error_for_status());
        let response = match request {
            Ok(r) => r,
            Err(e) if e.is_connect() || e.is_timeout() => {
                return self.cached_listing(generation, true);
            }
            Err(e) => {
                if e.status()
                    .is_some_and(|s| matches!(s.as_u16(), 401 | 403 | 404))
                {
                    let tx = self.db.transaction()?;
                    tx.execute_batch("DELETE FROM manifest;DELETE FROM listing;DELETE FROM root;DELETE FROM snapshot;
                        UPDATE listing_generation SET value=value+1;")?;
                    // Workspace policy can temporarily suspend an otherwise valid
                    // grant. Hide the listing but retain the basis for dirty writes.
                    if e.status() != Some(reqwest::StatusCode::FORBIDDEN) {
                        tx.execute_batch(
                            "DELETE FROM receipts;DELETE FROM bases;DELETE FROM media_creates;",
                        )?;
                    }
                    tx.commit()?;
                }
                return Err(e.into());
            }
        };
        if response.status() == 204
            && prior.is_some()
            && self
                .db
                .query_row("SELECT EXISTS(SELECT 1 FROM snapshot)", [], |r| {
                    r.get::<_, bool>(0)
                })?
        {
            return self.cached_listing(generation, false);
        }
        let tree = changes::response(prior, response)?;
        let bytes = serde_json::to_vec(&tree)?;
        let digest = media::fingerprint(bytes.as_slice())?;

        let root = tree
            .directories
            .iter()
            .find(|d| d.parents.is_empty())
            .and_then(|d| d.id.clone());
        let items = flatten(tree)?;
        // Never hold a SQLite writer across HTTP. A concurrent create, save,
        // refresh or revocation invalidates the response, including a 204.
        let tx = self
            .db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if Self::generation(&tx)? != generation {
            return Ok(None);
        }
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM snapshot WHERE digest=?)",
            [&digest],
            |row| row.get::<_, bool>(0),
        )? {
            return Ok(Some(json!({"items":items})));
        }
        tx.execute("UPDATE listing_generation SET value=value+1", [])?;
        tx.execute("INSERT OR REPLACE INTO manifest VALUES(1,?)", [&bytes])?;
        tx.execute("INSERT OR REPLACE INTO snapshot VALUES(1,?)", [&digest])?;
        tx.execute("DELETE FROM root", [])?;
        tx.execute("INSERT INTO root VALUES (?)", [root])?;
        Self::sync_listing(&tx, &items)?;
        tx.commit()?;
        Ok(Some(json!({"items":items})))
    }
    fn sync_listing(tx: &rusqlite::Transaction<'_>, items: &[Item]) -> Result<()> {
        // Diff projected rows so renamed folders and disambiguated names are included.
        let mut previous = tx
            .prepare("SELECT id,item FROM listing")?
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<std::collections::HashMap<_, _>>>()?;
        let mut save = tx.prepare(
            "INSERT INTO listing VALUES (?,?) ON CONFLICT(id) DO UPDATE SET item=excluded.item",
        )?;
        for item in items {
            let data = serde_json::to_string(item)?;
            if previous.remove(&item.id).as_ref() != Some(&data) {
                save.execute(params![item.id, data])?;
            }
        }
        let mut remove = tx.prepare("DELETE FROM listing WHERE id=?")?;
        let mut forget = tx.prepare("DELETE FROM media_creates WHERE id=?")?;
        for id in previous.keys() {
            remove.execute([id])?;
            forget.execute([id])?;
        }
        Ok(())
    }
    fn item(&self, id: &str) -> Result<Item> {
        let raw: String = self
            .db
            .query_row("SELECT item FROM listing WHERE id=?", [id], |r| r.get(0))
            .optional()?
            .ok_or(Failure::Missing)?;
        let item: Item = serde_json::from_str(&raw)?;
        ensure!(item.kind != "folder", "Expected a file");
        Ok(item)
    }
    fn read(&self, id: &str, path: &Path, version: Option<&str>) -> Result<Value> {
        let mut item = self.item(id)?;
        let saved = version
            .and_then(|v| v.strip_prefix("saved-"))
            .map(str::parse::<i64>)
            .transpose()?;
        ensure!(
            version.is_none_or(|v| v == item.version) || (saved.is_some() && item.kind == "note"),
            Failure::Stale
        );
        let parent = path.parent().context("Missing destination")?;
        ensure!(
            path.is_absolute() && !path.try_exists()?,
            "Expected new destination"
        );
        let (temp, revision, hash) = if item.kind == "note" {
            let source = saved.map_or_else(|| "head".into(), |rev| format!("history/{rev}"));
            let head: Head = self
                .client
                .get(format!("{}/files/{id}/{source}?stamp=1", self.url))
                .bearer_auth(self.token)
                .send()?
                .error_for_status()?
                .json()?;
            ensure!(!head.deleted, Failure::Missing);
            if let Some(rev) = saved {
                ensure!(head.rev == rev, "Unexpected revision");
                item.version = format!("saved-{rev}");
            } else {
                ensure!(
                    head.updated.as_ref() == Some(&item.version)
                        && head.text.len() as u64 == item.size,
                    Failure::Stale
                );
            }
            let mut temp = tempfile::NamedTempFile::new_in(parent)?;
            temp.write_all(head.text.as_bytes())?;
            temp.as_file().sync_all()?;
            item.size = head.text.len() as u64;
            (temp, head.rev, media::fingerprint(head.text.as_bytes())?)
        } else {
            let asset = Asset {
                id: id.into(),
                name: item.name.clone(),
                parents: vec![],
                size: item.size,
                revision: item.version.parse()?,
            };
            let (temp, hash) = media::download(
                parent,
                &format!("{}/tree/media/{id}", self.url),
                self.token,
                self.client,
                &asset,
            )?;
            (temp, asset.revision.try_into()?, hash)
        };
        let count = self.db.execute(
            "INSERT INTO bases VALUES (?,?,?,?) ON CONFLICT(id,version)
             DO UPDATE SET revision=excluded.revision WHERE bases.hash=excluded.hash",
            params![id, item.version, revision, hash],
        )?;
        ensure!(count == 1, Failure::Stale);
        temp.persist_noclobber(path)?;
        Ok(json!({"item":item}))
    }
    fn parent_id(db: &Connection, parent: &str) -> Result<Option<String>> {
        if parent == "root" {
            Ok(db
                .query_row("SELECT id FROM root", [], |r| r.get(0))
                .optional()?
                .ok_or(Failure::Stale)?)
        } else {
            let folder = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM listing WHERE id=? AND json_extract(item,'$.kind')='folder')",
                [parent],
                |r| r.get::<_, bool>(0),
            )?;
            ensure!(folder, Failure::Missing);
            Ok(Some(parent.into()))
        }
    }
    fn create(&mut self, id: &str, parent: &str, name: &str, path: &Path) -> Result<Value> {
        ensure!(
            !id.is_empty() && path.is_absolute(),
            "Missing creation identity"
        );
        let note = name.to_ascii_lowercase().ends_with(".md");
        if note {
            filename(name)?;
        }
        let op = media::fingerprint(id.as_bytes())?;
        let _lock = lock_state(&self.cache.join(format!("create-{op}")))?;
        let parent_id = Self::parent_id(&self.db, parent)?;
        // Keep the original OS version across create retries. Both a note's
        // stamp and an attachment's storage key can change after a lost save.
        // The existing media_creates table holds both kinds of binding.
        let created = self
            .db
            .query_row(
                "SELECT id,version,parent IS ? AND name=? FROM media_creates WHERE op=?",
                params![parent_id, name, op],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, bool>(2)?,
                    ))
                },
            )
            .optional()?;
        if let Some((id, version, matches)) = created {
            let item = self.item(&id)?;
            ensure!(
                matches
                    && item.kind == (if note { "note" } else { "file" })
                    && item.parent == parent
                    && item.name == name,
                Failure::Stale
            );
            return self.save(&id, path, &version, Origin::Create(&op));
        }
        let (item, revision, hash) = if note {
            let request = publish::Create {
                op: op.clone(),
                parent: parent_id.clone(),
                path: name.into(),
                text: local_text(path)?,
            };
            let created = publish::create(self.client, self.url, self.token, &request)?;
            (
                Item {
                    id: created.id,
                    kind: "note".into(),
                    parent: parent.into(),
                    name: name.into(),
                    size: created.size,
                    version: created.updated.unwrap_or_else(|| "saved-1".into()),
                },
                1,
                created.hash,
            )
        } else {
            let upload = media::NewFile {
                name,
                parent: parent_id.as_deref(),
                op: &op,
            };
            let (asset, hash, _) =
                upload.send(self.cache, path, self.url, self.token, self.client)?;
            (
                Item {
                    id: asset.id,
                    kind: "file".into(),
                    parent: parent.into(),
                    name: name.into(),
                    size: asset.size,
                    version: asset.revision.to_string(),
                },
                asset.revision,
                hash,
            )
        };
        let tx = self
            .db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        // A sibling upload may have finished concurrently. Only the parent
        // binding must still exist and match the scope used for this request.
        ensure!(Self::parent_id(&tx, parent)? == parent_id, Failure::Stale);
        tx.execute(
            "INSERT OR IGNORE INTO listing VALUES (?,?)",
            params![item.id, serde_json::to_string(&item)?],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO bases VALUES (?,?,?,?)",
            params![item.id, item.version, i64::try_from(revision)?, hash],
        )?;
        tx.execute(
            "INSERT INTO media_creates(op,id,parent,name,version) VALUES (?,?,?,?,?)",
            params![op, item.id, parent_id, name, item.version],
        )?;
        // Keep the last server manifest as the base of the next delta.
        tx.execute("UPDATE listing_generation SET value=value+1", [])?;
        tx.execute("DELETE FROM snapshot", [])?;
        tx.commit()?;
        // If local bytes changed while creating or retrying, submit them as
        // an ordinary edit against the proven initial revision.
        self.save(&item.id, path, &item.version, Origin::Create(&op))
    }
    fn verified_base(
        &self,
        item: &Item,
        base: i64,
        previous: String,
        sent: &str,
    ) -> Result<(i64, String)> {
        if item.kind == "note" {
            let head: Head = self
                .client
                .get(format!("{}/files/{}/head?stamp=1", self.url, item.id))
                .bearer_auth(self.token)
                .send()?
                .error_for_status()?
                .json()?;
            ensure!(!head.deleted, Failure::Missing);
            ensure!(
                head.rev == base
                    || (head.rev > base && media::fingerprint(head.text.as_bytes())? == sent),
                Failure::Stale
            );
            return Ok((
                head.rev,
                if head.rev == base {
                    previous
                } else {
                    sent.into()
                },
            ));
        }
        let attachment = self.attachment(&item.id);
        let (revision, hash) = attachment
            .verify(base.try_into()?, &previous, sent)?
            .ok_or(Failure::Stale)?;
        Ok((revision.try_into()?, hash))
    }

    fn attachment(&self, id: &str) -> media::Attachment<'_> {
        media::Attachment {
            url: format!("{}/tree/media/{id}", self.url),
            token: self.token,
            client: self.client,
        }
    }

    fn base(&self, id: &str, version: &str) -> Result<(i64, String)> {
        let cached = || {
            self.db
                .query_row(
                    "SELECT revision,hash FROM bases WHERE id=? AND version=?",
                    params![id, version],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
        };
        if let Some(base) = cached()? {
            return Ok(base);
        }
        // A pre-existing zero-byte placeholder may never have triggered an
        // OS read. Prove its exact version before accepting the first edit.
        let item = self.item(id)?;
        ensure!(
            item.size == 0 && item.version == version && item.kind != "folder",
            Failure::Stale
        );
        let dir = tempfile::tempdir_in(self.cache)?;
        self.read(id, &dir.path().join("base"), Some(version))?;
        Ok(cached()?.ok_or(Failure::Stale)?)
    }

    fn save(&mut self, id: &str, path: &Path, version: &str, origin: Origin<'_>) -> Result<Value> {
        let mut item = self.item(id)?;
        ensure!(
            path.is_absolute() && path.symlink_metadata()?.is_file(),
            "Expected a regular file"
        );
        let text = if item.kind == "note" {
            Some(local_text(path)?)
        } else {
            None
        };
        let hash = match &text {
            Some(s) => media::fingerprint(s.as_bytes())?,
            None => media::fingerprint(media::open_regular(path)?)?,
        };
        let _lock = lock_state(&self.cache.join(format!("item-{id}")))?;
        let receipt: Option<(String, String)> = self
            .db
            .query_row(
                "SELECT hash,result FROM receipts WHERE id=? AND version=?",
                params![id, version],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let size = path.metadata()?.len();
        let (base, previous) = if let Some((sent, raw)) = receipt {
            match serde_json::from_str::<Save>(&raw)? {
                Save::Complete { item, merged, .. } if sent == hash => {
                    return Ok(json!({"item": item, "merged": merged}));
                }
                Save::Complete {
                    item: saved,
                    merged: false,
                    writer: Some(writer),
                } => {
                    // Explorer may save again before it can mark the placeholder
                    // in sync. Only advance this exact writer, never another
                    // reader of the same version or an unseen merge.
                    ensure!(
                        matches!(origin, Origin::Update(Some(next))
                        if writer.file == next.file && next.usn > writer.usn),
                        Failure::Stale
                    );
                    let basis = self.base(id, &saved.version)?;
                    ensure!(basis.1 == sent, Failure::Stale);
                    basis
                }
                Save::Complete { .. } => bail!(Failure::Stale),
                Save::Pending { base, previous } if sent == hash => (base, previous),
                Save::Pending { base, previous } => {
                    self.verified_base(&item, base, previous, &sent)?
                }
            }
        } else {
            let (base, previous) = self.base(id, version)?;
            if hash == previous {
                // Dirty metadata with unchanged bytes can safely be refreshed.
                if item.version != version {
                    return Ok(json!({"item": item, "merged": true}));
                }
                item.size = size;
                return Ok(json!({"item":item,"merged":false}));
            }
            (base, previous)
        };
        // An undo can have the same hash as the old base. Record the attempted
        // write first so a lost response cannot make that undo look clean.
        let pending = serde_json::to_string(&Save::Pending {
            base,
            previous: previous.clone(),
        })?;
        let recorded = self.db.execute(
            "INSERT OR REPLACE INTO receipts SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM listing WHERE id=?)",
            params![id, version, hash, pending, id],
        )?;
        ensure!(recorded == 1, Failure::Missing);
        // The OS retains dirty bytes until acknowledgement. Reconstruct the same
        // operation on a retry, even if we crashed after the server committed.
        let op = media::fingerprint(serde_json::to_vec(&(id, base, &hash))?.as_slice())?;
        let (revision, accepted) = if let Some(text) = text {
            let endpoint = format!("{}/files/{id}", self.url);
            let edit = Edit {
                op,
                base,
                text,
                action: "edit".into(),
                conflict: None,
            };
            let receipt: Receipt = self
                .client
                .post(format!("{endpoint}/operations"))
                .bearer_auth(self.token)
                .json(&edit)
                .send()?
                .error_for_status()?
                .json()?;
            if let Some(conflict) = receipt.conflict {
                bail!(Failure::Conflict(conflict))
            }
            let head: Head = self
                .client
                .get(format!("{endpoint}/history/{}?stamp=1", receipt.rev))
                .bearer_auth(self.token)
                .send()?
                .error_for_status()?
                .json()?;
            ensure!(!head.deleted, Failure::Missing);
            item.size = head.text.len() as u64;
            ensure!(head.rev == receipt.rev, "Unexpected revision");
            item.version = head
                .updated
                .unwrap_or_else(|| format!("saved-{}", head.rev));
            (head.rev, media::fingerprint(head.text.as_bytes())?)
        } else {
            let (revision, size) =
                self.attachment(id)
                    .upload(self.cache, path, &hash, base.try_into()?, &previous)?;
            item.version = revision.to_string();
            item.size = size;
            (revision.try_into()?, hash.clone())
        };
        let merged = hash != accepted;
        let writer = match origin {
            Origin::Create(_) => None,
            Origin::Update(writer) => writer,
        };
        let result = serde_json::to_string(&Save::Complete {
            item: item.clone(),
            merged,
            writer,
        })?;
        let tx = self.db.transaction()?;
        tx.execute(
            "INSERT OR REPLACE INTO bases VALUES (?,?,?,?)",
            params![id, item.version, revision, accepted],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO receipts VALUES (?,?,?,?)",
            params![id, version, hash, result],
        )?;
        let changed = tx.execute(
            "UPDATE listing SET item=? WHERE id=?",
            params![serde_json::to_string(&item)?, id],
        )?;
        ensure!(changed == 1, Failure::Missing);
        if let Origin::Create(op) = origin {
            let advanced = tx.execute(
                "UPDATE media_creates SET version=? WHERE op=? AND id=? AND version=?",
                params![item.version, op, id, version],
            )?;
            ensure!(advanced == 1, Failure::Stale);
        }
        // Keep the last server manifest as the base of the next delta.
        tx.execute("UPDATE listing_generation SET value=value+1", [])?;
        tx.execute("DELETE FROM snapshot", [])?;
        tx.commit()?;
        Ok(json!({"item":item,"merged":merged}))
    }
}

fn call(cache: &Path, url: &str, raw: &str) -> Result<Value> {
    let req: Request = serde_json::from_str(raw)?;
    let mut provider = Provider::new(cache, url, &req.token)?;
    match req.action {
        Action::List => provider.list(),
        Action::Cached => provider
            .cached_listing(Provider::generation(&provider.db)?, true)?
            .context("Drive listing changed"),
        Action::Create {
            id,
            parent,
            name,
            path,
        } => provider.create(&id, &parent, &name, &path),
        Action::Read { id, path, version } => provider.read(&id, &path, version.as_deref()),
        Action::Write {
            id,
            path,
            version,
            writer,
        } => provider.save(&id, &path, &version, Origin::Update(writer)),
    }
}

pub fn stream(cache: &Path) -> Result<()> {
    let url = env::var("CLASSY_TREE_URL")?;
    let mut output = std::io::stdout().lock();
    for line in std::io::stdin().lines() {
        let value = match call(cache, &url, &line?) {
            Ok(value) => value,
            Err(e) if e.is::<media::Rejected>() => json!({"rejected":e.to_string()}),
            Err(e) => json!({"code":error_code(&e)}),
        };
        writeln!(output, "{value}")?;
        output.flush()?;
    }
    Ok(())
}

pub fn cli(cache: &Path) -> Result<()> {
    let mut raw = String::new();
    std::io::stdin().read_line(&mut raw)?;
    let value = match call(cache, &env::var("CLASSY_TREE_URL")?, &raw) {
        Ok(value) => value,
        Err(e) if e.is::<media::Rejected>() => json!({"rejected":e.to_string()}),
        Err(e) => return Err(e),
    };
    writeln!(std::io::stdout(), "{value}")?;
    Ok(())
}

/// # Safety
/// All arguments must be NUL-terminated UTF-8 strings valid for this call.
/// Own the returned string until releasing it exactly once with classy_free.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn classy_provider(
    cache: *const c_char,
    url: *const c_char,
    json: *const c_char,
) -> *mut c_char {
    let response = std::panic::catch_unwind(|| -> Result<Value> {
        ensure!(
            !cache.is_null() && !url.is_null() && !json.is_null(),
            "Null request"
        );
        unsafe {
            call(
                Path::new(CStr::from_ptr(cache).to_str()?),
                CStr::from_ptr(url).to_str()?,
                CStr::from_ptr(json).to_str()?,
            )
        }
    });
    let value = match response {
        Ok(Ok(v)) => v,
        Ok(Err(e)) => json!({"error":e.to_string(),"code":error_code(&e)}),
        Err(_) => json!({"error":"Drive request failed","code":"invalid"}),
    };
    CString::new(value.to_string())
        .unwrap_or_default()
        .into_raw()
}

/// # Safety
/// Pass only a pointer returned by classy_provider, at most once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn classy_free(response: *mut c_char) {
    if !response.is_null() {
        drop(unsafe { CString::from_raw(response) });
    }
}

#[cfg(test)]
mod tests;
