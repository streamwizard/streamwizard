//! The whole way: a service that starts the reports, a thread of it that
//! panics, and a server that gets the report before the program ends.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::time::Duration;

const KEY: &str = "9f2c4b7a1d3e5f60718293a4b5c6d7e8";

/// The first request a server gets, as text.
fn receive(listener: TcpListener) -> mpsc::Receiver<String> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().expect("a connection");
        let mut got = Vec::new();
        let mut part = [0; 4096];
        loop {
            let n = socket.read(&mut part).expect("a request");
            got.extend_from_slice(&part[..n]);
            let text = String::from_utf8_lossy(&got).to_lowercase();
            let length = text.split("content-length: ").nth(1);
            let length = length.and_then(|t| t.split("\r\n").next()?.parse::<usize>().ok());
            let head = text.find("\r\n\r\n").map(|at| at + 4);
            if let (Some(length), Some(head)) = (length, head)
                && got.len() >= head + length
            {
                break;
            }
        }
        let answer = "HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}";
        socket.write_all(answer.as_bytes()).expect("an answer");
        let _ = tx.send(String::from_utf8_lossy(&got).into_owned());
    });
    rx
}

#[test]
fn a_panic_in_any_thread_arrives_before_the_end() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
    let address = listener.local_addr().expect("an address");
    let received = receive(listener);
    let reports = crash_reports::start(&crash_reports::Config {
        dsn: format!("http://public@{address}/1"),
        environment: "staging".into(),
        release: "sha-abc123".into(),
        service: "ingest",
    })
    .expect("the reports start");
    assert!(reports.on());

    let worker = std::thread::spawn(|| panic!("no feed for {KEY}"));
    assert!(worker.join().is_err());
    drop(reports);

    let got = received
        .recv_timeout(Duration::from_secs(5))
        .expect("a report");
    for part in [
        "no feed for [secret]",
        "sha-abc123",
        "staging",
        "\"service\":\"ingest\"",
    ] {
        assert!(got.contains(part), "{part} is missing: {got}");
    }
    assert!(!got.contains(KEY), "{got}");
}
