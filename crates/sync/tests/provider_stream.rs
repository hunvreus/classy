use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    process::{Command, Stdio},
};

#[test]
fn persistent_helper_distinguishes_denial_from_transient_failure() -> anyhow::Result<()> {
    let socket = TcpListener::bind("127.0.0.1:0")?;
    let cache = tempfile::tempdir()?;
    let mut child = Command::new(env!("CARGO_BIN_EXE_classy-sync"))
        .arg(cache.path())
        .arg("--provider-stream")
        .env(
            "CLASSY_TREE_URL",
            format!("http://{}", socket.local_addr()?),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut input = child.stdin.take().unwrap();
    let mut replies = BufReader::new(child.stdout.take().unwrap()).lines();
    for (status, expected) in [
        (503, "connection"),
        (401, "auth"),
        (403, "paused"),
        (404, "missing"),
    ] {
        input.write_all(b"{\"op\":\"list\",\"token\":\"test\"}\n")?;
        let (mut stream, _) = socket.accept()?;
        let mut headers = BufReader::new(&stream).lines();
        assert!(headers.next().unwrap()?.starts_with("GET /tree "));
        for line in headers {
            if line?.is_empty() {
                break;
            }
        }
        write!(
            stream,
            "HTTP/1.1 {status} Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        )?;
        let reply: serde_json::Value = serde_json::from_str(&replies.next().unwrap()?)?;
        assert_eq!(reply, serde_json::json!({"code":expected}));
    }
    drop(input);
    assert!(child.wait()?.success());
    Ok(())
}
