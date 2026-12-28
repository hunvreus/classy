use super::*;
use crate::tree::test_server::*;

#[test]
fn unchanged_listing_reuses_snapshot_and_checks_generation() -> Result<()> {
    let (url, worker) = server(vec![("GET /tree", VERSIONED), ("GET /tree?since=v1 ", "")]);
    let dir = tempfile::tempdir()?;
    let mut p = Provider::new(dir.path(), &url, "test")?;
    let listing = p.list()?;
    let generation = Provider::generation(&p.db)?;
    assert_eq!(p.list()?, listing);
    assert_eq!(Provider::generation(&p.db)?, generation);
    assert!(p.cached_listing(generation - 1, false)?.is_none());
    worker.join().unwrap();
    Ok(())
}

#[test]
fn sanitize_names_without_reparenting_files() -> Result<()> {
    let mut tree: Manifest = serde_json::from_str(TREE)?;
    let parents = vec!["Q1: plans".to_string()];
    tree.directories.push(Directory {
        id: Some("dir".into()),
        parents: parents.clone(),
    });
    tree.files[0].parents = parents;
    tree.files[0].name = "CON.md".into();
    tree.files[1].name = "..".into();
    let items = flatten(tree)?;
    assert_eq!(items[0].name, "Q1_ plans");
    assert_eq!(items[1].parent, "dir");
    assert_eq!(items[1].name, "_CON.md");
    assert_eq!(items[2].name, "_");
    Ok(())
}

#[test]
fn ffi_reports_invalid_requests() {
    unsafe {
        let ptr = classy_provider(
            c"/".as_ptr(),
            c"https://example.com".as_ptr(),
            c"{}".as_ptr(),
        );
        let response: Value = serde_json::from_slice(CStr::from_ptr(ptr).to_bytes()).unwrap();
        classy_free(ptr);
        assert_eq!(response["code"], "invalid");
    }
}

#[test]
fn recover_creation_after_local_edit() -> Result<()> {
    const EMPTY: &str = r#"{"cursor":"initial","handle":"w","scope":"tree:w:folder","directories":[{"id":"folder","parents":[]}],"media":[],"files":[]}"#;
    const CREATED: &str = r#"{"id":"a","updated":"1","size":3,"hash":"cba06b5736faf67e54b07b561eae94395e774c517a7d910a54369e1263ccfbd4"}"#;
    let (url, server) = server(vec![
        ("GET /tree", EMPTY),
        ("POST /tree/notes?recover=1", CREATED),
        ("POST /files/a/operations", r#"{"rev":2}"#),
        ("GET /files/a/history/2?stamp=1", SAVED),
        (
            "GET /tree?since=initial ",
            r#"{"handle":"w","scope":"tree:w:folder","cursor":"next","base":"initial","directories":[],"media":[],"files":[{"id":"a","size":5,"name":"A.md","updated":"2","parents":[]}]}"#,
        ),
    ]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.md");
    let mut p = Provider::new(dir.path(), &url, "test")?;
    p.list()?;
    fs::write(&path, "old")?;
    assert_eq!(
        p.create("intent", "root", "A.md", &path)?["item"]["version"],
        "1"
    );
    fs::write(&path, "saved")?;
    assert_eq!(
        p.create("intent", "root", "A.md", &path)?["item"]["version"],
        "2"
    );
    assert_eq!(p.list()?["items"][0]["version"], "2");
    server.join().unwrap();
    Ok(())
}

#[test]
fn unchanged_create_replay_adopts_a_newer_remote_head() -> Result<()> {
    let (url, worker) = server(vec![
        (
            "GET /tree",
            r#"{"handle":"w","scope":"tree:w:folder","directories":[{"id":"folder","parents":[]}],"media":[],"files":[]}"#,
        ),
        (
            "POST /tree/notes?recover=1",
            r#"{"id":"a","updated":"1","size":3,"hash":"cba06b5736faf67e54b07b561eae94395e774c517a7d910a54369e1263ccfbd4"}"#,
        ),
        (
            "GET /tree",
            r#"{"handle":"w","scope":"tree:w:folder","directories":[{"id":"folder","parents":[]}],"media":[],"files":[{"id":"a","size":5,"name":"A.md","updated":"2","parents":[]}]}"#,
        ),
    ]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.md");
    fs::write(&path, "old")?;
    let mut p = Provider::new(dir.path(), &url, "test")?;
    p.list()?;
    p.create("intent", "root", "A.md", &path)?;
    drop(p);
    let mut p = Provider::new(dir.path(), &url, "test")?;
    p.list()?;
    let retry = p.create("intent", "root", "A.md", &path)?;
    assert_eq!(retry["merged"], true);
    assert_eq!(retry["item"]["id"], "a");
    assert_eq!(retry["item"]["version"], "2");
    assert_eq!(retry["item"]["size"], 5);
    assert_eq!(read_file(&path)?.as_deref(), Some("old"));
    worker.join().unwrap();
    Ok(())
}

#[test]
fn writes_an_unhydrated_empty_placeholder_and_replays_after_listing_advances() -> Result<()> {
    let (url, worker) = server(vec![
        (
            "GET /tree",
            r#"{"handle":"w","scope":"tree:w:folder","directories":[{"id":"folder","parents":[]}],"media":[],"files":[{"id":"a","size":0,"name":"A.md","updated":"1","parents":[]}]}"#,
        ),
        (
            "GET /files/a/head?stamp=1",
            r#"{"rev":1,"updated":"1","path":"A.md","deleted":false,"text":""}"#,
        ),
        ("POST /files/a/operations", "drop-response"),
        (
            "GET /tree",
            r#"{"handle":"w","scope":"tree:w:folder","directories":[{"id":"folder","parents":[]}],"media":[],"files":[{"id":"a","size":5,"name":"A.md","updated":"2","parents":[]}]}"#,
        ),
        ("POST /files/a/operations", r#"{"rev":2}"#),
        ("GET /files/a/history/2?stamp=1", SAVED),
    ]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.md");
    fs::write(&path, "saved")?;
    let mut p = Provider::new(dir.path(), &url, "test")?;
    p.list()?;
    assert_eq!(
        error_code(&p.save("a", &path, "1", Origin::Update(None)).unwrap_err()),
        "connection"
    );
    drop(p);
    let mut p = Provider::new(dir.path(), &url, "test")?;
    p.list()?;
    let result = p.save("a", &path, "1", Origin::Update(None))?;
    assert_eq!(result["item"]["version"], "2");
    assert_eq!(p.save("a", &path, "1", Origin::Update(None))?, result);
    worker.join().unwrap();
    Ok(())
}

#[test]
fn interrupted_creation_reuses_the_proven_base_before_a_later_edit() -> Result<()> {
    let (url, worker) = server(vec![
        (
            "GET /tree",
            r#"{"handle":"w","scope":"tree:w:folder","directories":[{"id":"folder","parents":[]}],"media":[],"files":[]}"#,
        ),
        (
            "POST /tree/notes?recover=1",
            r#"{"id":"a","updated":"1","size":3,"hash":"cba06b5736faf67e54b07b561eae94395e774c517a7d910a54369e1263ccfbd4"}"#,
        ),
        ("POST /files/a/operations", "drop-response"),
        (
            "GET /files/a/head?stamp=1",
            r#"{"rev":3,"updated":"3","path":"A.md","deleted":false,"text":"merged"}"#,
        ),
    ]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.md");
    let mut p = Provider::new(dir.path(), &url, "test")?;
    p.list()?;
    fs::write(&path, "old")?;
    p.create("intent", "root", "A.md", &path)?;
    fs::write(&path, "saved")?;
    assert_eq!(
        error_code(&p.save("a", &path, "1", Origin::Update(None)).unwrap_err()),
        "connection"
    );
    drop(p);
    fs::write(&path, "old")?;
    let mut retry = Provider::new(dir.path(), &url, "test")?;
    assert_eq!(
        error_code(&retry.create("intent", "root", "A.md", &path).unwrap_err()),
        "version"
    );
    assert_eq!(read_file(&path)?.as_deref(), Some("old"));
    worker.join().unwrap();
    Ok(())
}

#[test]
fn temporary_policy_denial_hides_files_but_allows_later_dirty_writes() -> Result<()> {
    let (url, worker) = server(vec![
        ("GET /tree", TREE),
        ("GET /files/a/head?stamp=1", HEAD),
        (
            "GET /tree",
            "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ),
        ("GET /tree", TREE),
        ("POST /files/a/operations", r#"{"rev":2}"#),
        ("GET /files/a/history/2?stamp=1", SAVED),
        (
            "GET /tree",
            "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ),
    ]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.md");
    let mut p = Provider::new(dir.path(), &url, "test")?;
    p.list()?;
    p.read("a", &path, Some("1"))?;
    fs::write(&path, "saved")?;
    assert_eq!(error_code(&p.list().unwrap_err()), "paused");
    assert!(p.item("a").is_err());
    assert!(
        p.cached_listing(Provider::generation(&p.db)?, true)
            .is_err()
    );
    p.list()?;
    assert_eq!(
        p.save("a", &path, "1", Origin::Update(None))?["item"]["version"],
        "2"
    );
    assert_eq!(error_code(&p.list().unwrap_err()), "auth");
    assert!(p.base("a", "2").is_err());
    worker.join().unwrap();
    Ok(())
}

#[test]
fn a_metadata_only_attachment_change_can_retry_against_verified_bytes() -> Result<()> {
    let (url, worker) = server(vec![
        (
            "GET /tree",
            r#"{"handle":"w","scope":"tree:w:","directories":[],"files":[],"media":[{"id":"a","size":4,"name":"A.png","revision":7,"parents":[]}]}"#,
        ),
        (
            "GET /tree/media/a",
            "HTTP/1.1 200 OK\r\nETag: \"7\"\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbase",
        ),
        (
            "PUT /tree/media/a",
            "HTTP/1.1 409 Conflict\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ),
        (
            "GET /tree/media/a",
            "HTTP/1.1 200 OK\r\nETag: \"8\"\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbase",
        ),
        ("PUT /tree/media/a", r#"{"revision":9}"#),
    ]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.png");
    let mut p = Provider::new(dir.path(), &url, "test")?;
    p.list()?;
    p.read("a", &path, Some("7"))?;
    fs::write(&path, "local change")?;
    assert_eq!(
        p.save("a", &path, "7", Origin::Update(None))?["item"]["version"],
        "9"
    );
    worker.join().unwrap();
    Ok(())
}

#[test]
fn unchanged_dirty_bytes_can_refresh_a_newer_server_version() -> Result<()> {
    let (url, worker) = server(vec![
        ("GET /tree", TREE),
        ("GET /files/a/head?stamp=1", HEAD),
        (
            "GET /tree",
            r#"{"handle":"w","scope":"tree:w:","directories":[],"media":[],"files":[{"id":"a","size":5,"name":"A.md","updated":"2","parents":[]}]}"#,
        ),
    ]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.md");
    let mut provider = Provider::new(dir.path(), &url, "test")?;
    provider.list()?;
    provider.read("a", &path, Some("1"))?;
    provider.list()?;
    let result = provider.save("a", &path, "1", Origin::Update(None))?;
    assert_eq!(result["merged"], true);
    assert_eq!(result["item"]["version"], "2");
    assert_eq!(read_file(&path)?.as_deref(), Some("old"));
    worker.join().unwrap();
    Ok(())
}

#[test]
fn only_a_later_save_of_the_same_placeholder_can_continue_an_acknowledged_write() -> Result<()> {
    let mut edits = [(1, "saved"), (2, "later")].into_iter();
    let (url, worker) = serve(
        vec![
            ("GET /tree", TREE),
            ("GET /files/a/head?stamp=1", HEAD),
            ("POST /files/a/operations", r#"{"rev":2}"#),
            ("GET /files/a/history/2?stamp=1", SAVED),
            ("POST /files/a/operations", r#"{"rev":3}"#),
            (
                "GET /files/a/history/3?stamp=1",
                r#"{"rev":3,"updated":"3","path":"A.md","deleted":false,"text":"later"}"#,
            ),
        ],
        |_| {},
        move |edit| assert_eq!((edit.base, edit.text.as_str()), edits.next().unwrap()),
    );
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.md");
    let mut provider = Provider::new(dir.path(), &url, "test")?;
    provider.list()?;
    provider.read("a", &path, Some("1"))?;
    drop(provider);
    let write = |file: i64, usn: i64| {
        let request = json!({"token":"test","op":"write","id":"a","path":path,"version":"1","writer":{"file":file,"usn":usn}});
        call(dir.path(), &url, &request.to_string())
    };
    fs::write(&path, "saved")?;
    assert_eq!(write(10, 100)?["item"]["version"], "2");
    fs::write(&path, "later")?;
    assert_eq!(error_code(&write(20, 101).unwrap_err()), "version");
    assert_eq!(error_code(&write(10, 99).unwrap_err()), "version");
    let accepted = write(10, 101)?;
    assert_eq!(accepted["item"]["version"], "3");
    assert_eq!(write(10, 101)?, accepted);
    worker.join().unwrap();
    Ok(())
}

#[test]
fn hydrate_save_retry_and_offline_listing() -> Result<()> {
    let (url, server) = server(vec![
        ("GET /tree", TREE),
        ("GET /files/a/head?stamp=1", HEAD),
        ("POST /files/a/operations", r#"{"rev":2}"#),
        ("GET /files/a/history/2?stamp=1", SAVED),
    ]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.md");
    let mut p = Provider::new(dir.path(), &url, "test")?;
    assert_eq!(p.list()?["items"][0]["version"], "1");
    assert!(!path.exists());
    assert_eq!(p.read("a", &path, Some("1"))?["item"]["version"], "1");
    assert_eq!(fs::read_to_string(&path)?, "old");
    fs::write(&path, "saved")?;
    assert!(p.save("a", &path, "unseen", Origin::Update(None)).is_err());
    let result = p.save("a", &path, "1", Origin::Update(None))?;
    server.join().unwrap();
    assert_eq!(result["merged"], false);
    assert_eq!(result["item"]["version"], "2");
    drop(p);
    let mut p = Provider::new(dir.path(), &url, "test")?;
    assert_eq!(p.save("a", &path, "1", Origin::Update(None))?, result);
    fs::write(&path, "different")?;
    assert_eq!(
        error_code(&p.save("a", &path, "1", Origin::Update(None)).unwrap_err()),
        "version"
    );
    assert_eq!(p.list()?["items"][0]["version"], "2");
    assert!(Provider::new(dir.path(), &url, "other")?.list().is_err());
    Ok(())
}

#[test]
fn reject_racing_download_and_rehydrate_exact_merge() -> Result<()> {
    const MERGED: &str = r#"{"rev":2,"path":"A.md","deleted":false,"text":"merged"}"#;
    let (url, server) = server(vec![
        ("GET /tree", TREE),
        ("GET /files/a/head?stamp=1", SAVED),
        ("GET /files/a/head?stamp=1", HEAD),
        ("POST /files/a/operations", r#"{"rev":2}"#),
        ("GET /files/a/history/2?stamp=1", MERGED),
        ("GET /files/a/history/2?stamp=1", MERGED),
    ]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.md");
    let mut p = Provider::new(dir.path(), &url, "test")?;
    p.list()?;
    assert!(p.read("a", &path, Some("1")).is_err());
    assert!(!path.exists());
    p.read("a", &path, Some("1"))?;
    fs::write(&path, "saved")?;
    let result = p.save("a", &path, "1", Origin::Update(None))?;
    assert_eq!(result["merged"], true);
    fs::remove_file(&path)?;
    p.read("a", &path, result["item"]["version"].as_str())?;
    assert_eq!(fs::read_to_string(path)?, "merged");
    server.join().unwrap();
    Ok(())
}

#[test]
fn publish_binary_and_remember_base() -> Result<()> {
    let (url, server) = server(vec![
        (
            "GET /tree",
            r#"{"handle":"w","scope":"tree:w:folder","directories":[{"id":"folder","parents":[]}],"media":[],"files":[]}"#,
        ),
        ("POST /tree/media?", r#"{"allowed":true}"#),
        ("POST /tree/media?", r#"{"id":"asset","revision":7}"#),
    ]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.png");
    let mut provider = Provider::new(dir.path(), &url, "test")?;
    provider.list()?;
    fs::write(&path, [0, 255, 1, 2])?;
    let item = provider.create("intent", "root", "A.png", &path)?;
    assert_eq!(item["item"]["kind"], "file");
    assert_eq!(item["item"]["version"], "7");
    assert_eq!(
        provider.save("asset", &path, "7", Origin::Update(None))?,
        item
    );
    server.join().unwrap();
    Ok(())
}

#[test]
fn concurrent_listing_cannot_erase_a_create() -> Result<()> {
    use std::io::{BufRead, BufReader, Write};
    let dir = tempfile::tempdir()?;
    let socket = std::net::TcpListener::bind("127.0.0.1:0")?;
    let url = format!("http://{}", socket.local_addr()?);
    let mut provider = Provider::new(dir.path(), &url, "test")?;
    let other = Provider::new(dir.path(), &url, "test")?.db;
    let worker = std::thread::spawn(move || {
        let (mut stream, _) = socket.accept().unwrap();
        let mut reader = BufReader::new(&stream);
        let mut request = String::new();
        while reader.read_line(&mut request).unwrap() > 0 && !request.ends_with("\r\n\r\n") {}
        other.execute_batch("BEGIN; INSERT INTO listing VALUES('new','{}'); UPDATE listing_generation SET value=value+1; COMMIT;").unwrap();
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            TREE.len(),
            TREE
        )
        .unwrap();
    });
    assert!(provider.try_list()?.is_none());
    worker.join().unwrap();
    assert_eq!(
        provider
            .db
            .query_row("SELECT id FROM listing", [], |row| row.get::<_, String>(0))?,
        "new"
    );
    Ok(())
}

#[test]
fn projected_listing_only_writes_changes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut provider = Provider::new(dir.path(), "http://localhost", "test")?;
    let mut items = flatten(serde_json::from_str(TREE)?)?;
    let tx = provider.db.transaction()?;
    Provider::sync_listing(&tx, &items)?;
    let initial = tx.total_changes();
    items[0].version = "3".into();
    Provider::sync_listing(&tx, &items)?;
    assert_eq!(tx.total_changes() - initial, 1);
    items.remove(0);
    Provider::sync_listing(&tx, &items)?;
    assert_eq!(tx.total_changes() - initial, 2);
    tx.commit()?;
    assert!(provider.item("a").is_err());
    assert_eq!(provider.item("b")?.name, "B.md");
    Ok(())
}

#[test]
fn lost_attachment_receipt_requires_matching_remote_bytes() -> Result<()> {
    const CONFLICT: &str =
        "HTTP/1.1 409 Conflict\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    let (url, worker) = server(vec![
        (
            "GET /tree",
            r#"{"handle":"w","scope":"tree:w:folder","directories":[{"id":"folder","parents":[]}],"media":[],"files":[]}"#,
        ),
        ("POST /tree/media?", r#"{"allowed":true}"#),
        ("POST /tree/media?", r#"{"id":"asset","revision":7}"#),
        ("PUT /tree/media/asset", "drop-response"),
        ("PUT /tree/media/asset", CONFLICT),
        (
            "GET /tree/media/asset",
            "HTTP/1.1 200 OK\r\nETag: \"8\"\r\nContent-Length: 4\r\nConnection: close\r\n\r\nsent",
        ),
        ("PUT /tree/media/asset", CONFLICT),
        (
            "GET /tree/media/asset",
            "HTTP/1.1 200 OK\r\nETag: \"9\"\r\nContent-Length: 4\r\nConnection: close\r\n\r\nthem",
        ),
    ]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.png");
    let mut p = Provider::new(dir.path(), &url, "test")?;
    p.list()?;
    fs::write(&path, [0, 255, 1, 2])?;
    p.create("intent", "root", "A.png", &path)?;
    fs::write(&path, b"sent")?;
    assert!(p.save("asset", &path, "7", Origin::Update(None)).is_err());
    assert_eq!(
        p.save("asset", &path, "7", Origin::Update(None))?["item"]["version"],
        "8"
    );
    fs::write(&path, b"mine")?;
    assert_eq!(
        error_code(
            &p.save("asset", &path, "8", Origin::Update(None))
                .unwrap_err()
        ),
        "conflict"
    );
    assert_eq!(fs::read(&path)?, b"mine");
    worker.join().unwrap();
    Ok(())
}

#[test]
fn lost_create_then_racing_save_uses_committed_version_and_size() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.png");
    let racing = path.clone();
    let (url, worker) = server_with_hook(
        vec![
            (
                "GET /tree",
                r#"{"handle":"w","scope":"tree:w:folder","directories":[{"id":"folder","parents":[]}],"media":[],"files":[]}"#,
            ),
            ("POST /tree/media?", r#"{"allowed":true}"#),
            ("POST /tree/media?", "drop-response"),
            (
                "POST /tree/media?",
                r#"{"allowed":true,"created":{"id":"asset","revision":7,"size":4}}"#,
            ),
            (
                "GET /tree/media/asset",
                "HTTP/1.1 200 OK\r\nETag: \"7\"\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbase",
            ),
            ("PUT /tree/media/asset", r#"{"revision":8}"#),
            (
                "GET /tree/media/asset",
                "HTTP/1.1 200 OK\r\nETag: \"8\"\r\nContent-Length: 4\r\nConnection: close\r\n\r\nsent",
            ),
        ],
        move |response| {
            if response == r#"{"revision":8}"# {
                fs::write(&racing, b"newer bytes").unwrap();
            }
        },
    );
    let mut p = Provider::new(dir.path(), &url, "test")?;
    p.list()?;
    fs::write(&path, [0, 255, 1, 2])?;
    assert!(p.create("intent", "root", "A.png", &path).is_err());
    fs::write(&path, b"sent")?;
    let saved = p.create("intent", "root", "A.png", &path)?;
    assert_eq!(saved["item"]["size"], 4);
    let hydrated = dir.path().join("remote.png");
    p.read("asset", &hydrated, Some("8"))?;
    assert_eq!(fs::read(&hydrated)?, b"sent");
    assert_eq!(fs::read(&path)?, b"newer bytes");
    worker.join().unwrap();
    Ok(())
}

#[test]
fn lost_create_and_lost_replacement_resume_the_same_attachment() -> Result<()> {
    let (url, worker) = server(vec![
        (
            "GET /tree",
            r#"{"handle":"w","scope":"tree:w:folder","directories":[{"id":"folder","parents":[]}],"media":[],"files":[]}"#,
        ),
        ("POST /tree/media?", r#"{"allowed":true}"#),
        ("POST /tree/media?", "drop-response"),
        (
            "POST /tree/media?",
            r#"{"allowed":true,"created":{"id":"asset","revision":7,"size":4}}"#,
        ),
        (
            "GET /tree/media/asset",
            "HTTP/1.1 200 OK\r\nETag: \"7\"\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbase",
        ),
        ("PUT /tree/media/asset", "drop-response"),
        (
            "PUT /tree/media/asset",
            "HTTP/1.1 409 Conflict\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ),
        (
            "GET /tree/media/asset",
            "HTTP/1.1 200 OK\r\nETag: \"8\"\r\nContent-Length: 4\r\nConnection: close\r\n\r\nsent",
        ),
        ("PUT /tree/media/asset", r#"{"revision":9}"#),
    ]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.png");
    let restart = || Provider::new(dir.path(), &url, "test");
    let create = || restart()?.create("intent", "root", "A.png", &path);
    restart()?.list()?;
    fs::write(&path, [0, 255, 1, 2])?;
    assert_eq!(error_code(&create().unwrap_err()), "connection");
    fs::write(&path, b"sent")?;
    assert_eq!(error_code(&create().unwrap_err()), "connection");
    let result = create()?;
    assert_eq!(result["item"]["id"], "asset");
    assert_eq!(result["item"]["version"], "8");
    assert_eq!(create()?, result);
    assert_eq!(
        error_code(
            &restart()?
                .create("intent", "root", "different.png", &path)
                .unwrap_err()
        ),
        "version"
    );
    fs::write(&path, b"newer")?;
    assert_eq!(create()?["item"]["version"], "9");
    worker.join().unwrap();
    Ok(())
}

#[test]
fn retry_after_a_merge_cannot_upload_over_unseen_edits() -> Result<()> {
    let (url, worker) = server(vec![
        ("GET /tree", TREE),
        ("GET /files/a/head?stamp=1", HEAD),
        ("POST /files/a/operations", "drop-response"),
        (
            "GET /files/a/head?stamp=1",
            r#"{"rev":3,"updated":"3","path":"A.md","deleted":false,"text":"merged"}"#,
        ),
    ]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("A.md");
    let mut p = Provider::new(dir.path(), &url, "test")?;
    p.list()?;
    p.read("a", &path, Some("1"))?;
    fs::write(&path, "saved")?;
    assert_eq!(
        error_code(&p.save("a", &path, "1", Origin::Update(None)).unwrap_err()),
        "connection"
    );
    drop(p);
    fs::write(&path, "old")?;
    let mut retry = Provider::new(dir.path(), &url, "test")?;
    assert_eq!(
        error_code(
            &retry
                .save("a", &path, "1", Origin::Update(None))
                .unwrap_err()
        ),
        "version"
    );
    assert_eq!(read_file(&path)?.as_deref(), Some("old"));
    worker.join().unwrap();
    Ok(())
}
