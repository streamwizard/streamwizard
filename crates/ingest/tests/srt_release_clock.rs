//! SWIRL-145: the SRT output's MPEG-TS on the ingest's release clock. A
//! fake phone whose whole clock runs 100 ppm fast (`clock_ppm`: capture
//! timestamps, its sender's clock, its pacing) streams at speed 1 through a
//! real ingest to an SRT caller like OBS's Media Source, which records when
//! each PES arrived and its PTS. A player plays PTS at its own clock rate,
//! so the PTS must run at the arrival (ingest) rate: slope 1 within 20 ppm
//! on the release clock; on capture timestamps it is the phone's +100 ppm,
//! which the second run checks to show the test sees the difference.
//!
//! `SWL_TEST_SKEW_SECS` sets the length of both runs (default 60 s; they
//! run at the same time, each with its own ingest). The `#[ignore]`d
//! `long_run_summary` is the 2 h version (`SWL_TEST_SKEW_SECS`, default
//! 7200; `SWL_TEST_SKEW_PPM`, default 100) and prints a summary:
//!
//! ```text
//! SWL_TEST_SKEW_SECS=7200 cargo test -p ingest --test srt_release_clock \
//!     -- --ignored --nocapture long_run_summary
//! ```
//!
//! `SWL_TEST_DUMP=<prefix>` writes every PES (`kind,arrival s,PTS`) to
//! `<prefix>-<run>.csv`.
//!
//! This binary installs a global log subscriber (for the ingest's clock
//! sync drift in `session stats`); the tests tell their lines apart by
//! session id.

mod common;

use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use common::*;
use ingest::fake_phone::{self, MediaFrame};
use ingest::media::{AAC_FRAME_SAMPLES, AudioSpecificConfig};
use ingest::session::SessionId;
use ingest::ts::{PID_AUDIO, PID_VIDEO, TimestampMode};
use protocol::FrameType;
use srt::{ErrorKind, Options, SrtSocket};
use wiremock::MockServer;
#[path = "srt_release_clock/runs.rs"]
mod runs;

// ----- logs -----

/// Collects the log output of the test binary.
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

fn logs() -> &'static LogSink {
    static SINK: OnceLock<LogSink> = OnceLock::new();
    SINK.get_or_init(|| {
        let sink = LogSink::default();
        tracing::subscriber::set_global_default(
            tracing_subscriber::fmt()
                .with_writer(sink.clone())
                .with_ansi(false)
                .finish(),
        )
        .expect("no other global subscriber in this test binary");
        sink
    })
}

/// The value of `name=` in a log line.
fn field<'a>(line: &'a str, name: &str) -> Option<&'a str> {
    let key = format!(" {name}=");
    let start = line.find(&key)? + key.len();
    line[start..].split_whitespace().next()
}

/// The ingest's estimate of the phone clock's drift (ClockSync, ppm) in the
/// last `session stats` line of `id` that has one.
fn clock_sync_drift_ppm(id: SessionId) -> Option<f64> {
    let log = String::from_utf8_lossy(&logs().0.lock().unwrap()).into_owned();
    let session = format!("session={id}");
    log.lines()
        .filter(|l| l.contains("session stats") && l.contains(&session))
        .rev()
        .find_map(|l| field(l, "clock_sync_drift_ppm")?.parse().ok())
}

// ----- media -----

/// `secs` of the fixture's video looped (keyframes, configs and all, its
/// 5 s period) with audio that stays sample-continuous across the loops
/// (the fixture's AAC frames cycled, timestamps from the sample count), as
/// a phone sends it: `AUDIO_CONFIG` before every `VIDEO_CONFIG`, video
/// first on equal timestamps.
fn continuous_av(secs: u64) -> Vec<MediaFrame> {
    let one = fixture_frames();
    let video: Vec<&MediaFrame> = one
        .iter()
        .filter(|f| {
            matches!(
                f.frame_type,
                FrameType::VideoConfig | FrameType::VideoKey | FrameType::VideoDelta
            )
        })
        .collect();
    let audio: Vec<&MediaFrame> = one
        .iter()
        .filter(|f| f.frame_type == FrameType::Audio)
        .collect();
    let asc_bytes = one
        .iter()
        .find(|f| f.frame_type == FrameType::AudioConfig)
        .expect("fixture has audio")
        .data
        .clone();
    let rate = u64::from(
        AudioSpecificConfig::parse(&asc_bytes)
            .unwrap()
            .sample_rate(),
    );
    let pictures = video
        .iter()
        .filter(|f| f.frame_type != FrameType::VideoConfig)
        .count() as u64;
    let period_us = pictures * 1_000_000 / 30;
    let end_us = secs * 1_000_000;
    let mut v = Vec::new();
    'loops: for n in 0.. {
        for f in &video {
            let ts_us = f.ts_us + n * period_us;
            if ts_us >= end_us {
                break 'loops;
            }
            v.push(MediaFrame {
                frame_type: f.frame_type,
                ts_us,
                data: f.data.clone(),
            });
        }
    }
    let samples = u64::from(AAC_FRAME_SAMPLES);
    let a: Vec<MediaFrame> = (0..)
        .map(|i: u64| (i, i * samples * 1_000_000 / rate))
        .take_while(|&(_, ts)| ts < end_us)
        .map(|(i, ts_us)| MediaFrame {
            frame_type: FrameType::Audio,
            ts_us,
            data: audio[(i % audio.len() as u64) as usize].data.clone(),
        })
        .collect();
    let mut out = Vec::with_capacity(v.len() + a.len() + 64);
    let (mut vi, mut ai) = (v.into_iter().peekable(), a.into_iter().peekable());
    let mut first_audio = true;
    loop {
        let take_video = match (vi.peek(), ai.peek()) {
            (Some(x), Some(y)) => x.ts_us <= y.ts_us,
            (Some(_), None) => true,
            (None, Some(_)) => false,
            (None, None) => break,
        };
        let f = if take_video { vi.next() } else { ai.next() }.unwrap();
        if f.frame_type == FrameType::VideoConfig
            || (f.frame_type == FrameType::Audio && first_audio)
        {
            first_audio = false;
            out.push(MediaFrame {
                frame_type: FrameType::AudioConfig,
                ts_us: f.ts_us,
                data: asc_bytes.clone(),
            });
        }
        out.push(f);
    }
    out
}

// ----- the SRT caller -----

/// What an OBS-like SRT caller saw: when each PES started arriving and its
/// PTS (90 kHz, unwrapped: a run is far shorter than 26.5 h).
#[derive(Debug, Default)]
struct Arrivals {
    video: Vec<(Instant, u64)>,
    audio: Vec<(Instant, u64)>,
    bytes: u64,
}

struct Caller {
    stop: Arc<AtomicBool>,
    connected: Arc<AtomicBool>,
    handle: JoinHandle<Arrivals>,
}

impl Caller {
    fn start(addr: SocketAddr, stream_id: &str) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let connected = Arc::new(AtomicBool::new(false));
        let (s, c) = (stop.clone(), connected.clone());
        let options = Options {
            latency: Some(Duration::from_millis(120)),
            stream_id: Some(stream_id.to_owned()),
            connect_timeout: Some(Duration::from_secs(1)),
            recv_timeout: Some(Duration::from_millis(100)),
            ..Options::default()
        };
        let handle = std::thread::spawn(move || {
            let end = Instant::now() + Duration::from_secs(10);
            let sock = loop {
                match SrtSocket::connect(addr, &options) {
                    Ok(sock) => break sock,
                    Err(e) if e.kind() == ErrorKind::Rejected && Instant::now() < end => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(e) => panic!("SRT caller could not connect: {e}"),
                }
            };
            c.store(true, Ordering::SeqCst);
            let mut got = Arrivals::default();
            let mut buf = [0u8; 1500];
            while !s.load(Ordering::SeqCst) {
                match sock.recv(&mut buf) {
                    Ok(n) => {
                        let at = Instant::now();
                        got.bytes += n as u64;
                        for p in buf[..n].chunks(188) {
                            if let Some((pid, pts)) = pes_start(p) {
                                match pid {
                                    PID_VIDEO => got.video.push((at, pts)),
                                    PID_AUDIO => got.audio.push((at, pts)),
                                    _ => {}
                                }
                            }
                        }
                    }
                    Err(e) if e.kind() == ErrorKind::Timeout => {}
                    Err(_) => break, // closed by the ingest
                }
            }
            got
        });
        Self {
            stop,
            connected,
            handle,
        }
    }

    async fn finish(self) -> Arrivals {
        self.stop.store(true, Ordering::SeqCst);
        tokio::task::spawn_blocking(move || self.handle.join().expect("caller thread"))
            .await
            .unwrap()
    }
}

/// (PID, PTS) of a TS packet that starts a PES with a PTS.
fn pes_start(p: &[u8]) -> Option<(u16, u64)> {
    if p.len() != 188 || p[0] != 0x47 || p[1] & 0x40 == 0 {
        return None;
    }
    let pid = (u16::from(p[1] & 0x1f) << 8) | u16::from(p[2]);
    let afc = (p[3] >> 4) & 3;
    if afc & 1 == 0 {
        return None;
    }
    let pos = if afc & 2 != 0 {
        5 + usize::from(p[4])
    } else {
        4
    };
    let h = p.get(pos..pos + 14)?;
    if h[..3] != [0, 0, 1] || h[7] & 0x80 == 0 {
        return None;
    }
    let t = &h[9..14];
    Some((
        pid,
        (u64::from(t[0] >> 1) & 7) << 30
            | u64::from(t[1]) << 22
            | u64::from(t[2] >> 1) << 15
            | u64::from(t[3]) << 7
            | u64::from(t[4] >> 1),
    ))
}

// ----- one run -----

/// The median of `v` (sorts it), 0 when empty.
fn median(v: &mut [f64]) -> f64 {
    v.sort_by(f64::total_cmp);
    v.get(v.len() / 2).copied().unwrap_or(0.0)
}

/// The `q` quantile of `v` (sorts it), 0 when empty.
fn quantile(v: &mut [f64], q: f64) -> f64 {
    v.sort_by(f64::total_cmp);
    let i = ((v.len() as f64 * q) as usize).min(v.len().saturating_sub(1));
    v.get(i).copied().unwrap_or(0.0)
}

/// A robust line `y = a + b·x` through `points` (in x order): `b` the
/// median slope between each point and the one half the series later,
/// `a` the median intercept. Outliers (a whole stalled bin) barely move it.
fn robust_fit(points: &[(f64, f64)]) -> (f64, f64) {
    let h = points.len() / 2;
    let mut slopes: Vec<f64> = (0..points.len() - h)
        .filter_map(|i| {
            let ((x0, y0), (x1, y1)) = (points[i], points[i + h]);
            (x1 > x0).then(|| (y1 - y0) / (x1 - x0))
        })
        .collect();
    let b = median(&mut slopes);
    let mut a: Vec<f64> = points.iter().map(|(x, y)| y - b * x).collect();
    (median(&mut a), b)
}

#[derive(Debug)]
struct RunResult {
    /// PTS (s) over arrival (s) of the video after the warm-up: (slope - 1)
    /// in ppm. From the lower envelope (the PES with the least delay in each
    /// second of arrival time): a stall of the test process (a loaded
    /// machine) only delays arrivals, so it does not move the envelope.
    slope_ppm: f64,
    /// Arrival minus PTS (relative, ms) of the envelope, median over the
    /// first and the last 5 s: how far the stream drifts against the
    /// caller's clock.
    delay_start_ms: f64,
    delay_end_ms: f64,
    /// Seconds whose least delay is over 20 ms above the envelope line
    /// (the process or the network stalled for that whole second).
    stalled_seconds: usize,
    /// Audio PTS minus the envelope line at its arrival (ms): the A/V
    /// offset a player shows, plus arrival jitter (stalls only make it
    /// more negative).
    av_median_ms: f64,
    av_p5_ms: f64,
    av_p95_ms: f64,
    av_min_ms: f64,
    av_max_ms: f64,
    clock_sync_drift_ppm: Option<f64>,
    stats: ingest::StatsSnapshot,
    video_pes: usize,
    audio_pes: usize,
}
