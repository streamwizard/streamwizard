//! Bitrate control input recording (SWIRL-159, architecture §4.7).
//!
//! With `SWL_BITRATE_TRACE_DIR` set (off by default) each phone session
//! writes everything needed to run its bitrate control again offline
//! ([`crate::bitrate_replay`], `examples/bitrate-replay.rs`): every `DATA`
//! packet handed to [`BitrateControl`], every session-task step at which
//! the control changed or sent something, and what it did (targets, cuts).
//!
//! One JSON object per line in `<dir>/<session_id>-<start>.jsonl` (the
//! packet trace's naming), the kind in `"k"`. Times `t` are µs on the
//! session clock (0 = session start), as [`BitrateControl`] gets them.
//!
//! | `k` | Fields | |
//! |---|---|---|
//! | `start` | `format` (`swl-bitrate-trace`), `version` (1), `session`, `started` (RFC 3339 UTC), `max_source`, `config`, `tuning_preset` (the `SWL_BITRATE_TUNING` name; missing in older traces) | first line; `config` is the session's [`BitrateConfig`]: `enabled`, `fixed_kbps`, `limits`, `tuning` (every [`Tuning`](crate::bitrate::Tuning) field), `feedback_interval_us`, `no_target_us`, `eval_interval_us` |
//! | `d` | `t` arrival, `c` tx_counter, `s` seq, `ts` capture_ts (phone clock µs), `fs` frame_seq, `ft` frame type (1 key, 2 delta, 3 video config, 4 audio, 5 audio config), `fi` frag_index, `fc` frag_count, `l` wire_len, optional `li` link_id (left out for 0) and `dup` (`true`: a copy the session already had from another link; left out when false) | one [`DataPacket`], in the order the session handed them over, with the link and duplicate flag given to [`BitrateControl::on_data_link`] (SWIRL-36; older traces have neither: link 0, no duplicates) |
//! | `u` | `t`, optional `e` | a step: `update(t)` then `poll(t)`. Written when `update` changed something or `poll` sent a target (`e`, kbps, 0 = no target); steps that did neither changed nothing and are left out |
//! | `cut` | `applied`, `cut` | a cut of the controller ([`Cut`]: `at_us`, `queue_us`, `raw_queue_us`, `rate_short_bps`, `rate_long_bps`, `anchor_bps`, `factor`, `from_kbps`, `to_kbps`, `recut`, `loss`, `rise` (missing in older traces)); `applied` is false in fixed-target mode |
//! | `kf` | `t`, `kbps` | a keyframe request `FEEDBACK` outside `poll`, with the target it carried |
//! | `lost`, `late`, `nack` | `t` (`lost`: `n` frames) | receiver events, for context; the controller does not use them |
//! | `truncated` | `t` | the file reached its size cap; nothing but `end` follows |
//! | `end` | `t`, `dropped`, `cuts` | last line: events dropped on a full queue (a replay is only exact with 0) and the controller's cut count |
//!
//! Size: about 105 B per `DATA` line, so about 12 MB for 3 minutes at
//! 6 Mbit/s (about 650 packets/s), steps add about 0.5 MB. Capped per file
//! (`max_bytes`, default 256 MiB).
//!
//! Written off the session task, like the recordings ([`crate::recorder`]):
//! events go through a bounded queue to a writer thread of its own; on a
//! full queue an event is dropped and counted, never waited for. The writer
//! flushes every second and at the session end. No keys, secrets, tokens,
//! stream keys or addresses: only the session id (in the file name and the
//! first line, as in the packet trace), the bitrate settings and media
//! header fields.

use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use protocol::FrameType;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::sync::oneshot;
use tracing::{info, warn};

use crate::bitrate::{BitrateConfig, BitrateControl, Cut, DataPacket};
use crate::output::compact_utc;
use crate::session::SessionId;

mod reader;

pub use reader::{ReadError, TraceFile, parse, read};

/// `format` of the first line.
pub const FORMAT: &str = "swl-bitrate-trace";
/// `version` of the first line.
pub const VERSION: u32 = 1;
/// Default size cap of one file.
pub const DEFAULT_MAX_BYTES: u64 = 256 * 1024 * 1024;
/// Default queue length: about 10 s of a 6 Mbit/s stream.
pub const DEFAULT_QUEUE: usize = 8192;
const FLUSH_INTERVAL: Duration = Duration::from_secs(1);
/// How long a session end waits for the writer to close the file.
pub const FINISH_TIMEOUT: Duration = Duration::from_secs(5);

/// First line of a bitrate trace.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Header {
    pub format: String,
    pub version: u32,
    pub session: String,
    /// Wall clock at the session start, RFC 3339 UTC.
    pub started: String,
    /// Where the ceiling came from (`session` or `env_fallback`).
    pub max_source: String,
    pub config: BitrateConfig,
    /// The named tuning the session ran with (`SWL_BITRATE_TUNING`,
    /// SWIRL-209; [`crate::bitrate::PRESETS`]). `config.tuning` has every
    /// field of it. Missing in older traces.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tuning_preset: Option<String>,
}

impl Header {
    /// The same header naming the session's tuning preset.
    pub fn with_tuning_preset(mut self, name: &str) -> Self {
        self.tuning_preset = Some(name.to_owned());
        self
    }
}

/// A [`DataPacket`] as one `d` line.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PacketLine {
    pub t: u64,
    pub c: u64,
    pub s: u32,
    pub ts: u64,
    pub fs: u32,
    pub ft: u8,
    pub fi: u16,
    pub fc: u16,
    pub l: usize,
    /// The link it arrived on (SWIRL-36); left out for link 0, so a
    /// single-link line is as before.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub li: u8,
    /// A copy of a seq the session already had from another link
    /// ([`BitrateControl::on_data_link`]'s `duplicate`); left out when
    /// false.
    #[serde(default, skip_serializing_if = "is_false")]
    pub dup: bool,
}

fn is_zero(v: &u8) -> bool {
    *v == 0
}

fn is_false(v: &bool) -> bool {
    !*v
}

impl From<&DataPacket> for PacketLine {
    fn from(p: &DataPacket) -> Self {
        Self {
            t: p.arrival_us,
            c: p.tx_counter,
            s: p.seq,
            ts: p.capture_ts,
            fs: p.frame_seq,
            ft: p.frame_type.as_u8(),
            fi: p.frag_index,
            fc: p.frag_count,
            l: p.wire_len,
            li: 0,
            dup: false,
        }
    }
}

impl PacketLine {
    /// The line of a packet that arrived on `link_id`, `duplicate` as
    /// handed to [`BitrateControl::on_data_link`].
    pub fn on_link(p: &DataPacket, link_id: u8, duplicate: bool) -> Self {
        Self {
            li: link_id,
            dup: duplicate,
            ..Self::from(p)
        }
    }

    /// The packet; `None` for an unknown frame type.
    pub fn packet(&self) -> Option<DataPacket> {
        Some(DataPacket {
            arrival_us: self.t,
            tx_counter: self.c,
            seq: self.s,
            capture_ts: self.ts,
            frame_seq: self.fs,
            frame_type: FrameType::try_from(self.ft).ok()?,
            frag_index: self.fi,
            frag_count: self.fc,
            wire_len: self.l,
        })
    }
}

/// One line of a bitrate trace (see the module docs).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "k")]
pub enum Event {
    #[serde(rename = "start")]
    Start(Box<Header>),
    #[serde(rename = "d")]
    Data(PacketLine),
    #[serde(rename = "u")]
    Step {
        t: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        e: Option<u32>,
    },
    #[serde(rename = "cut")]
    Cut { applied: bool, cut: Cut },
    #[serde(rename = "kf")]
    Keyframe { t: u64, kbps: u32 },
    #[serde(rename = "lost")]
    Lost { t: u64, n: u32 },
    #[serde(rename = "late")]
    Late { t: u64 },
    #[serde(rename = "nack")]
    Nack { t: u64 },
    #[serde(rename = "truncated")]
    Truncated { t: u64 },
    #[serde(rename = "end")]
    End { t: u64, dropped: u64, cuts: u64 },
}

/// Where trace events go: the writer thread in a session, a `Vec` in
/// tests.
pub trait EventSink {
    fn event(&mut self, ev: Event);
}

impl EventSink for Vec<Event> {
    fn event(&mut self, ev: Event) {
        self.push(ev);
    }
}

/// What one session-task step of the bitrate control did.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Step {
    /// A `FEEDBACK` with this target is due ([`BitrateControl::poll`]).
    pub due: Option<u32>,
    /// The controller cut in this step.
    pub cut: Option<Cut>,
}

/// One step of the session task: [`BitrateControl::update`] then
/// [`BitrateControl::poll`] at `now_us`, recorded to `sink` (see the module
/// docs). The session task and the tests both step through this, so a
/// replay sees exactly the calls the session made.
pub fn step(bc: &mut BitrateControl, now_us: u64, sink: Option<&mut dyn EventSink>) -> Step {
    let cuts = bc.controller().cuts();
    let ran = bc.update(now_us);
    let due = bc.poll(now_us);
    let cut = (bc.controller().cuts() != cuts)
        .then(|| bc.controller().last_cut().copied())
        .flatten();
    if let Some(sink) = sink {
        if ran || due.is_some() {
            sink.event(Event::Step { t: now_us, e: due });
        }
        if let Some(cut) = cut {
            sink.event(Event::Cut {
                applied: bc.fixed_target().is_none(),
                cut,
            });
        }
    }
    Step { due, cut }
}

/// The header of a session's trace.
pub fn header(
    session: SessionId,
    started: OffsetDateTime,
    max_source: &str,
    config: &BitrateConfig,
) -> Header {
    Header {
        format: FORMAT.to_owned(),
        version: VERSION,
        session: session.to_string(),
        started: started
            .to_offset(time::UtcOffset::UTC)
            .format(&Rfc3339)
            .unwrap_or_default(),
        max_source: max_source.to_owned(),
        config: *config,
        tuning_preset: None,
    }
}

// ----- writer -----

/// Settings of one session's bitrate trace.
#[derive(Debug, Clone)]
pub struct TraceParams {
    pub dir: PathBuf,
    pub session: SessionId,
    pub started: OffsetDateTime,
    pub max_bytes: u64,
    pub queue: usize,
    pub header: Header,
}

/// What the session end passes to the writer for the `end` line.
#[derive(Debug, Clone, Copy, Default)]
struct EndInfo {
    t: u64,
    cuts: u64,
}

struct Writer {
    path: PathBuf,
    out: BufWriter<File>,
    written: u64,
    max_bytes: u64,
    truncated: bool,
    buf: Vec<u8>,
}

impl Writer {
    fn create(
        dir: &Path,
        session: SessionId,
        started: OffsetDateTime,
    ) -> io::Result<(PathBuf, File)> {
        fs::create_dir_all(dir)?;
        let base = format!("{session}-{}", compact_utc(started));
        let mut n = 0u32;
        loop {
            let name = if n == 0 {
                format!("{base}.jsonl")
            } else {
                format!("{base}-{n}.jsonl")
            };
            let path = dir.join(name);
            match File::create_new(&path) {
                Ok(f) => return Ok((path, f)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists && n < 1000 => n += 1,
                Err(e) => return Err(e),
            }
        }
    }

    /// Writes `ev`; at the cap a `truncated` line instead (once), and
    /// nothing after it unless `force`.
    fn write(&mut self, ev: &Event, force: bool) -> io::Result<()> {
        if self.truncated && !force {
            return Ok(());
        }
        self.buf.clear();
        serde_json::to_writer(&mut self.buf, ev).map_err(io::Error::other)?;
        self.buf.push(b'\n');
        let len = self.buf.len() as u64;
        if !force && self.written + len > self.max_bytes {
            self.truncated = true;
            warn!(path = %self.path.display(), "bitrate trace reached its size limit; trace stopped");
            let t = event_time(ev).unwrap_or(0);
            self.buf.clear();
            serde_json::to_writer(&mut self.buf, &Event::Truncated { t })
                .map_err(io::Error::other)?;
            self.buf.push(b'\n');
            return self.out.write_all(&self.buf);
        }
        self.written += len;
        self.out.write_all(&self.buf)
    }
}

/// The session clock time of an event, if it has one.
pub fn event_time(ev: &Event) -> Option<u64> {
    match *ev {
        Event::Start(_) => None,
        Event::Data(p) => Some(p.t),
        Event::Cut { cut, .. } => Some(cut.at_us),
        Event::Step { t, .. }
        | Event::Keyframe { t, .. }
        | Event::Lost { t, .. }
        | Event::Late { t }
        | Event::Nack { t }
        | Event::Truncated { t }
        | Event::End { t, .. } => Some(t),
    }
}

fn run_writer(
    p: TraceParams,
    rx: mpsc::Receiver<Event>,
    dropped: Arc<AtomicU64>,
    end: Arc<Mutex<Option<EndInfo>>>,
) {
    let (path, file) = match Writer::create(&p.dir, p.session, p.started) {
        Ok(f) => f,
        Err(e) => {
            warn!(session = %p.session, error = %e, "bitrate trace could not be created");
            return;
        }
    };
    info!(session = %p.session, path = %path.display(), "bitrate trace on");
    let mut w = Writer {
        path,
        out: BufWriter::new(file),
        written: 0,
        max_bytes: p.max_bytes,
        truncated: false,
        buf: Vec::with_capacity(512),
    };
    let failed = |w: &Writer, e: &io::Error| {
        warn!(session = %p.session, path = %w.path.display(), error = %e, "bitrate trace write failed; trace stopped, the stream continues");
    };
    if let Err(e) = w.write(&Event::Start(Box::new(p.header)), false) {
        failed(&w, &e);
        return;
    }
    let mut next_flush = Instant::now() + FLUSH_INTERVAL;
    loop {
        let wait = next_flush.saturating_duration_since(Instant::now());
        let r = match rx.recv_timeout(wait) {
            Ok(ev) => w.write(&ev, false),
            Err(RecvTimeoutError::Timeout) => Ok(()),
            Err(RecvTimeoutError::Disconnected) => break,
        };
        if let Err(e) = r {
            failed(&w, &e);
            return;
        }
        if Instant::now() >= next_flush {
            next_flush = Instant::now() + FLUSH_INTERVAL;
            if let Err(e) = w.out.flush() {
                failed(&w, &e);
                return;
            }
        }
    }
    let info = end
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .unwrap_or_default();
    let last = Event::End {
        t: info.t,
        dropped: dropped.load(Ordering::Relaxed),
        cuts: info.cuts,
    };
    if let Err(e) = w.write(&last, true).and_then(|()| w.out.flush()) {
        failed(&w, &e);
    }
}

/// The session's end of its bitrate trace. See the module docs.
#[derive(Debug)]
pub struct BitrateTrace {
    session: SessionId,
    tx: Option<SyncSender<Event>>,
    dropped: Arc<AtomicU64>,
    end: Arc<Mutex<Option<EndInfo>>>,
    done: oneshot::Receiver<()>,
}

impl BitrateTrace {
    /// Starts the writer thread. `None` (with a warning) if it cannot be
    /// started; the session then runs without a bitrate trace.
    pub fn start(p: TraceParams) -> Option<Self> {
        let (tx, rx) = mpsc::sync_channel(p.queue.max(1));
        let (done_tx, done) = oneshot::channel();
        let dropped = Arc::new(AtomicU64::new(0));
        let end = Arc::new(Mutex::new(None));
        let session = p.session;
        let (d, e) = (dropped.clone(), end.clone());
        let spawned = std::thread::Builder::new()
            .name("swl-bitrate-trace".to_owned())
            .spawn(move || {
                run_writer(p, rx, d, e);
                let _ = done_tx.send(());
            });
        if let Err(e) = spawned {
            warn!(session = %session, error = %e, "bitrate trace writer could not be started; no bitrate trace for this session");
            return None;
        }
        Some(Self {
            session,
            tx: Some(tx),
            dropped,
            end,
            done,
        })
    }

    /// Events dropped because the queue was full.
    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }

    /// Writes the `end` line and waits for the writer to close the file,
    /// at most [`FINISH_TIMEOUT`].
    pub async fn finish(mut self, t: u64, cuts: u64) {
        *self.end.lock().unwrap_or_else(|e| e.into_inner()) = Some(EndInfo { t, cuts });
        self.tx = None;
        if tokio::time::timeout(FINISH_TIMEOUT, &mut self.done)
            .await
            .is_err()
        {
            warn!(session = %self.session, "bitrate trace writer did not finish in time; the file may be incomplete");
        }
    }
}

impl EventSink for BitrateTrace {
    /// Queues an event; never blocks.
    fn event(&mut self, ev: Event) {
        let Some(tx) = &self.tx else { return };
        match tx.try_send(ev) {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => {
                if self.dropped.fetch_add(1, Ordering::Relaxed) == 0 {
                    warn!(session = %self.session, "bitrate trace queue full (disk too slow?); events dropped, a replay of this trace is not exact");
                }
            }
            // The writer stopped (and warned).
            Err(TrySendError::Disconnected(_)) => self.tx = None,
        }
    }
}

#[cfg(test)]
mod tests;
