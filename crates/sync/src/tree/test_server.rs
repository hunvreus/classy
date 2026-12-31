use super::*;
use std::thread;
use std::{
    io::{BufRead, BufReader, Read},
    net::TcpListener,
};
pub(super) fn server(
    routes: Vec<(&'static str, &'static str)>,
) -> (String, thread::JoinHandle<()>) {
    server_with_hook(routes, |_| {})
}

pub(super) fn server_with_hook(
    routes: Vec<(&'static str, &'static str)>,
    before_response: impl Fn(&str) + Send + 'static,
) -> (String, thread::JoinHandle<()>) {
    serve(routes, before_response, |edit| {
        assert_eq!(edit.text, "saved");
        assert_eq!(edit.base, 1);
    })
}

pub(super) fn serve(
    routes: Vec<(&'static str, &'static str)>,
    before_response: impl Fn(&str) + Send + 'static,
    mut check_edit: impl FnMut(Edit) + Send + 'static,
) -> (String, thread::JoinHandle<()>) {
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", socket.local_addr().unwrap());
    let worker = thread::spawn(move || {
        let mut retrying_create = false;
        for (route, response) in routes {
            let (mut stream, _) = socket.accept().unwrap();
            let mut req = BufReader::new(&stream);
            let mut head = String::new();
            let mut len = 0;
            loop {
                let mut line = String::new();
                assert!(req.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(n) = line.to_lowercase().strip_prefix("content-length: ") {
                    len = n.trim().parse().unwrap();
                }
                head.push_str(&line);
            }
            assert!(head.starts_with(route), "{head}");
            assert!(head.contains("Bearer test"));
            let mut body = vec![0; len];
            req.read_exact(&mut body).unwrap();
            if route.starts_with("POST /tree/notes") {
                let create: publish::Create = serde_json::from_slice(&body).unwrap();
                assert_eq!(create.path, "A.md");
                assert_eq!(create.parent.as_deref(), Some("folder"));
                if retrying_create {
                    Uuid::parse_str(&create.op).expect("retry needs a new operation");
                } else {
                    assert_eq!(create.op, media::fingerprint("intent".as_bytes()).unwrap());
                }
                retrying_create = response.starts_with("HTTP/1.1 409");
            } else if route.starts_with("POST /tree/media") {
                assert!(head.contains("parent=folder") && head.contains("name=A.png"));
                if head.contains("check=4") {
                    assert!(body.is_empty());
                } else {
                    assert_eq!(body, [0, 255, 1, 2]);
                }
            } else if route.starts_with("POST") {
                check_edit(serde_json::from_slice(&body).unwrap());
            }
            before_response(response);
            if response == "drop-response" {
                continue;
            }
            if response.starts_with("HTTP/") {
                stream.write_all(response.as_bytes()).unwrap();
                continue;
            }
            if response.is_empty() {
                stream
                    .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                    .unwrap();
                continue;
            }
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                response.len(),
                response
            )
            .unwrap();
        }
    });
    (url, worker)
}
pub(super) const VERSIONED: &str = r#"{"handle":"w","scope":"tree:w:","cursor":"v1","directories":[],"media":[],"files":[{"id":"a","size":3,"name":"A.md","updated":"1","parents":[]}]}"#;
pub(super) const TREE: &str = r#"{"handle":"w","scope":"tree:w:","directories":[],"media":[],"files":[{"id":"a","size":3,"name":"A.md","updated":"1","parents":[]},{"id":"b","size":2,"name":"B.md","updated":"2","parents":[]}]}"#;
pub(super) const HEAD: &str =
    r#"{"rev":1,"updated":"1","path":"A.md","deleted":false,"text":"old"}"#;
pub(super) const SAVED: &str =
    r#"{"rev":2,"updated":"2","path":"A.md","deleted":false,"text":"saved"}"#;

#[test]
fn own_save_echo_skips_the_note_room() -> Result<()> {
    let (url, worker) = server(vec![
        ("GET /files/a/head?stamp=1", HEAD),
        ("POST /files/a/operations", r#"{"rev":2}"#),
        ("GET /files/a/history/2?stamp=1", SAVED),
    ]);
    let root = tempfile::tempdir()?;
    let state = tempfile::tempdir()?;
    let client = Client::new();
    let pass = |stamp| {
        sync(
            &Recovery::default(),
            root.path(),
            state.path(),
            Some((&[], stamp)),
            &format!("{url}/files/a"),
            "test",
            &client,
        )
    };
    pass("1")?;
    fs::write(root.path().join("A.md"), "saved")?;
    pass("1")?;
    worker.join().unwrap();
    pass("2")?;
    Ok(())
}

struct Replica {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
    endpoint: String,
    client: Client,
}

impl Replica {
    fn open(url: &str) -> Result<Self> {
        let replica = Self {
            root: tempfile::tempdir()?,
            state: tempfile::tempdir()?,
            endpoint: format!("{url}/files/a"),
            client: Client::new(),
        };
        replica.pass(None)?;
        Ok(replica)
    }

    fn pass(&self, resolve: Option<String>) -> Result<()> {
        sync(
            &Recovery {
                resolve,
                ..Recovery::default()
            },
            self.root.path(),
            self.state.path(),
            None,
            &self.endpoint,
            "test",
            &self.client,
        )
    }

    fn file(&self) -> PathBuf {
        self.root.path().join("A.md")
    }

    fn journal(&self) -> Result<Connection> {
        open_replica(self.state.path(), &self.endpoint)
    }
}

#[test]
fn invalid_edits_never_block_corrected_text_even_with_an_old_journal() -> Result<()> {
    let (url, worker) = server(vec![
        ("GET /files/a/head?stamp=1", HEAD),
        ("POST /files/a/operations", r#"{"rev":2}"#),
        ("GET /files/a/history/2?stamp=1", SAVED),
    ]);
    let replica = Replica::open(&url)?;
    let path = replica.file();
    let db = replica.journal()?;
    for invalid in [
        "a".repeat(128001),
        "😀".repeat(64001),
        "bad\0text".into(),
        "\u{feff}text".into(),
    ] {
        fs::write(&path, &invalid)?;
        let error = replica.pass(None).unwrap_err();
        assert!(needs_attention(&error), "{error}");
        assert_eq!(fs::read_to_string(&path)?, invalid);
        assert!(
            db.query_row("SELECT pending IS NULL FROM replica", [], |row| row
                .get::<_, bool>(0))?
        );
    }
    let legacy = serde_json::json!({"action":"edit","op":"old","base":1,"text":"a".repeat(128001)});
    db.execute("UPDATE replica SET pending=?", [legacy.to_string()])?;
    fs::write(&path, "saved")?;
    replica.pass(None)?;
    worker.join().unwrap();
    assert_eq!(fs::read_to_string(&path)?, "saved");
    Ok(())
}

#[test]
fn definitive_rejection_releases_the_request_but_a_lost_reply_keeps_it() -> Result<()> {
    let mut prior = None;
    let mut expected = ["original", "original", "saved"].into_iter();
    let (url, worker) = serve(
        vec![
            ("GET /files/a/head?stamp=1", HEAD),
            ("POST /files/a/operations", "drop-response"),
            (
                "POST /files/a/operations",
                "HTTP/1.1 413 Too Large\r\nContent-Length: 0\r\n\r\n",
            ),
            ("POST /files/a/operations", r#"{"rev":2}"#),
            ("GET /files/a/history/2?stamp=1", SAVED),
        ],
        |_| {},
        move |edit| {
            assert_eq!(Some(edit.text.as_str()), expected.next());
            if let Some(id) = &prior {
                assert_eq!(edit.op == *id, edit.text == "original");
            } else {
                prior = Some(edit.op);
            }
        },
    );
    let replica = Replica::open(&url)?;
    let path = replica.file();
    fs::write(&path, "original")?;
    assert!(!needs_attention(&replica.pass(None).unwrap_err()));
    fs::write(&path, "saved")?;
    assert!(needs_attention(&replica.pass(None).unwrap_err()));
    replica.pass(None)?;
    worker.join().unwrap();
    assert_eq!(fs::read_to_string(&path)?, "saved");
    Ok(())
}

#[test]
fn a_closed_resolution_requires_fresh_review_before_publishing() -> Result<()> {
    let (url, worker) = serve(
        vec![
            ("GET /files/a/head?stamp=1", HEAD),
            (
                "POST /files/a/operations",
                "HTTP/1.1 409 Conflict\r\nContent-Length: 0\r\n\r\n",
            ),
            ("GET /files/a/head", HEAD),
            ("GET /files/a/head", HEAD),
            ("POST /files/a/operations", r#"{"rev":2}"#),
            ("GET /files/a/history/2?stamp=1", SAVED),
        ],
        |_| {},
        |edit| {
            assert_eq!(edit.text, "saved");
            if edit.op == "retry" {
                assert_eq!(edit.conflict.as_deref(), Some("closed"));
            } else {
                assert_eq!(edit.action, "edit");
                assert!(edit.conflict.is_none());
            }
        },
    );
    let replica = Replica::open(&url)?;
    let path = replica.file();
    fs::write(&path, "saved")?;
    let db = replica.journal()?;
    let pending = serde_json::json!({"action":"resolve","conflict":"closed","op":"retry","base":1,"text":"saved"});
    db.execute("UPDATE replica SET pending=?", [pending.to_string()])?;
    let err = replica.pass(None).unwrap_err();
    let review = err
        .downcast_ref::<Review>()
        .context("Missing fresh comparison")?;
    assert_eq!(fs::read_to_string(&path)?, "saved");
    replica.pass(Some(review.receipt.clone()))?;
    worker.join().unwrap();
    Ok(())
}

#[test]
fn rejected_local_resolution_keeps_the_review_until_acceptance() -> Result<()> {
    let (url, worker) = server(vec![
        ("GET /files/a/head?stamp=1", HEAD),
        ("GET /files/a/head", HEAD),
        (
            "POST /files/a/operations",
            "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n",
        ),
        ("GET /files/a/head", HEAD),
        ("GET /files/a/head", HEAD),
        ("POST /files/a/operations", r#"{"rev":2}"#),
        ("GET /files/a/history/2?stamp=1", SAVED),
    ]);
    let replica = Replica::open(&url)?;
    fs::write(replica.file(), "saved")?;
    let db = replica.journal()?;
    db.execute("UPDATE replica SET conflict='local-review'", [])?;
    let reviewed = || replica.pass(Some("local-review:1".into()));
    assert!(needs_attention(&reviewed().unwrap_err()));
    let error = replica.pass(None).unwrap_err();
    assert_eq!(
        error.downcast_ref::<Review>().unwrap().receipt,
        "local-review:1"
    );
    reviewed()?;
    worker.join().unwrap();
    let clear: bool = db.query_row(
        "SELECT pending IS NULL AND conflict IS NULL FROM replica",
        [],
        |row| row.get(0),
    )?;
    assert!(clear);
    Ok(())
}

#[test]
fn lost_merged_response_with_newer_save_enters_review_once() -> Result<()> {
    const MERGED: &str =
        r#"{"rev":3,"updated":"3","path":"A.md","deleted":false,"text":"saved and theirs"}"#;
    let (url, worker) = server(vec![
        ("GET /files/a/head?stamp=1", HEAD),
        ("POST /files/a/operations", "drop-response"),
        ("POST /files/a/operations", r#"{"rev":3}"#),
        ("GET /files/a/history/3?stamp=1", MERGED),
        ("GET /files/a/head", MERGED),
    ]);
    let root = tempfile::tempdir()?;
    let state = tempfile::tempdir()?;
    let client = Client::new();
    let pass = || {
        sync(
            &Recovery::default(),
            root.path(),
            state.path(),
            Some((&[], "3")),
            &format!("{url}/files/a"),
            "test",
            &client,
        )
    };
    pass()?;
    let path = root.path().join("A.md");
    fs::write(&path, "saved")?;
    assert!(pass().is_err());
    fs::write(&path, "newer")?;
    let error = pass().unwrap_err();
    assert!(needs_attention(&error), "{error}");
    let review = error.downcast_ref::<Review>().context("Missing review")?;
    assert_eq!(review.kind, "note");
    assert_eq!(fs::read_to_string(&review.local)?, "newer");
    assert_eq!(
        fs::read_to_string(review.remote.as_ref().unwrap())?,
        "saved and theirs"
    );
    let db = open_replica(state.path(), &format!("{url}/files/a"))?;
    assert!(db.query_row(
        "SELECT pending IS NULL AND conflict IS NOT NULL FROM replica",
        [],
        |r| r.get::<_, bool>(0)
    )?);
    let next = pass().unwrap_err();
    assert_eq!(
        next.downcast_ref::<Review>().unwrap().receipt,
        review.receipt
    );
    worker.join().unwrap();
    Ok(())
}
