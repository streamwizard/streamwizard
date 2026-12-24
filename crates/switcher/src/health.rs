//! `GET /health` on `SWITCHER_HEALTH_LISTEN`: 200 with the commit it was
//! built from, the feed state, the number of users, the last sample's age,
//! bad frames and the command delay (last and maximum, decision to answer);
//! 503 until configs were loaded once. `status` is `ok` only when it
//! switches for real, `dry_run` in test mode (also a 200: the container is
//! fine). Plain HTTP without auth: keep it on loopback or a private network.
//! Counters only: no user ids, keys or tokens.

use std::collections::HashSet;
use std::io::{self, Read, Write};
use std::net::SocketAddr;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tracing::{info, warn};

use crate::clock::Clock;

/// Distinct bad-frame reasons logged (each once).
const REASONS_MAX: usize = 32;

#[derive(Debug, Default)]
pub struct Health {
    pub dry_run: bool,
    pub commit: String,
    pub feed_up: AtomicBool,
    pub configs_loaded: AtomicBool,
    pub users: AtomicU64,
    /// Monotonic ms of the last sample, 0: none yet.
    pub last_sample_at: AtomicU64,
    pub bad_frames: AtomicU64,
    pub delay_last_ms: AtomicU64,
    pub delay_max_ms: AtomicU64,
    pub switches: AtomicU64,
    logged: Mutex<HashSet<&'static str>>,
}

impl Health {
    pub fn new(dry_run: bool) -> Self {
        Self {
            dry_run,
            commit: read_commit(Path::new("/commit")),
            ..Self::default()
        }
    }

    /// Counts a frame that did not parse; logs each reason once.
    pub fn bad_frame(&self, reason: &'static str) {
        self.bad_frames.fetch_add(1, Ordering::Relaxed);
        let mut seen = self.logged.lock().unwrap_or_else(|e| e.into_inner());
        if seen.len() < REASONS_MAX && seen.insert(reason) {
            warn!(
                reason,
                "skipped a feed frame that does not parse (counted in /health)"
            );
        }
    }

    pub fn delay(&self, ms: u64) {
        self.delay_last_ms.store(ms, Ordering::Relaxed);
        self.delay_max_ms.fetch_max(ms, Ordering::Relaxed);
        self.switches.fetch_add(1, Ordering::Relaxed);
    }

    /// (status line, body) at `now` (monotonic ms).
    pub fn report(&self, now: u64) -> (&'static str, String) {
        let loaded = self.configs_loaded.load(Ordering::Relaxed);
        let last = self.last_sample_at.load(Ordering::Relaxed);
        let switches = self.switches.load(Ordering::Relaxed);
        let delay = |a: &AtomicU64| (switches > 0).then(|| a.load(Ordering::Relaxed));
        let status = match (loaded, self.dry_run) {
            (false, _) => "configs_not_loaded",
            (true, true) => "dry_run",
            (true, false) => "ok",
        };
        let body = json!({
            "status": status,
            "commit": self.commit,
            "dry_run": self.dry_run,
            "feed": if self.feed_up.load(Ordering::Relaxed) { "up" } else { "down" },
            "users": self.users.load(Ordering::Relaxed),
            "last_sample_age_ms": (last > 0).then(|| now.saturating_sub(last)),
            "bad_frames": self.bad_frames.load(Ordering::Relaxed),
            "command_delay_ms": {
                "last": delay(&self.delay_last_ms),
                "max": delay(&self.delay_max_ms),
                "switches": switches,
            },
        });
        let status = if loaded {
            "200 OK"
        } else {
            "503 Service Unavailable"
        };
        (status, body.to_string())
    }
}

/// The commit the image build wrote to `path` (`scripts/docker/source-commit.sh`),
/// or "unknown", as outside an image.
fn read_commit(path: &Path) -> String {
    std::fs::read_to_string(path)
        .map(|s| s.trim().to_owned())
        .ok()
        .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .unwrap_or_else(|| "unknown".to_owned())
}

/// Answers `/health` until the task is dropped.
pub async fn serve(listener: TcpListener, health: Arc<Health>, clock: Clock) {
    if let Ok(a) = listener.local_addr() {
        info!(addr = %a, "health on /health");
    }
    loop {
        let Ok((mut conn, _)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        let health = health.clone();
        tokio::spawn(async move {
            let _ = tokio::time::timeout(
                Duration::from_secs(2),
                answer(&mut conn, &health, clock.now()),
            )
            .await;
        });
    }
}

async fn answer(conn: &mut TcpStream, health: &Health, now: u64) -> io::Result<()> {
    let mut buf = [0u8; 1024];
    let mut n = 0;
    while n < buf.len() && !buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
        match conn.read(&mut buf[n..]).await? {
            0 => break,
            r => n += r,
        }
    }
    let (status, body) = if buf[..n].starts_with(b"GET /health ") {
        health.report(now)
    } else {
        ("404 Not Found", r#"{"error":"not found"}"#.to_owned())
    };
    let head = format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\
         connection: close\r\n\r\n",
        body.len()
    );
    conn.write_all(head.as_bytes()).await?;
    conn.write_all(body.as_bytes()).await?;
    conn.shutdown().await
}

/// Blocking `GET /health` (the Docker healthcheck): the body on a 200.
pub fn probe(addr: SocketAddr, timeout: Duration) -> Result<String, String> {
    let run = || -> io::Result<String> {
        let mut s = std::net::TcpStream::connect_timeout(&addr, timeout)?;
        s.set_read_timeout(Some(timeout))?;
        s.write_all(b"GET /health HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n")?;
        let mut out = String::new();
        s.take(64 * 1024).read_to_string(&mut out)?;
        Ok(out)
    };
    let reply = run().map_err(|e| format!("{addr}: {e}"))?;
    let body = reply.split_once("\r\n\r\n").map_or("", |(_, b)| b);
    if reply.starts_with("HTTP/1.1 200") {
        Ok(body.to_owned())
    } else {
        Err(format!(
            "{} {body}",
            reply.lines().next().unwrap_or_default()
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_commit_of_the_image() {
        let sha = "1664447f51b22c31f81abf33b41f85c77529b886";
        let file = std::env::temp_dir().join(format!("switcher-commit-{}", std::process::id()));
        std::fs::write(&file, format!("{sha}\n")).unwrap();
        assert_eq!(read_commit(&file), sha);
        std::fs::write(&file, "unknown\n").unwrap();
        assert_eq!(read_commit(&file), "unknown");
        std::fs::remove_file(&file).unwrap();
        assert_eq!(read_commit(&file), "unknown");

        let (_, body) = Health::new(true).report(0);
        assert!(body.contains(r#""commit":"unknown""#), "{body}");
    }
}
