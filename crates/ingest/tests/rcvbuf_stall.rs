//! SWIRL-268: the ingest does not run for 1 s while a sender pushes
//! 6 Mbit/s at its phone socket (127.0.0.1, ephemeral port). With the
//! receive buffer it asks for (`SWL_UDP_RCVBUF_MIB`, 8 MiB) nothing is lost
//! to the socket buffer; the dispatcher logs the stall with its length;
//! the kernel's drop count of the socket is exact (sent = read + dropped).
//!
//! The no-loss part needs `net.core.rmem_max` of at least the asked size
//! on the host (a host-wide sysctl, not settable per container). When the
//! kernel grants less, that part is skipped with a `SKIPPED` message on
//! stderr (`cargo test -- --nocapture` shows it); the stall line and the
//! drop count are still checked, with real drops when the grant is too small
//! for the pause. Set
//! `SWL_TEST_REQUIRE_RCVBUF=1` to fail instead of skipping (a host that is
//! set up for it).
//!
//! The pause is real: the test blocks the only thread of its
//! current-thread runtime, which runs the ingest. The sender is its own OS
//! thread. This binary installs a global log subscriber, so it holds a
//! single test.

mod common;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::*;
use wiremock::MockServer;

/// 6 Mbit/s in 1200-byte datagrams: 625 per second.
const DATAGRAM: usize = 1200;
const RATE_BPS: u64 = 6_000_000;
/// Sending time: 200 ms before the pause, the 1 s pause, and after.
const SEND_FOR: Duration = Duration::from_millis(1500);
const PAUSE: Duration = Duration::from_secs(1);

#[derive(Clone, Default)]
struct LogSink(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for LogSink {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for LogSink {
    type Writer = LogSink;
    fn make_writer(&'a self) -> LogSink {
        self.clone()
    }
}

/// The value of `key=` in `line`.
fn field(line: &str, key: &str) -> Option<u64> {
    let rest = &line[line.find(&format!(" {key}="))? + key.len() + 2..];
    rest.split(|c: char| !c.is_ascii_digit())
        .next()?
        .parse()
        .ok()
}

#[tokio::test(flavor = "current_thread")]
async fn one_second_pause_at_6_mbps_loses_nothing_to_the_socket_buffer() {
    let sink = LogSink::default();
    tracing::subscriber::set_global_default(
        tracing_subscriber::fmt()
            .with_writer(sink.clone())
            .with_ansi(false)
            .finish(),
    )
    .expect("no other global subscriber in this test binary");
    let seen = || String::from_utf8_lossy(&sink.0.lock().unwrap()).into_owned();

    let mock = MockServer::start().await;
    let ingest = TestIngest::start("rcvbuf-stall", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
    })
    .await;
    let asked = ingest::ServerConfig::default().udp_rcvbuf_bytes as u64;
    let granted = ingest.snap().udp_rcvbuf_bytes;
    eprintln!("receive buffer: asked {asked} bytes, granted {granted} bytes");

    let to = ingest.addr;
    let sender = std::thread::spawn(move || {
        let sock = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        // Session id 0: the dispatcher counts and drops it, no lookup.
        let payload = [0u8; DATAGRAM];
        let every = Duration::from_secs_f64(DATAGRAM as f64 * 8.0 / RATE_BPS as f64);
        let start = Instant::now();
        let mut sent = 0u64;
        while start.elapsed() < SEND_FOR {
            let due = start + every * sent as u32;
            if let Some(wait) = due.checked_duration_since(Instant::now()) {
                std::thread::sleep(wait);
            }
            sock.send_to(&payload, to).expect("loopback send");
            sent += 1;
        }
        sent
    });

    tokio::time::sleep(Duration::from_millis(200)).await;
    let before = ingest.snap().datagrams_in;
    assert!(before > 0, "the ingest reads before the pause");
    // The pause: nothing on this runtime runs, the ingest included.
    std::thread::sleep(PAUSE);
    while !sender.is_finished() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let sent = sender.join().expect("sender thread");
    let stats = ingest.stats.clone();
    // Read what the kernel kept; the drop count is read once per second.
    wait_for(Duration::from_secs(4), || {
        let s = stats.snapshot();
        s.datagrams_in + s.socket_drops == sent
    })
    .await;
    let s = ingest.snap();
    let log = seen();
    ingest.stop().await;
    eprintln!(
        "sent {sent}, read {}, kernel drops {}, dispatcher stalls {}, longest {} ms",
        s.datagrams_in, s.socket_drops, s.dispatcher_stalls, s.stall_max_ms
    );

    // The stall is logged with its length.
    let stall = log
        .lines()
        .find(|l| l.contains("event loop woke late") && l.contains("event_loop=\"dispatcher\""))
        .unwrap_or_else(|| panic!("no stall line in:\n{log}"));
    eprintln!("{stall}");
    let late = field(stall, "late_ms").expect("late_ms");
    assert!(late >= 850, "a 1 s pause is at least 850 ms late: {stall}");
    assert!(s.dispatcher_stalls >= 1);
    assert!(s.stall_max_ms >= 850);

    // The kernel's count is exact: every datagram was read or dropped.
    assert_eq!(
        s.datagrams_in + s.socket_drops,
        sent,
        "read {} + dropped {} != sent {sent}",
        s.datagrams_in,
        s.socket_drops
    );

    if granted < asked {
        // A grant that can't hold the pause's data must have dropped some. One
        // in between (GitHub's runners: 2 MiB) may hold all of it.
        let paused_bytes = RATE_BPS / 8 * PAUSE.as_secs();
        assert!(
            s.socket_drops > 0 || granted >= paused_bytes,
            "a {granted}-byte buffer dropped during a pause of {paused_bytes} bytes"
        );
        assert!(
            s.socket_drops == 0 || log.contains("kernel dropped datagrams of the phone socket"),
            "the drops are logged:\n{log}"
        );
        assert!(
            log.contains("net.core.rmem_max"),
            "the short grant is named:\n{log}"
        );
        let msg = format!(
            "SKIPPED (no-loss check of SWIRL-268): the kernel granted a {granted}-byte receive buffer of \
             {asked} asked (net.core.rmem_max is lower); {} of {sent} datagrams were dropped. \
             Raise it on the host: sysctl -w net.core.rmem_max={asked}",
            s.socket_drops
        );
        if std::env::var("SWL_TEST_REQUIRE_RCVBUF").is_ok_and(|v| v == "1") {
            panic!("{msg}");
        }
        eprintln!("{msg}");
        return;
    }
    assert_eq!(s.socket_drops, 0, "nothing dropped by the kernel");
    assert_eq!(s.datagrams_in, sent, "every datagram read after the pause");
}
