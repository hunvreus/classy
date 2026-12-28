mod create;
use crate::tree::{Item, changed, component, index};
use anyhow::{Context, Result, ensure};
use cloud_filter::{
    error::{CResult, CloudErrorKind},
    ext::FileExt,
    filter::{Request, StateWatchEvent, SyncFilter, info, ticket},
    metadata::Metadata,
    placeholder::{PinOptions, PinState, Placeholder, UpdateOptions},
    placeholder_create_info::PlaceholderCreateInfo,
    root::{HydrationType, PopulationType, SecurityId, Session, SyncRootIdBuilder, SyncRootInfo},
    utility::WriteAt,
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    env,
    fs::{self, File},
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    ops::Range,
    os::windows::{fs::OpenOptionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, SyncSender},
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Debug)]
enum Access {
    Ended,
    Paused,
}
impl std::fmt::Display for Access {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Ended => "Drive access ended. Check the folder and reconnect the device.",
            Self::Paused => {
                "Drive refresh failed. Workspace access is restricted. Retrying in 30 seconds."
            }
        })
    }
}
impl std::error::Error for Access {}

// One helper per provider thread keeps hydration independent of uploads.
struct Helper {
    child: std::process::Child,
    requests: SyncSender<Value>,
    replies: mpsc::Receiver<Value>,
}
impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Engine {
    cache: PathBuf,
    endpoint: String,
    token: String,
}
struct Watch {
    child: std::process::Child,
    changed: Arc<AtomicBool>,
    closed: Arc<AtomicBool>,
}

impl Drop for Watch {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        let _ = self.child.wait();
    }
}

impl Engine {
    fn watch(&self, wake: SyncSender<()>) -> Result<Watch> {
        let child = Command::new(env::current_exe()?.with_file_name("classy-sync.exe"))
            .arg(&self.cache)
            .arg("--signals")
            .creation_flags(0x08000000)
            .env("CLASSY_TREE_URL", &self.endpoint)
            .env_remove("CLASSY_TOKEN")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let changed = Arc::new(AtomicBool::new(false));
        let closed = Arc::new(AtomicBool::new(false));
        let mut watch = Watch {
            closed: closed.clone(),
            child,
            changed: changed.clone(),
        };
        writeln!(
            watch.child.stdin.as_mut().context("Missing stdin")?,
            "{}",
            self.token
        )?;
        let output = watch.child.stdout.take().context("Missing stdout")?;
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                if line == "sync" {
                    changed.store(true, Ordering::Release);
                    let _ = wake.try_send(());
                }
            }
            closed.store(true, Ordering::Release);
            let _ = wake.try_send(());
        });
        Ok(watch)
    }

    fn helper(&self) -> Result<Helper> {
        let mut child = Command::new(env::current_exe()?.with_file_name("classy-sync.exe"))
            .arg(&self.cache)
            .arg("--provider-stream")
            .env_remove("CLASSY_TOKEN")
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .env("CLASSY_TREE_URL", &self.endpoint)
            .stdin(Stdio::piped())
            .stderr(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()?;
        let mut input = child.stdin.take().context("Missing stdin")?;
        let mut output = BufReader::new(child.stdout.take().context("Missing stdout")?);
        let (requests, rx) = mpsc::sync_channel::<Value>(1);
        let (tx, replies) = mpsc::sync_channel(1);
        thread::spawn(move || -> Result<()> {
            for payload in rx {
                writeln!(input, "{payload}")?;
                let mut line = String::new();
                output.read_line(&mut line)?;
                tx.send(serde_json::from_str(&line)?)?;
            }
            Ok(())
        });
        Ok(Helper {
            child,
            requests,
            replies,
        })
    }

    fn call(&self, mut payload: Value) -> Result<Value> {
        thread_local! {
            static HELPER: std::cell::RefCell<Option<Helper>> = const { std::cell::RefCell::new(None) };
        }
        payload["token"] = json!(self.token);
        let list = payload["op"] == "list";
        let create = payload["op"] == "create";
        let timeout = Duration::from_secs(if list { 90 } else { 690 });
        let response = HELPER.with_borrow_mut(|slot| -> Result<Value> {
            if slot.is_none() {
                *slot = Some(self.helper()?);
            }
            let helper = slot.as_ref().unwrap();
            if helper.requests.send(payload).is_ok()
                && let Ok(value) = helper.replies.recv_timeout(timeout)
            {
                return Ok(value);
            }
            *slot = None;
            anyhow::bail!("Drive helper stopped or timed out")
        })?;
        if let Some(code) = response["code"].as_str() {
            if list {
                match code {
                    "auth" | "missing" => anyhow::bail!(Access::Ended),
                    "paused" => anyhow::bail!(Access::Paused),
                    _ => {}
                }
            }
            if create {
                anyhow::bail!(
                    "New file pending. Check for a name conflict, write access or a lost connection."
                );
            }
            anyhow::bail!("Drive request failed ({code})");
        }
        if let Some(reason) = response["rejected"].as_str() {
            anyhow::bail!("{reason}");
        }
        Ok(response)
    }
    fn list(&self, root: &Path, skipped: &mut usize) -> Result<(BTreeMap<PathBuf, Item>, bool)> {
        let mut listing = self.call(json!({"op":"list"}))?;
        let items: Vec<Item> = serde_json::from_value(listing["items"].take())?;
        let total = items.len();
        let paths = index(root, items)?;
        let count = total - paths.len();
        if *skipped != count && count != 0 {
            eprintln!("Skipped {count} entries under unsupported or conflicting Windows names.");
        }
        *skipped = count;
        Ok((paths, listing["offline"] == true))
    }
    fn download(&self, job: &Fetch) -> Result<()> {
        let dir = tempfile::tempdir_in(&self.cache)?;
        let path = dir.path().join("bytes");
        let reply = self
            .call(json!({"op":"read","id":job.item.id,"version":job.item.version,"path":path}))?;
        ensure!(
            reply["item"]["version"] == job.item.version && reply["item"]["size"] == job.item.size,
            "Refresh required"
        );
        let mut file = File::open(path)?;
        let mut offset = job.range.start;
        file.seek(SeekFrom::Start(offset))?;
        let mut buf = vec![0; 256 * 1024];
        while offset < job.range.end {
            let n = (job.range.end - offset).min(buf.len() as u64) as usize;
            file.read_exact(&mut buf[..n])?;
            job.ticket.write_at(&buf[..n], offset)?;
            offset += n as u64;
        }
        Ok(())
    }
}

#[derive(serde::Deserialize, serde::Serialize)]
struct Identity {
    id: String,
    version: String,
    size: u64,
    #[serde(default)]
    auto_pin: bool,
}
struct Fetch {
    item: Identity,
    range: Range<u64>,
    ticket: ticket::FetchData,
}
struct Provider {
    fetch: Arc<Mutex<Option<SyncSender<Fetch>>>>,
    events: SyncSender<StateWatchEvent>,
    overflow: Arc<AtomicBool>,
    wake: SyncSender<()>,
}
impl SyncFilter for Provider {
    fn fetch_data(
        &self,
        request: Request,
        ticket: ticket::FetchData,
        info: info::FetchData,
    ) -> CResult<()> {
        let item: Identity = serde_json::from_slice(request.file_blob())
            .map_err(|_| CloudErrorKind::Unsuccessful)?;
        self.fetch
            .lock()
            .unwrap()
            .as_ref()
            .ok_or(CloudErrorKind::Unsuccessful)?
            .try_send(Fetch {
                item,
                range: info.required_file_range(),
                ticket,
            })
            .map_err(|_| CloudErrorKind::Unsuccessful)
    }
    fn state_changed(&self, event: StateWatchEvent) {
        if self.events.try_send(event).is_err() {
            self.overflow.store(true, Ordering::Release);
        }
        let _ = self.wake.try_send(());
    }
    fn dehydrate(&self, _: Request, ticket: ticket::Dehydrate, _: info::Dehydrate) -> CResult<()> {
        ticket.pass().map_err(|_| CloudErrorKind::Unsuccessful)
    }
}

fn blob(item: &Item, auto_pin: bool) -> Result<Vec<u8>> {
    let bytes = serde_json::to_vec(&Identity {
        id: item.id.clone(),
        version: item.version.clone(),
        size: item.size,
        auto_pin,
    })?;
    ensure!(bytes.len() <= 4096, "Unsupported file identity");
    Ok(bytes)
}

fn verified_path(root: &Path, path: &Path) -> Result<()> {
    let actual = path.canonicalize()?;
    let expected = root.canonicalize()?.join(path.strip_prefix(root)?);
    ensure!(actual == expected, "Drive path redirected");
    Ok(())
}

fn refresh_bytes(path: &Path, item: &Item, auto_pin: bool, usn: Option<&mut i64>) -> Result<()> {
    let mut file = Placeholder::options()
        .write_access()
        .exclusive()
        .open(path)?;
    let info = file.info()?.context("Placeholder replaced")?;
    if usn.is_none() {
        let previous: Identity = serde_json::from_slice(info.blob())?;
        ensure!(previous.id == item.id, "Unexpected identity");
    }
    let bytes = blob(item, auto_pin)?;
    let mut options = UpdateOptions::default()
        .blob(&bytes)
        .metadata(Metadata::file().size(item.size))
        .mark_in_sync()
        .dehydrate();
    if usn.is_none() {
        options = options.update_if_in_sync();
    }
    if info.pin_state() == PinState::Pinned {
        if let Some(previous_usn) = usn {
            // Pin changes can advance the USN. Validate the snapshot first,
            // keeping this exclusive handle until the refresh is complete.
            file.update(
                UpdateOptions::default()
                    .blob(info.blob())
                    .mark_not_in_sync(),
                previous_usn,
            )?;
        }
        file.mark_pin(PinState::Unspecified, PinOptions::default())?;
        let result = file.update(options, None).map(|_| ());
        file.mark_pin(PinState::Pinned, PinOptions::default())?;
        result?;
    } else {
        file.update(options, usn)?;
    }
    Ok(())
}

// Empty files have no ranges for Cloud Files to hydrate. Capture the
// acknowledged base before exposing a new clean version to local writers.
fn prepare_empty(engine: &Engine, item: &Item) -> Result<()> {
    if item.kind != "folder" && item.size == 0 {
        let dir = tempfile::tempdir_in(&engine.cache)?;
        let reply = engine.call(json!({
            "op":"read", "id":item.id, "version":item.version,
            "path":dir.path().join("base"),
        }))?;
        ensure!(reply["item"]["size"] == 0, "Empty base changed");
    }
    Ok(())
}

fn reconcile(
    engine: &Engine,
    root: &Path,
    path: &Path,
    item: &mut Item,
    offline: bool,
) -> Result<()> {
    let directory = item.kind == "folder";
    if !path.try_exists()? {
        let parent = path.parent().context("Missing folder")?;
        verified_path(root, parent)?;
        prepare_empty(engine, item)?;
        let meta = if directory {
            Metadata::directory()
        } else {
            Metadata::file().size(item.size)
        };
        PlaceholderCreateInfo::new(path.file_name().context("Missing name")?)
            .metadata(meta)
            .blob(blob(item, false)?)
            .mark_in_sync()
            .create(parent)?;
    }
    verified_path(root, path)?;
    let mut file = Placeholder::options().write_access().open(path)?;
    let info = file.info()?.context("Untracked local file retained")?;
    let intent = serde_json::from_slice::<create::Intent>(info.blob()).ok();
    let previous = if intent.is_none() {
        let previous: Identity = serde_json::from_slice(info.blob())?;
        ensure!(previous.id == item.id, "Local name occupied");
        Some(previous)
    } else {
        None
    };
    if directory {
        ensure!(intent.is_none(), "New file conflicts with a remote folder");
        return Ok(());
    }
    let pinned = info.pin_state() == PinState::Pinned;
    let auto_pin = previous.as_ref().is_some_and(|identity| identity.auto_pin);
    if intent.is_some() || !info.is_in_sync() {
        // A snapshot lets the editor keep writing during the request. USN protects
        // the subsequent in-sync transition if another save wins the race.
        drop(file);
        let mut input = File::options().read(true).share_mode(1).open(path)?;
        let current = Placeholder::from(input.try_clone()?)
            .info()?
            .context("Placeholder replaced")?;
        ensure!(
            current.file_id() == info.file_id() && current.blob() == info.blob(),
            "Placeholder replaced"
        );
        ensure!(
            item.kind != "note" || input.metadata()?.len() <= 512000,
            "Note too large"
        );
        let mut usn = input.usn()?;
        ensure!(usn != 0, "Missing file change number");
        let mut snapshot = tempfile::NamedTempFile::new_in(&engine.cache)?;
        std::io::copy(&mut input, &mut snapshot)?;
        drop(input);
        let request = if let Some(intent) = &intent {
            intent.request(item, snapshot.path())?
        } else {
            json!({
                "op":"write", "id":item.id, "path":snapshot.path(),
                "version":previous.as_ref().context("Missing base")?.version,
                "writer":{"file":current.file_id(), "usn":usn}
            })
        };
        let response = engine.call(request)?;
        let written: Item = serde_json::from_value(response["item"].clone())?;
        if intent.is_some() {
            ensure!(
                crate::tree::creation_matches(item, &written),
                "A different item occupies this name. Back up your local file and resolve the collision in Classy."
            );
        } else {
            ensure!(written.id == item.id, "Unexpected write identity");
        }
        *item = written;
        if response["merged"] == true {
            refresh_bytes(path, item, auto_pin, Some(&mut usn))?;
        } else {
            file = Placeholder::options()
                .write_access()
                .exclusive()
                .open(path)?;
            file.update(
                UpdateOptions::default()
                    .blob(&blob(item, auto_pin)?)
                    .mark_in_sync(),
                &mut usn,
            )?;
            drop(file);
        }
        file = Placeholder::options().write_access().open(path)?;
    } else if previous.is_some_and(|p| p.version != item.version) {
        drop(file);
        prepare_empty(engine, item)?;
        refresh_bytes(path, item, auto_pin, None)?;
        file = Placeholder::options().write_access().open(path)?;
    }
    // Persist ownership in the placeholder. Returning to on-demand must preserve
    // explicit Explorer pins, including across a pause or a restart.
    let policy_pin = offline && (!pinned || auto_pin);
    if policy_pin != auto_pin {
        file.update(
            UpdateOptions::default()
                .blob(&blob(item, policy_pin)?)
                .update_if_in_sync(),
            None,
        )?;
        if !policy_pin && pinned {
            file.mark_pin(PinState::Unspecified, PinOptions::default())?;
        }
    }
    if offline || (pinned && !auto_pin) {
        if file
            .info()?
            .is_some_and(|i| i.pin_state() != PinState::Pinned)
        {
            file.mark_pin(PinState::Pinned, PinOptions::default())?;
        }
        if item.size > 0 && file.state()?.is_some_and(|s| s.partial()) {
            file.hydrate(..)?;
        }
    } else if info.pin_state() == PinState::Unpinned
        && info.on_disk_data_size() > 0
        && info.is_in_sync()
    {
        drop(file);
        // "Free up space" only applies to a clean placeholder.
        refresh_bytes(path, item, auto_pin, None)?;
    }
    Ok(())
}

fn case_index(paths: &BTreeMap<PathBuf, Item>) -> HashMap<String, PathBuf> {
    paths
        .keys()
        .map(|path| (path.to_string_lossy().to_uppercase(), path.clone()))
        .collect()
}

// A closing tray or Editor can drop its pipes before active transfers drain.
// A missed status line must not skip provider cleanup.
fn progress(message: impl std::fmt::Display) {
    let mut output = std::io::stdout().lock();
    let _ = writeln!(output, "{message}");
    let _ = output.flush();
}

fn warning(message: impl std::fmt::Display) {
    let _ = writeln!(std::io::stderr(), "{message}");
}

pub fn run() -> Result<()> {
    let mut args: Vec<_> = env::args().skip(1).collect();
    let editor = args.last().is_some_and(|v| v == "--editor");
    let tray = editor || args.last().is_some_and(|v| v == "--tray");
    if tray {
        args.pop();
    }
    ensure!(
        args.len() == 2
            || args.len() == 3 && matches!(args[2].as_str(), "--offline" | "--disconnect"),
        "Usage: classy-drive <origin> <device-label> [--offline | --disconnect]"
    );
    let origin = crate::tree::origin(&args[0])?;
    let label = &args[1];
    ensure!(
        component(label)
            && label.len() <= 40
            && label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-'),
        "Use ASCII letters, numbers or dashes"
    );
    let disconnect = args.get(2).is_some_and(|v| v == "--disconnect");
    let root = if editor {
        ensure!(
            label.len() == 32 && label.bytes().all(|b| b.is_ascii_hexdigit()),
            "Invalid Editor connection"
        );
        let folder =
            PathBuf::from(env::var_os("CLASSY_EDITOR_FOLDER").context("Missing workspace folder")?);
        ensure!(
            folder.is_absolute() && folder.file_name().is_some(),
            "Invalid workspace folder"
        );
        folder
    } else {
        PathBuf::from(env::var_os("USERPROFILE").context("Missing user profile")?)
            .join(format!("Classy-{label}"))
    };
    let app_data =
        PathBuf::from(env::var_os("LOCALAPPDATA").context("Missing app data")?).join("Classy");
    let cache = if editor {
        app_data.join("Editor").join(label)
    } else {
        app_data.join(label)
    };
    fs::create_dir_all(&cache)?;
    let _lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .share_mode(0)
        .open(cache.join("provider.lock"))
        .context("Cannot lock the device cache")?;
    let id = SyncRootIdBuilder::new(if editor { "ClassyEditor" } else { "Classy" })
        .user_security_id(SecurityId::current_user()?)
        .account_name(label)
        .build();
    let registered = id.is_registered()?;
    if editor && disconnect && !registered {
        return Ok(());
    }
    if !editor {
        fs::create_dir_all(&root)?;
    }
    ensure!(
        root.canonicalize()?
            == root
                .parent()
                .context("Missing profile")?
                .canonicalize()?
                .join(root.file_name().unwrap()),
        "Drive root redirected"
    );
    let endpoint = format!("{origin}/api/sync");
    let credential = || keyring::Entry::new("Classy Drive", label);
    if registered {
        ensure!(
            id.info()?.path() == root && id.info()?.blob() == endpoint.as_bytes(),
            "Unexpected registration"
        );
    } else {
        ensure!(root.read_dir()?.next().is_none(), "Choose a new label");
    }
    if disconnect {
        if editor {
            // Editor confirms this in trusted UI and owns the device credential.
            id.unregister()?;
            return Ok(());
        }
        ensure!(registered, "Device not registered");
        eprintln!(
            "Windows may remove placeholders. Back up unsaved work first. Type the device label to disconnect."
        );
        let mut answer = String::new();
        std::io::stdin().read_line(&mut answer)?;
        ensure!(answer.trim() == label, "Cancelled");
        id.unregister()?;
        match credential()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => return Ok(()),
            Err(e) => return Err(e.into()),
        }
    }
    let token = if registered && !editor {
        credential()?.get_password()?
    } else if tray {
        if !editor {
            writeln!(std::io::stdout(), "pair")?;
            std::io::stdout().flush()?;
        }
        let mut input = String::new();
        std::io::stdin().read_line(&mut input)?;
        ensure!(
            input.trim().starts_with("clsy_sync_"),
            "Drive setup cancelled or invalid token"
        );
        input.trim().to_owned()
    } else {
        rpassword::prompt_password("Device token: ")?
    };
    let engine = Arc::new(Engine {
        cache,
        endpoint,
        token,
    });
    let mut skipped = 0;
    let (mut paths, mut retrying, mut paused) = match engine.list(&root, &mut skipped) {
        Ok((paths, cached)) => (paths, cached, false),
        Err(error)
            if registered && matches!(error.downcast_ref::<Access>(), Some(Access::Paused)) =>
        {
            (BTreeMap::new(), true, true)
        }
        Err(error) => return Err(error),
    };
    if !registered {
        let title = if editor {
            format!("Classy – {}", root.file_name().unwrap().to_string_lossy())
        } else {
            "Classy Drive".to_owned()
        };
        id.register(
            SyncRootInfo::default()
                .with_display_name(&title)
                .with_icon("%SystemRoot%\\System32\\shell32.dll,3")
                .with_version(env!("CARGO_PKG_VERSION"))
                .with_blob(engine.endpoint.as_bytes())
                .with_allow_hardlinks(false)
                .with_hydration_type(HydrationType::Full)
                .with_population_type(PopulationType::AlwaysFull)
                .with_path(&root)?,
        )?;
        if !editor
            && let Err(err) = credential().and_then(|entry| entry.set_password(&engine.token))
        {
            id.unregister()?;
            return Err(err.into());
        }
    }
    let (fetch, rx) = mpsc::sync_channel::<Fetch>(32);
    let fetch = Arc::new(Mutex::new(Some(fetch)));
    let (events, changes) = mpsc::sync_channel(256);
    let overflow = Arc::new(AtomicBool::new(false));
    let rx = Arc::new(Mutex::new(rx));
    let closing = Arc::new(AtomicBool::new(false));
    let workers = [0, 1].map(|_| {
        let closing = closing.clone();
        let reader = engine.clone();
        let rx = rx.clone();
        thread::spawn(move || {
            loop {
                let job = rx.lock().unwrap().recv();
                let Ok(job) = job else { break };
                let _ = job.ticket.report_progress(job.item.size, 0);
                if closing.load(Ordering::Acquire) || reader.download(&job).is_err() {
                    let _ = job.ticket.fail(CloudErrorKind::Unsuccessful);
                }
            }
        })
    });
    let (wake, notifications) = mpsc::sync_channel(1);
    let connection = Session::new().connect(
        &root,
        Provider {
            fetch: fetch.clone(),
            events,
            overflow: overflow.clone(),
            wake: wake.clone(),
        },
    )?;
    let (stop, exit) = mpsc::sync_channel(1);
    let retry = Arc::new(AtomicBool::new(false));
    let owner = wake.clone();
    let offline = Arc::new(AtomicBool::new(args.len() == 3));
    if tray {
        let policy = offline.clone();
        let retry = retry.clone();
        // The supervising app owns stdin. EOF also stops the provider if the app exits.
        thread::spawn(move || {
            loop {
                let mut command = String::new();
                if std::io::stdin().read_line(&mut command).is_err() {
                    break;
                }
                match command.trim() {
                    "retry" => retry.store(true, Ordering::Release),
                    "offline" if editor => policy.store(true, Ordering::Release),
                    "onDemand" if editor => policy.store(false, Ordering::Release),
                    _ => break,
                }
                let _ = owner.try_send(());
            }
            let _ = stop.try_send(());
            let _ = owner.try_send(());
        });
    } else {
        ctrlc::set_handler(move || {
            let _ = stop.try_send(());
            let _ = owner.try_send(());
        })?;
    }
    if paused {
        warning(Access::Paused);
    } else if editor && retrying {
        progress("Drive offline");
    } else {
        progress(format_args!("Classy Drive connected at {}", root.display()));
    }

    let mut watch = engine.watch(wake.clone()).ok();
    let mut refresh = Instant::now();
    let mut aliases = case_index(&paths);
    let mut dirty = paths
        .keys()
        .cloned()
        .collect::<std::collections::BTreeSet<_>>();
    create::discover(&root, &paths, &mut dirty)?;
    let mut pending = std::collections::BTreeSet::new();
    let mut issues = std::collections::BTreeMap::<PathBuf, String>::new();
    let mut untracked = std::collections::BTreeSet::new();
    let mut denied = false;
    let mut keep = offline.load(Ordering::Acquire);
    'active: while exit.try_recv().is_err() {
        let next = offline.load(Ordering::Acquire);
        if next != keep {
            keep = next;
            dirty.extend(paths.keys().cloned());
        }
        let requested = retry.swap(false, Ordering::AcqRel);
        if requested {
            dirty.append(&mut pending);
        }
        let notified = watch
            .as_ref()
            .is_some_and(|w| w.changed.swap(false, Ordering::AcqRel));
        let running = match watch.as_mut().map(|w| {
            if w.closed.load(Ordering::Acquire) {
                drop(w.child.stdin.take());
                w.child.wait().map(Some)
            } else {
                w.child.try_wait()
            }
        }) {
            Some(Ok(None)) => true,
            Some(Ok(Some(status))) if status.code() == Some(77) => {
                denied = true;
                break;
            }
            _ => false,
        };
        let interval = |retrying: bool, pending: bool| {
            Duration::from_secs(if running && !retrying && !pending {
                900
            } else {
                30
            })
        };
        if requested || notified || refresh.elapsed() >= interval(retrying, !pending.is_empty()) {
            if !running {
                watch = engine.watch(wake.clone()).ok();
            }
            match engine.list(&root, &mut skipped) {
                Ok((next, cached)) => {
                    if editor && cached {
                        progress("Drive offline");
                    } else if tray && retrying && !cached {
                        progress("refreshed");
                    }
                    retrying = cached;
                    paused = false;
                    if paths
                        .iter()
                        .any(|(path, item)| !item.version.is_empty() && !next.contains_key(path))
                    {
                        warning(
                            "Remote entries removed or moved. Check retained local copies before editing.",
                        );
                    }
                    dirty.extend(changed(&paths, &next));
                    dirty.append(&mut pending);
                    aliases = case_index(&next);
                    paths = next;
                }
                Err(error) => {
                    retrying = true;
                    match error.downcast_ref::<Access>() {
                        Some(Access::Ended) => {
                            denied = true;
                            break;
                        }
                        Some(Access::Paused) => {
                            paused = true;
                            warning(Access::Paused);
                        }
                        None => warning(
                            "Drive refresh failed. Check connectivity and device access. Retrying in 30 seconds.",
                        ),
                    }
                }
            }
            refresh = Instant::now();
        }
        if overflow.swap(false, Ordering::AcqRel) {
            dirty.extend(paths.keys().cloned());
            create::discover(&root, &paths, &mut dirty)?;
        }
        // Keep collecting changes, but leave dirty files untouched until the
        // workspace allows an authorized refresh again.
        for _ in 0..128 {
            if paused {
                break;
            }
            if exit.try_recv().is_ok() {
                break 'active;
            }
            let Some(path) = dirty.pop_first() else { break };
            let path = if paths.contains_key(&path) {
                path
            } else {
                // Watchers can report a different case from the projected name.
                let key = path.to_string_lossy().to_uppercase();
                aliases.get(&key).cloned().unwrap_or(path)
            };
            if issues.contains_key(&path) && matches!(path.try_exists(), Ok(false)) {
                issues.remove(&path);
                pending.remove(&path);
                if tray {
                    progress(format_args!("resolved\t{}", path.display()));
                }
                if paths.get(&path).is_some_and(|i| i.version.is_empty()) {
                    paths.remove(&path);
                }
                continue;
            }
            if !paths.contains_key(&path)
                && path.is_file()
                && crate::tree::upload_name(&path).is_some()
            {
                match create::start(&root, &path, &paths) {
                    Ok(item) => {
                        aliases.insert(path.to_string_lossy().to_uppercase(), path.clone());
                        paths.insert(path.clone(), item);
                    }
                    Err(e) => {
                        let reason = e.to_string().replace(['\t', '\r', '\n'], " ");
                        if issues.get(&path) != Some(&reason) {
                            if tray {
                                progress(format_args!("issue\t{}\t{reason}", path.display()));
                            } else {
                                warning(format_args!("{}: {reason}", path.display()));
                            }
                            issues.insert(path.clone(), reason);
                        }
                        pending.insert(path);
                        continue;
                    }
                }
            }
            if let Some(item) = paths.get_mut(&path) {
                match reconcile(&engine, &root, &path, item, keep) {
                    Err(e) => {
                        let reason = e.to_string().replace(['\t', '\r', '\n'], " ");
                        if issues.get(&path) != Some(&reason) {
                            if tray {
                                progress(format_args!("issue\t{}\t{reason}", path.display()));
                            } else {
                                warning(format_args!("{}: {reason}", path.display()));
                            }
                            issues.insert(path.clone(), reason);
                        }
                        pending.insert(path);
                    }
                    Ok(()) => {
                        pending.remove(&path);
                        if issues.remove(&path).is_some() && tray {
                            progress(format_args!("resolved\t{}", path.display()));
                        }
                    }
                }
            } else if path.is_file()
                && verified_path(&root, &path).is_ok()
                && untracked.insert(path)
            {
                warning(
                    "Untracked local file retained. New, moved or removed entries cannot upload.",
                );
            }
        }
        if paused || dirty.is_empty() {
            let delay = interval(retrying, !pending.is_empty()).saturating_sub(refresh.elapsed());
            let _ = notifications.recv_timeout(delay);
        }
        for event in changes.try_iter() {
            match event {
                StateWatchEvent::Changed(entries) => dirty.extend(entries),
                StateWatchEvent::Stopped(e) => return Err(e.into()),
            }
        }
    }
    // Finish active transfers but fail queued hydration requests promptly on pause.
    closing.store(true, Ordering::Release);
    fetch.lock().unwrap().take();
    for worker in workers {
        worker
            .join()
            .map_err(|_| anyhow::anyhow!("Drive download worker stopped"))?;
    }
    drop(connection);
    ensure!(
        !denied,
        "Drive access ended. Check the folder and reconnect the device."
    );
    Ok(())
}
