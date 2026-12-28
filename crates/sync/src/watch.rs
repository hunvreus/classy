use super::*;
use notify::{Event, EventKind, RecursiveMode, Watcher};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::mpsc::{SyncSender, sync_channel};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::thread;
use tungstenite::{HandshakeError, Message, client::IntoClientRequest, client_tls_with_config};

fn relevant(root: &Path, event: &Event) -> bool {
    !matches!(event.kind, EventKind::Access(_))
        && (event.need_rescan()
            || event.paths.is_empty()
            || event.paths.iter().any(|path| {
                path.strip_prefix(root).is_ok_and(|relative| {
                    !relative
                        .components()
                        .any(|part| part.as_os_str().as_encoded_bytes().starts_with(b"."))
                })
            }))
}

fn subscribe(url: &str, token: &str, tx: &SyncSender<()>, connected: &AtomicBool) -> Result<()> {
    subscribe_with_timeout(url, token, tx, connected, Duration::from_secs(10))
}

fn subscribe_with_timeout(
    url: &str,
    token: &str,
    tx: &SyncSender<()>,
    connected: &AtomicBool,
    timeout: Duration,
) -> Result<()> {
    let mut endpoint = reqwest::Url::parse(&format!("{url}/watch"))?;
    endpoint
        .set_scheme(if endpoint.scheme() == "https" {
            "wss"
        } else {
            "ws"
        })
        .map_err(|_| anyhow::anyhow!("Bad sync URL"))?;
    let mut request = endpoint.as_str().into_client_request()?;
    request
        .headers_mut()
        .insert("Authorization", format!("Bearer {token}").parse()?);
    let config = tungstenite::protocol::WebSocketConfig::default().max_message_size(Some(1024));
    // Bound the upgrade itself, including TLS. A proxy can accept TCP and never reply.
    let host = endpoint
        .host_str()
        .context("Missing sync host")?
        .trim_matches(['[', ']']);
    let port = endpoint
        .port_or_known_default()
        .context("Missing sync port")?;
    let mut tcp = None;
    let mut failure = None;
    for address in (host, port).to_socket_addrs()? {
        match TcpStream::connect_timeout(&address, timeout) {
            Ok(stream) => {
                tcp = Some(stream);
                break;
            }
            Err(e) => failure = Some(e),
        }
    }
    let tcp =
        tcp.ok_or_else(|| failure.unwrap_or_else(|| std::io::Error::other("No sync address")))?;
    tcp.set_read_timeout(Some(timeout))?;
    tcp.set_write_timeout(Some(timeout))?;
    let (mut socket, _) =
        client_tls_with_config(request, tcp, Some(config), None).map_err(|err| match err {
            HandshakeError::Failure(e) => anyhow::Error::new(e),
            HandshakeError::Interrupted(_) => anyhow::anyhow!("Drive handshake interrupted"),
        })?;
    let stream = match socket.get_ref() {
        tungstenite::stream::MaybeTlsStream::Plain(tcp) => tcp,
        tungstenite::stream::MaybeTlsStream::Rustls(tls) => &tls.sock,
        _ => bail!("Unsupported sync socket"),
    };
    stream.set_read_timeout(Some(Duration::from_secs(45)))?;
    stream.set_write_timeout(Some(Duration::from_secs(10)))?;
    let mut ping = false;
    loop {
        let frame = match socket.read() {
            Err(tungstenite::Error::Io(e))
                if !ping
                    && matches!(
                        e.kind(),
                        std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
                    ) =>
            {
                socket.send(Message::Ping(Default::default()))?;
                ping = true;
                continue;
            }
            other => other?,
        };
        ping = false;
        match frame {
            Message::Text(message) if message == "sync" => {
                connected.store(true, Ordering::Release);
                let _ = tx.try_send(());
            }
            Message::Close(_) => return Ok(()),
            _ => {}
        }
    }
}

pub(crate) fn interval(connected: &AtomicBool) -> Duration {
    Duration::from_secs(if connected.load(Ordering::Acquire) {
        900
    } else {
        30
    })
}

// A failed pass must recover even if the socket's next hint is delayed.
fn next_pass(connected: &AtomicBool, failures: u32) -> Duration {
    if failures == 0 {
        return interval(connected);
    }
    Duration::from_secs((1 << (failures - 1).min(5)).min(30))
}

fn access_denied(url: &str, token: &str, error: &anyhow::Error) -> bool {
    let Some(tungstenite::Error::Http(response)) = error.downcast_ref::<tungstenite::Error>()
    else {
        return false;
    };
    if !matches!(response.status().as_u16(), 401 | 403 | 404) {
        return false;
    }
    // Proxies and older servers can reject upgrades while HTTP still works.
    Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .and_then(|c| {
            c.get(format!("{url}/tree?check=access"))
                .bearer_auth(token)
                .send()
        })
        // A workspace can pause sync without revoking the device. Leave the
        // watcher running so the provider can retry its authorized listing.
        .is_ok_and(|r| matches!(r.status().as_u16(), 401 | 404))
}

pub(crate) fn listen(url: &str, token: &str, tx: SyncSender<()>, native: bool) -> Arc<AtomicBool> {
    let status = Arc::new(AtomicBool::new(false));
    let connected = status.clone();
    let (url, token) = (url.to_owned(), token.to_owned());
    thread::spawn(move || {
        let mut seconds = 1u64;
        loop {
            let start = std::time::Instant::now();
            let result = subscribe(&url, &token, &tx, &connected);
            if native && result.is_err_and(|e| access_denied(&url, &token, &e)) {
                // EX_NOPERM tells the parent to suspend automatic retries.
                std::process::exit(77);
            }
            if connected.swap(false, Ordering::AcqRel) {
                // A quick reconnect already sends a sync hint. Wake the
                // fallback loop only if that hint has not arrived.
                let fallback = tx.clone();
                let online = connected.clone();
                thread::spawn(move || {
                    thread::sleep(Duration::from_secs(2));
                    if !online.load(Ordering::Acquire) {
                        let _ = fallback.try_send(());
                    }
                });
                if start.elapsed() >= Duration::from_secs(30) {
                    seconds = 1
                }
            }
            let jitter = Uuid::new_v4().as_u128() as u64 % (seconds * 1000);
            thread::sleep(Duration::from_millis(jitter.max(100)));
            seconds = (seconds * 2).min(60);
        }
    });
    status
}

fn filesystem(root: &Path, tx: SyncSender<()>) -> Result<notify::RecommendedWatcher> {
    let watched = root.to_owned();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        if event.is_err() || event.as_ref().is_ok_and(|e| relevant(&watched, e)) {
            let _ = tx.try_send(());
        }
    })?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    Ok(watcher)
}

// Collapse atomic saves and allow a busy folder to make progress.
fn wait(rx: &std::sync::mpsc::Receiver<()>, timeout: Duration) {
    if rx.recv_timeout(timeout).is_ok() {
        let started = std::time::Instant::now();
        while started.elapsed() < Duration::from_secs(2)
            && rx.recv_timeout(Duration::from_millis(150)).is_ok()
        {}
    }
}

// Native hosts keep ownership of pause, manual actions and error presentation.
// EOF ties this helper to its parent even if the host crashes.
pub fn signals(root: &Path, url: &str, token: &str, local: bool) -> Result<()> {
    let (tx, rx) = sync_channel(1);
    let _watcher = if local {
        Some(filesystem(&root.canonicalize()?, tx.clone())?)
    } else {
        None
    };
    let connected = listen(url, token, tx, true);
    thread::spawn(|| {
        let _ = std::io::stdin().read_line(&mut String::new());
        std::process::exit(0);
    });
    loop {
        wait(&rx, interval(&connected));
        writeln!(std::io::stdout(), "sync")?;
        std::io::stdout().flush()?;
    }
}

pub fn run(root: &Path, url: &str, token: &str, client: &Client) -> Result<()> {
    ensure!(
        ["CLASSY_PUBLISH", "CLASSY_RESOLVE", "CLASSY_RESTORE"]
            .iter()
            .all(|key| env::var_os(key).is_none()),
        "Use a single pass for manual actions"
    );
    let root = root.canonicalize()?;
    let identity = classy_fs::folder_id(&root)?;
    let state = root.join(".classy");
    let (tx, rx) = sync_channel(1);
    let stop = Arc::new(AtomicBool::new(false));
    let supervised = env::var_os("CLASSY_SUPERVISED").is_some();
    let (actions, recovery) = sync_channel::<Recovery>(1);
    if supervised {
        let stopped = stop.clone();
        let wake = tx.clone();
        thread::spawn(move || {
            // The parent holds the credential pipe open for the lifetime of the desktop app.
            for line in std::io::stdin().lines().map_while(Result::ok) {
                let Ok(action) = serde_json::from_str(&line) else {
                    break;
                };
                if actions.send(action).is_err() {
                    break;
                }
                let _ = wake.try_send(());
            }
            stopped.store(true, Ordering::Release);
            let _ = wake.try_send(());
        });
    }
    let _watcher = filesystem(&root, tx.clone())?;
    let connected = listen(url, token, tx, false);
    let mut bound = state.join("binding").exists();
    let mut failures = 0u32;
    loop {
        if stop.load(Ordering::Acquire) {
            return Ok(());
        }
        ensure!(
            classy_fs::folder_id(&root)? == identity
                && !state.is_symlink()
                && (!bound || state.join("binding").is_file()),
            "Sync root or binding missing"
        );
        // A receipt authorizes exactly one pass. Never replay it on a later save.
        let action = recovery.try_recv().unwrap_or_default();
        let mut retry = false;
        match tree::run(&root, &state, url, token, client, &action) {
            Ok(()) => {
                // The host may have closed its pipes while this pass was running.
                let _ = writeln!(std::io::stdout(), "synced");
            }
            Err(error) => {
                if error
                    .downcast_ref::<reqwest::Error>()
                    .and_then(|e| e.status())
                    .is_some_and(|s| matches!(s.as_u16(), 401 | 403 | 404))
                {
                    return Err(error);
                }
                retry = !needs_attention(&error);
                if supervised {
                    let review = error.downcast_ref::<Review>();
                    let _ = writeln!(
                        std::io::stdout(),
                        "{}",
                        serde_json::json!({"issue": review, "message":error.to_string()})
                    );
                } else {
                    eprintln!("{error}");
                }
            }
        }
        bound |= state.join("binding").exists();
        failures = if retry { failures.saturating_add(1) } else { 0 };
        wait(&rx, next_pass(&connected, failures));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transient_errors_retry_before_the_safety_interval_even_without_a_new_hint() {
        let connected = AtomicBool::new(true);
        assert_eq!(next_pass(&connected, 0).as_secs(), 900);
        assert_eq!(next_pass(&connected, 1).as_secs(), 1);
        assert_eq!(next_pass(&connected, 2).as_secs(), 2);
        assert_eq!(next_pass(&connected, u32::MAX).as_secs(), 30);
        connected.store(false, Ordering::Release);
        assert_eq!(next_pass(&connected, 1).as_secs(), 1);
        assert_eq!(next_pass(&connected, 0).as_secs(), 30);
    }

    #[test]
    fn review_waits_for_action_unless_other_files_need_retry() {
        let error = anyhow::Error::new(tree::Missing {
            path: "missing.md".into(),
            rev: 1,
        });
        assert!(needs_attention(&error));
        assert!(!needs_attention(&error.context(RetryPending)));
        assert!(needs_attention(
            &tree::media::Rejected("Unsupported").into()
        ));
        assert!(!needs_attention(&anyhow::anyhow!("transient")));
    }

    #[test]
    fn silent_upgrade_times_out() -> Result<()> {
        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        let url = format!("http://{}", listener.local_addr()?);
        let peer = thread::spawn(move || {
            let (socket, _) = listener.accept().unwrap();
            thread::park_timeout(Duration::from_secs(3));
            drop(socket);
        });
        let (tx, _) = sync_channel(1);
        let start = std::time::Instant::now();
        let result = subscribe_with_timeout(
            &url,
            "test",
            &tx,
            &AtomicBool::new(false),
            Duration::from_millis(150),
        );
        peer.thread().unpark();
        peer.join().unwrap();
        assert!(result.is_err());
        assert!(start.elapsed() < Duration::from_secs(2));
        Ok(())
    }

    #[test]
    fn rejected_upgrade_checks_only_access() -> Result<()> {
        for (status, denied) in [
            ("204 No Content", false),
            ("403 Forbidden", false),
            ("401 Unauthorized", true),
            ("404 Not Found", true),
        ] {
            check_watch_denial(status, denied)?;
        }
        Ok(())
    }

    fn check_watch_denial(status: &'static str, denied: bool) -> Result<()> {
        use std::io::Read;
        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        let url = format!("http://{}", listener.local_addr()?);
        let peer = thread::spawn(move || {
            for (path, status) in [("/watch", "404 Not Found"), ("/tree?check=access", status)] {
                let (mut stream, _) = listener.accept().unwrap();
                let mut bytes = [0; 2048];
                let n = stream.read(&mut bytes).unwrap();
                assert!(String::from_utf8_lossy(&bytes[..n]).starts_with(&format!("GET {path} ")));
                write!(
                    stream,
                    "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
                )
                .unwrap();
            }
        });
        let (tx, _) = sync_channel(1);
        let err = subscribe(&url, "test", &tx, &AtomicBool::new(false)).unwrap_err();
        assert!(err.is::<tungstenite::Error>());
        assert_eq!(access_denied(&url, "test", &err), denied, "{status}");
        peer.join().unwrap();
        Ok(())
    }

    #[test]
    fn ignore_internal_writes_but_notice_atomic_replacements() {
        let root = Path::new("/notes");
        let event = Event::new(EventKind::Any).add_path(root.join(".classy/note-x/replica.sqlite"));
        assert!(!relevant(root, &event));
        assert!(relevant(
            root,
            &event.add_path(root.join("nested/file.pdf"))
        ));
    }
}
