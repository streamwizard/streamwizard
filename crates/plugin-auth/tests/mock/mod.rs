// SPDX-License-Identifier: MIT
//! A hand-written HTTP/1.1 mock on a loopback `TcpListener` (port 0): one
//! scripted reply per connection, every request recorded.

#![allow(dead_code)]

use std::io::{ErrorKind, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::thread;
use std::time::Duration;

/// One recorded request.
#[derive(Debug, Clone)]
pub struct Req {
    pub method: String,
    pub target: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    /// The whole request as received (head and body).
    pub raw: Vec<u8>,
}

impl Req {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

/// What the mock does with one connection, after reading its request.
pub enum Reply {
    /// Writes these bytes, then closes.
    Bytes(Vec<u8>),
    /// Never answers; holds the connection until the client closes it.
    Hang,
    /// Writes these bytes after a delay, then closes.
    After(Duration, Vec<u8>),
}

pub struct Mock {
    pub addr: SocketAddr,
    reqs: Receiver<Req>,
    closed: Arc<AtomicBool>,
}

/// The port stays this mock's until the mock is dropped: a late request of
/// its own client can never reach another test's mock on a reused port.
impl Drop for Mock {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::SeqCst);
        // Wakes the accept loop.
        let _ = TcpStream::connect_timeout(&self.addr, Duration::from_millis(200));
    }
}

impl Mock {
    /// Serves `replies`, one per accepted connection. After the last one it
    /// keeps the port and closes every further connection at once, without
    /// recording it (the client sees a transport error), until the mock is
    /// dropped.
    pub fn start(replies: Vec<Reply>) -> Mock {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = channel();
        let closed = Arc::new(AtomicBool::new(false));
        let flag = closed.clone();
        thread::spawn(move || serve(listener, replies, tx, flag));
        Mock {
            addr,
            reqs: rx,
            closed,
        }
    }

    /// A port where every connection is closed at once: a transport error
    /// for each request, and the port cannot be reused by anything else.
    pub fn dead() -> Mock {
        Self::start(Vec::new())
    }

    /// One scripted reply.
    pub fn once(reply: Vec<u8>) -> Mock {
        Self::start(vec![Reply::Bytes(reply)])
    }

    pub fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    /// The next recorded request (waits up to 5 s).
    pub fn request(&self) -> Req {
        self.reqs
            .recv_timeout(Duration::from_secs(5))
            .expect("the mock got no request")
    }

    /// Whether another request arrived (waits briefly).
    pub fn no_more_requests(&self) -> bool {
        self.no_request_within(Duration::from_millis(50))
    }

    /// True when no request arrives within `d`.
    pub fn no_request_within(&self, d: Duration) -> bool {
        self.reqs.recv_timeout(d).is_err()
    }

    /// The next recorded request, or `None` after `d`.
    pub fn request_within(&self, d: Duration) -> Option<Req> {
        self.reqs.recv_timeout(d).ok()
    }
}

fn serve(listener: TcpListener, replies: Vec<Reply>, tx: Sender<Req>, closed: Arc<AtomicBool>) {
    serve_script(&listener, replies, tx, &closed);
    // The script is over: hold the port, close whatever still connects.
    while !closed.load(Ordering::SeqCst) {
        if listener.accept().is_err() {
            return;
        }
    }
}

fn serve_script(listener: &TcpListener, replies: Vec<Reply>, tx: Sender<Req>, closed: &AtomicBool) {
    for reply in replies {
        let Ok((mut stream, _)) = listener.accept() else {
            return;
        };
        if closed.load(Ordering::SeqCst) {
            return;
        }
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let Some(req) = read_request(&mut stream) else {
            continue;
        };
        let _ = tx.send(req);
        let reply = match reply {
            Reply::After(d, bytes) => {
                thread::sleep(d);
                Reply::Bytes(bytes)
            }
            r => r,
        };
        match reply {
            Reply::After(..) => unreachable!(),
            Reply::Bytes(bytes) => {
                // The client may stop reading early (oversized answers).
                let _ = stream.write_all(&bytes);
                let _ = stream.flush();
                let _ = stream.shutdown(Shutdown::Write);
                // Let the client read to EOF before the socket is dropped.
                let mut sink = [0u8; 1024];
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                while matches!(stream.read(&mut sink), Ok(n) if n > 0) {}
            }
            Reply::Hang => {
                let mut sink = [0u8; 1024];
                while matches!(stream.read(&mut sink), Ok(n) if n > 0) {}
            }
        }
    }
}

fn read_request(stream: &mut TcpStream) -> Option<Req> {
    let mut raw = Vec::new();
    let mut buf = [0u8; 4096];
    let head_end = loop {
        if let Some(i) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            break i + 4;
        }
        if raw.len() > 64 * 1024 {
            return None;
        }
        match stream.read(&mut buf) {
            Ok(0) => return None,
            Ok(n) => raw.extend_from_slice(&buf[..n]),
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    };
    let head = String::from_utf8(raw[..head_end].to_vec()).ok()?;
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let method = first.next()?.to_owned();
    let target = first.next()?.to_owned();
    let headers: Vec<(String, String)> = lines
        .filter(|l| !l.is_empty())
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| (k.trim().to_owned(), v.trim().to_owned()))
        .collect();
    let len: usize = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
        .and_then(|(_, v)| v.parse().ok())
        .unwrap_or(0);
    while raw.len() < head_end + len {
        match stream.read(&mut buf) {
            Ok(0) => return None,
            Ok(n) => raw.extend_from_slice(&buf[..n]),
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
    let body = raw[head_end..head_end + len].to_vec();
    Some(Req {
        method,
        target,
        headers,
        body,
        raw,
    })
}

/// A complete response with `Content-Length` and `Connection: close`.
pub fn response(status: u16, headers: &[(&str, &str)], body: &[u8]) -> Vec<u8> {
    let mut out = format!("HTTP/1.1 {status} X\r\n");
    for (k, v) in headers {
        out.push_str(&format!("{k}: {v}\r\n"));
    }
    out.push_str(&format!(
        "Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    ));
    let mut out = out.into_bytes();
    out.extend_from_slice(body);
    out
}

/// A JSON response.
pub fn json(status: u16, body: &str) -> Vec<u8> {
    response(
        status,
        &[
            ("Content-Type", "application/json"),
            ("Cache-Control", "no-store"),
        ],
        body.as_bytes(),
    )
}

/// A response without `Content-Length`: the body ends when the connection
/// closes.
pub fn response_until_close(status: u16, body: &[u8]) -> Vec<u8> {
    let mut out = format!(
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n"
    )
    .into_bytes();
    out.extend_from_slice(body);
    out
}
