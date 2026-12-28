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
