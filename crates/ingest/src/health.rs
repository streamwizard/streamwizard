//! Health endpoint of `ingest serve` (SWIRL-151).
//!
//! `GET /health` on `SWL_HEALTH_LISTEN` (default `127.0.0.1:8091`, `off`
//! disables it) answers one JSON object: `status`, version, the
//! dispatcher's heartbeat age, the alert fields below and every counter
//! (`server`: [`StatsSnapshot`], `control`: the stats bridge's). 200 with
//! `"status":"ok"` while the dispatcher ran its 100 ms heartbeat within
//! [`HUNG_AFTER`]; 503 with `"status":"hung"` otherwise. A process that does
//! not answer at all (stopped, frozen, runtime blocked) fails the caller's
//! timeout. Bind it to loopback or a private network only: it is plain
//! HTTP without auth (counters only, no keys or session ids).
//!
//! Alert fields (for the alerter's `ingest.*` rules; ingest-control used
//! to sample them into Influx's `host_system`, SWIRL-421 removed it; now
//! the same values go to ws-server in a `node_health` frame every 10 s
//! while [`Gauges::healthy`], [`ws_report`](crate::ws_report), SWIRL-424):
//! - `clock_drift_ppm_max`, `clock_error_ms_max`: the worst |drift| and
//!   |offset error| of the phone sessions' playout clocks (each session
//!   records once per second) over the current and the previous 10 s
//!   window, so a reader every 10 s at any offset sees every spike; `null`
//!   without a phone session in them. Reading does not reset them. A
//!   session whose drift is out of the clock sync's range (SWIRL-334: no
//!   playout drift, the sync's fit held at its ±1000 ppm cap) counts with
//!   1000 ppm.
//! - `sessions_refused_full`: phone session ids refused because the session
//!   table or the key ring was full, once per id (a 256-entry memory, so a
//!   phone that keeps sending counts once); not a slow rest-api (lookups in
//!   flight) or a full negative cache. Total since start.
//! - `lookup_failures`: rest-api lookups and re-checks (phone sessions and
//!   plugin connections) that got no usable answer (unreachable, timeout,
//!   5xx, 401/403, out of contract; not 404s, expired sessions or 429s).
//!   Total since start.
//!
//! Session gauges (SWIRL-427):
//! - `sessions_running`: the sessions running on this ingest now, what a
//!   drain cuts: phone sessions until their task ends (a phone silent in a
//!   tunnel counts until its idle timeout), SRT and SRTLA senders from
//!   their accept (an open at rest-api in flight included) to their end.
//!   The node's `swl-ingest.sh` reads it through `ingest health --json`.
//! - `control.sessions_open`: the session reports running now (sessions
//!   open at rest-api, or being opened). Fewer than `sessions_running`
//!   while a phone is silent past the report gap (5 s) or an SRT sender's
//!   open is in flight.
//!
//! `ingest serve` always has a stats bridge; `control` is `null` only when
//! [`serve`] is given none (tests).
//!
//! Every read is an atomic load: nothing here takes a lock of the
//! dispatcher or a session. At most [`MAX_CONNS`] connections are answered
//! at once; a further one waits up to [`SLOT_WAIT`] for a slot, and each
//! has [`IO_TIMEOUT`], so idle connections cannot starve the probes.
//! Consumers: Docker's healthcheck (`ingest health`, [`probe`]) and
//! `ingest health --json`, which prints the body.

use std::io::{self, Read, Write};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use protocol::{ClockEstimate, ClockHealth};
use serde::Serialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;

use crate::server::{ServerStats, StatsSnapshot};
use crate::session::{ConfigError, LookupError};
use crate::stats_bridge::{ControlStats, ControlStatsSnapshot};

pub const ENV_HEALTH_LISTEN: &str = "SWL_HEALTH_LISTEN";
pub const DEFAULT_HEALTH_LISTEN: &str = "127.0.0.1:8091";
/// A dispatcher heartbeat older than this is a hung ingest.
pub const HUNG_AFTER: Duration = Duration::from_secs(5);
/// Window of the clock gauges.
const CLOCK_WINDOW_MS: u64 = 10_000;
/// Connections answered at once.
pub const MAX_CONNS: usize = 16;
/// How long a connection waits for a slot before it is closed unanswered.
pub const SLOT_WAIT: Duration = Duration::from_secs(1);
/// Read and write budget of one connection.
pub const IO_TIMEOUT: Duration = Duration::from_millis(500);
/// Session ids remembered by [`Gauges::first_refusal`].
const REFUSED_IDS: usize = 256;

/// `SWL_HEALTH_LISTEN` from `lookup`: `None` when `off`.
pub fn listen_from_lookup(
    lookup: impl Fn(&str) -> Option<String>,
) -> Result<Option<SocketAddr>, ConfigError> {
    let raw = lookup(ENV_HEALTH_LISTEN).filter(|s| !s.trim().is_empty());
    match raw.as_deref().map(str::trim) {
        Some("off") => Ok(None),
        v => v
            .unwrap_or(DEFAULT_HEALTH_LISTEN)
            .parse()
            .map(Some)
            .map_err(|_| ConfigError::Invalid {
                var: ENV_HEALTH_LISTEN,
                reason: "expected an address like 127.0.0.1:8091, or off",
            }),
    }
}

/// The process's monotonic origin of the gauges' millisecond stamps.
fn ms_at(t: Instant) -> u64 {
    static ORIGIN: OnceLock<Instant> = OnceLock::new();
    t.saturating_duration_since(*ORIGIN.get_or_init(Instant::now))
        .as_millis() as u64
}

/// Whether a rest-api lookup or re-check error counts in `lookup_errors`:
/// no usable answer, not a 429 or an expired session.
pub(crate) fn lookup_error(e: &LookupError) -> bool {
    !matches!(e, LookupError::RateLimited { .. } | LookupError::Expired)
}

/// Liveness, clock gauges and refused ids, in [`ServerStats::health`].
pub struct Gauges {
    /// [`ms_at`] of the dispatcher's last heartbeat.
    beat_ms: AtomicU64,
    /// Per window parity: `window << 32 | worst value` (|ppm|, |µs|
    /// saturated to u32).
    clock_drift: [AtomicU64; 2],
    clock_error: [AtomicU64; 2],
    /// Recently refused session ids, by hash.
    refused: [AtomicU64; REFUSED_IDS],
}

impl Default for Gauges {
    fn default() -> Self {
        Self {
            beat_ms: AtomicU64::new(ms_at(Instant::now())),
            clock_drift: Default::default(),
            clock_error: Default::default(),
            refused: std::array::from_fn(|_| AtomicU64::new(0)),
        }
    }
}

impl std::fmt::Debug for Gauges {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Gauges")
            .field("beat_ms", &self.beat_ms)
            .field("clock_drift", &self.clock_drift)
            .field("clock_error", &self.clock_error)
            .finish_non_exhaustive()
    }
}

/// Window number of `now`; from 2 on, so the initial 0 is never current or
/// previous.
fn window(now: Instant) -> u64 {
    ms_at(now) / CLOCK_WINDOW_MS + 2
}

fn record_max(slots: &[AtomicU64; 2], window: u64, v: u64) {
    let slot = &slots[(window % 2) as usize];
    let v = v.min(u64::from(u32::MAX));
    let _ = slot.try_update(Ordering::Relaxed, Ordering::Relaxed, |old| {
        let kept = if old >> 32 == window {
            old & 0xffff_ffff
        } else {
            0
        };
        Some(window << 32 | kept.max(v))
    });
}

/// The worst value of the current and the previous window.
fn read_max(slots: &[AtomicU64; 2], window: u64) -> Option<u64> {
    slots
        .iter()
        .map(|s| s.load(Ordering::Relaxed))
        .filter(|old| (old >> 32) + 1 >= window)
        .map(|old| old & 0xffff_ffff)
        .max()
}

impl Gauges {
    /// The dispatcher ran at `now`.
    pub fn beat(&self, now: Instant) {
        self.beat_ms.store(ms_at(now), Ordering::Relaxed);
    }

    pub fn beat_age(&self, now: Instant) -> Duration {
        Duration::from_millis(ms_at(now).saturating_sub(self.beat_ms.load(Ordering::Relaxed)))
    }

    /// The dispatcher beat within [`HUNG_AFTER`]: `/health` answers 200,
    /// and the `node_health` frame goes out (SWIRL-424).
    pub fn healthy(&self, now: Instant) -> bool {
        self.beat_age(now) <= HUNG_AFTER
    }

    /// One phone session's playout clock (and its clock sync) at `now`.
    pub fn clock(&self, now: Instant, h: ClockHealth, sync: Option<ClockEstimate>) {
        let w = window(now);
        // SWIRL-334: a clock out of the clock sync's range has no playout
        // drift; the sync's capped drift (1000 ppm) stands in, past the
        // `ingest.clock_drift` alert's crit.
        let drift = h.drift_ppm.map(i64::unsigned_abs).or_else(|| {
            sync.filter(|e| e.drift_out_of_range)
                .map(|e| e.drift_ppm.abs() as u64)
        });
        if let Some(ppm) = drift {
            record_max(&self.clock_drift, w, ppm);
        }
        record_max(&self.clock_error, w, h.offset_error_us.unsigned_abs());
    }

    /// `true` the first time `id` is refused (as far as the 256-entry
    /// memory reaches: a colliding id makes it count again).
    pub fn first_refusal(&self, id: u64) -> bool {
        let i = (id.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 56) as usize % REFUSED_IDS;
        self.refused[i].swap(id, Ordering::Relaxed) != id
    }

    /// Worst |drift| (ppm) and |offset error| (µs) over the current and the
    /// previous window.
    pub fn clock_worst(&self, now: Instant) -> (Option<u64>, Option<u64>) {
        let w = window(now);
        (
            read_max(&self.clock_drift, w),
            read_max(&self.clock_error, w),
        )
    }
}

/// `clock_error_ms_max` from [`Gauges::clock_worst`]'s µs: ms, one decimal.
pub(crate) fn clock_error_ms(us: u64) -> f64 {
    (us as f64 / 100.0).round() / 10.0
}

#[derive(Serialize)]
struct Body {
    status: &'static str,
    version: &'static str,
    protocol: u8,
    dispatcher_beat_age_ms: u64,
    clock_drift_ppm_max: Option<u64>,
    clock_error_ms_max: Option<f64>,
    sessions_refused_full: u64,
    lookup_failures: u64,
    sessions_running: u64,
    server: StatsSnapshot,
    control: Option<ControlStatsSnapshot>,
}

/// Status line and JSON body of `/health` at `now`.
fn health(
    stats: &ServerStats,
    control: Option<&ControlStats>,
    now: Instant,
) -> (&'static str, String) {
    let age = stats.health.beat_age(now);
    let hung = !stats.health.healthy(now);
    let (drift, error_us) = stats.health.clock_worst(now);
    let s = stats.snapshot();
    let body = Body {
        status: if hung { "hung" } else { "ok" },
        version: env!("CARGO_PKG_VERSION"),
        protocol: protocol::PROTOCOL_VERSION,
        dispatcher_beat_age_ms: age.as_millis() as u64,
        clock_drift_ppm_max: drift,
        clock_error_ms_max: error_us.map(clock_error_ms),
        sessions_refused_full: s.sessions_refused_full,
        lookup_failures: s.lookup_errors,
        sessions_running: s.sessions_running,
        server: s,
        control: control.map(ControlStats::snapshot),
    };
    let json = serde_json::to_string(&body).unwrap_or_else(|_| "{}".to_owned());
    let status = if hung {
        "503 Service Unavailable"
    } else {
        "200 OK"
    };
    (status, json)
}

/// Answers `/health` on `listener` until the task is dropped.
pub async fn serve(
    listener: TcpListener,
    stats: Arc<ServerStats>,
    control: Option<Arc<ControlStats>>,
) {
    let slots = Arc::new(Semaphore::new(MAX_CONNS));
    loop {
        let mut conn = match listener.accept().await {
            Ok((conn, _)) => conn,
            // Out of descriptors and the like: do not spin.
            Err(_) => {
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        // Waiting here holds back the next accepts too; they queue in the
        // backlog meanwhile.
        let Ok(Ok(slot)) = tokio::time::timeout(SLOT_WAIT, slots.clone().acquire_owned()).await
        else {
            continue;
        };
        let (stats, control) = (stats.clone(), control.clone());
        tokio::spawn(async move {
            let _ = tokio::time::timeout(IO_TIMEOUT, answer(&mut conn, &stats, control.as_deref()))
                .await;
            drop(slot);
        });
    }
}

async fn answer(
    conn: &mut TcpStream,
    stats: &ServerStats,
    control: Option<&ControlStats>,
) -> io::Result<()> {
    let mut buf = [0u8; 1024];
    let mut n = 0;
    while n < buf.len() && !buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
        match conn.read(&mut buf[n..]).await? {
            0 => break,
            r => n += r,
        }
    }
    let line = buf[..n].split(|&b| b == b'\r').next().unwrap_or_default();
    let (status, body) = if line.starts_with(b"GET /health ") {
        health(stats, control, Instant::now())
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

/// Where a local probe reaches a listener on `addr` (an unspecified
/// address becomes loopback).
pub fn local(addr: SocketAddr) -> SocketAddr {
    match addr {
        SocketAddr::V4(a) if a.ip().is_unspecified() => ([127, 0, 0, 1], a.port()).into(),
        SocketAddr::V6(a) if a.ip().is_unspecified() => {
            (std::net::Ipv6Addr::LOCALHOST, a.port()).into()
        }
        a => a,
    }
}

/// Blocking `GET /health` (Docker's healthcheck, `ingest health`): the
/// body on a 200 within `timeout`, else the status line or why there was
/// none.
pub fn probe(addr: SocketAddr, timeout: Duration) -> Result<String, String> {
    let run = || -> io::Result<String> {
        let mut s = std::net::TcpStream::connect_timeout(&addr, timeout)?;
        s.set_read_timeout(Some(timeout))?;
        s.set_write_timeout(Some(timeout))?;
        s.write_all(b"GET /health HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n")?;
        let mut out = String::new();
        s.take(64 * 1024).read_to_string(&mut out)?;
        Ok(out)
    };
    let reply = run().map_err(|e| match e.kind() {
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut => {
            format!("no answer from {addr} within {timeout:?}")
        }
        _ => format!("{addr}: {e}"),
    })?;
    let status = reply.lines().next().unwrap_or_default();
    if status.starts_with("HTTP/1.1 200") {
        let body = reply.split_once("\r\n\r\n").map_or("", |(_, b)| b);
        Ok(body.to_owned())
    } else {
        Err(status.to_owned())
    }
}

#[cfg(test)]
mod tests;
