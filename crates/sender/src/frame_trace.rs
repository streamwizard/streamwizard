//! Per-frame timing trace of the sender (SWIRL-194, architecture §5.3
//! "Frame timing trace"). Off unless [`crate::SenderConfig::frame_trace`] is
//! set.
//!
//! One JSON object per line in `<dir>/frames-<session_id>-<unix_ms>.jsonl`
//! (a numeric suffix if the name is taken). The first line is a header, the
//! last one the stats:
//!
//! ```json
//! {"t_us":81234567,"trace":"swl-sender-frames","version":2,"session":"5719000000000001","wall_us":1764072000123456,"feed_id":0,"latency_us":800000}
//! {"t_us":81240001,"ev":"queued","frame_type":"audio","capture_ts":81239990,"size":372,"depth":1,"queued_bytes":372}
//! {"t_us":81240050,"ev":"start","frame_type":"audio","capture_ts":81239990,"size":372,"frame_seq":17,"seq":120,"frags":1,"wait_us":49,"pacer_frames":0}
//! {"t_us":81240051,"ev":"sent","frame_type":"audio","capture_ts":81239990,"size":372,"frame_seq":17,"frags":1,"wait_us":50,"filtered":0,"failed":0,"links":[[0,1],[1,1]]}
//! {"t_us":81250400,"ev":"rx","link":0,"type":"PROBE","tx_counter":311,"size":52,"rtt_us":48210}
//! {"t_us":81250000,"ev":"drop","frame_type":"video_delta","capture_ts":81249000,"size":9000,"reason":"queue_full"}
//! {"t_us":99000000,"stats":{"records":4,"lost_records":0,"truncated":false}}
//! ```
//!
//! - `t_us`: the sender's clock ([`crate::SenderConfig::clock`], the clock
//!   of `capture_ts`: CLOCK_BOOTTIME on Android); the header's `wall_us` is
//!   the Unix time at its `t_us`.
//! - `ev`: `queued` (taken by `send_frame`; `depth`/`queued_bytes`: frames
//!   and bytes queued and not started, this one included), `start` (first
//!   fragment handed to the socket: `frame_seq`, first media `seq`, `frags`,
//!   `wait_us` since queued, `pacer_frames` still waiting behind it), `sent`
//!   (last fragment handed to the socket; `filtered`/`failed`: first sends
//!   of this frame the test filter dropped or `send_to` refused, so
//!   `filtered == frags` means the frame never left the phone; a fragment
//!   counts there only when every copy of it was; `links`: the datagrams
//!   of this frame's first sends per link, `[[link_id, datagrams], …]` in
//!   order of first use, duplicates on further links included; only while
//!   the session has two or more links, SWIRL-201),
//!   `drop`
//!   (never started; `reason`: `not_connected`, `queue_full`, `gated` (a
//!   delta after a dropped video frame), `stopped`, `stale` (waited longer
//!   than the pacer's age limit), `pacer_gated` (a delta behind a stale
//!   video frame), `invalid` (empty or too large)).
//! - `rx` (version 2, SWIRL-279): one authentic datagram the phone received
//!   from the ingest: `link` (the link of the socket it came in on),
//!   `type` (the §4.4 wire name: `ACK`, `NACK`, `PROBE`, `FEEDBACK`, …),
//!   its `tx_counter` and `size` (the whole datagram); `rtt_us` only on a
//!   `PROBE` reply that gave an RTT sample. The ingest's packet trace
//!   lists every counter it sent (`"dir":"out"`; one counter per
//!   direction, a resend gets a new one), so the counters missing here are
//!   the return-path loss (`scripts/trace/loss-stats.py --phone`). `rx`
//!   lines have no `frame_type`; readers of the frame lines skip them.
//! - `frame_type`: `video_key`, `video_delta`, `video_config`, `audio`,
//!   `audio_config`. Frames that never started have no `frame_seq`.
//!
//! Never media bytes, the session secret or keys: only the frame's type,
//! timestamps, size and sequence numbers. The session id is the wire id
//! (it is in every datagram's clear header; the ingest's packet trace names
//! its files after it).
//!
//! Off the hot path: the media threads (`send_frame`) and the sender thread
//! only put a small fixed-size record into a bounded queue (`try_send`, no
//! allocation, no I/O); a writer thread formats and writes the lines
//! (buffered, flushed every second). A full queue drops the record and
//! counts it (`lost_records`). The file stops at `max_bytes` (one
//! `"truncated":true` line, then only the stats line).

use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender, TrySendError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use protocol::{FrameType, PacketType};

/// Where and how big ([`crate::SenderConfig::frame_trace`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrameTraceConfig {
    /// Created if missing. Use an app-private directory on a phone.
    pub dir: PathBuf,
    /// Size limit of one file in bytes (default [`DEFAULT_MAX_BYTES`]).
    pub max_bytes: u64,
}

/// 256 MiB: about 1.5 h of 30 fps video with AAC audio.
pub const DEFAULT_MAX_BYTES: u64 = 256 * 1024 * 1024;

/// Records between the producers and the writer thread.
const QUEUE: usize = 4096;
/// The writer flushes at least this often while records come in.
const FLUSH: Duration = Duration::from_secs(1);

impl FrameTraceConfig {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self {
            dir: dir.into(),
            max_bytes: DEFAULT_MAX_BYTES,
        }
    }
}

/// Wire name of a frame type in the trace (the same names as the ingest's
/// frame records).
pub fn frame_type_name(t: FrameType) -> &'static str {
    match t {
        FrameType::VideoKey => "video_key",
        FrameType::VideoDelta => "video_delta",
        FrameType::VideoConfig => "video_config",
        FrameType::Audio => "audio",
        FrameType::AudioConfig => "audio_config",
    }
}

/// Why a frame never started sending.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Dropped {
    NotConnected,
    QueueFull,
    Gated,
    Stopped,
    Stale,
    PacerGated,
    Invalid,
}

impl Dropped {
    fn as_str(self) -> &'static str {
        match self {
            Dropped::NotConnected => "not_connected",
            Dropped::QueueFull => "queue_full",
            Dropped::Gated => "gated",
            Dropped::Stopped => "stopped",
            Dropped::Stale => "stale",
            Dropped::PacerGated => "pacer_gated",
            Dropped::Invalid => "invalid",
        }
    }
}

/// Links of a frame's first sends: `(link_id, datagrams)` in order of first
/// use, at most [`TraceLinks::MAX`] links (more are counted in the last).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct TraceLinks {
    links: [(u8, u16); TraceLinks::MAX],
    n: u8,
}

impl TraceLinks {
    pub const MAX: usize = 4;

    pub fn add(&mut self, link_id: u8) {
        let n = usize::from(self.n);
        if let Some(e) = self.links[..n].iter_mut().find(|e| e.0 == link_id) {
            e.1 = e.1.saturating_add(1);
        } else if n < Self::MAX {
            self.links[n] = (link_id, 1);
            self.n += 1;
        } else {
            self.links[Self::MAX - 1].1 = self.links[Self::MAX - 1].1.saturating_add(1);
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = (u8, u16)> + '_ {
        self.links[..usize::from(self.n)].iter().copied()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Ev {
    Queued {
        depth: u32,
        queued_bytes: u64,
    },
    Start {
        frame_seq: u32,
        seq: u32,
        frags: u16,
        wait_us: u64,
        pacer_frames: u32,
    },
    Sent {
        frame_seq: u32,
        frags: u16,
        wait_us: u64,
        filtered: u16,
        failed: u16,
        /// `None` with a single link (the line is as before SWIRL-201).
        links: Option<TraceLinks>,
    },
    Drop(Dropped),
}

/// One event of one frame: small and `Copy`, so producing it allocates
/// nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Rec {
    pub t_us: u64,
    pub frame_type: FrameType,
    pub capture_ts: u64,
    pub size: u32,
    pub ev: Ev,
}

/// One authentic datagram the phone received (an `rx` line).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RxRec {
    pub t_us: u64,
    pub link_id: u8,
    pub packet_type: PacketType,
    pub tx_counter: u64,
    pub size: u32,
    pub rtt_us: Option<u64>,
}

enum Msg {
    Rec(Rec),
    Rx(RxRec),
    /// The last message: write the stats line and close.
    End {
        t_us: u64,
    },
}

/// The producer side, cloned into the sender thread. Dropping every clone
/// without [`Tracer::end`] also closes the file.
#[derive(Clone)]
pub(crate) struct Tracer {
    tx: SyncSender<Msg>,
    lost: Arc<AtomicU64>,
}

impl Tracer {
    /// Queues a record; never blocks. A full queue counts it as lost.
    pub fn record(&self, rec: Rec) {
        self.put(Msg::Rec(rec));
    }

    /// [`Self::record`] for an `rx` line.
    pub fn record_rx(&self, rec: RxRec) {
        self.put(Msg::Rx(rec));
    }

    fn put(&self, msg: Msg) {
        match self.tx.try_send(msg) {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => {
                self.lost.fetch_add(1, Ordering::Relaxed);
            }
            // The writer has ended (after `end`, or its file failed).
            Err(TrySendError::Disconnected(_)) => {}
        }
    }

    /// Writes the stats line and closes the file (waits for room in the
    /// queue: only at the end of a stream).
    pub fn end(&self, t_us: u64) {
        let _ = self.tx.send(Msg::End { t_us });
    }
}

/// The writer thread and the file it writes.
pub(crate) struct Writer {
    pub path: PathBuf,
    handle: JoinHandle<()>,
}

impl Writer {
    pub fn join(self) {
        let _ = self.handle.join();
    }
}

/// What [`start`] needs for the header line.
pub(crate) struct Header {
    pub session_id: u64,
    pub t_us: u64,
    pub feed_id: u8,
    pub latency_us: u64,
}

fn wall_us() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_micros() as u64)
}

fn create(dir: &Path, session_id: u64) -> io::Result<(PathBuf, File)> {
    fs::create_dir_all(dir)?;
    let base = format!("frames-{session_id:016x}-{}", wall_us() / 1000);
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

/// Creates the file and starts the writer thread.
pub(crate) fn start(config: &FrameTraceConfig, header: &Header) -> io::Result<(Tracer, Writer)> {
    let (path, file) = create(&config.dir, header.session_id)?;
    let mut out = Out {
        w: BufWriter::with_capacity(64 * 1024, file),
        written: 0,
        max_bytes: config.max_bytes,
        truncated: false,
        records: 0,
        failed: false,
        line: Vec::with_capacity(256),
    };
    let mut line = Vec::with_capacity(256);
    let _ = write!(
        line,
        "{{\"t_us\":{},\"trace\":\"swl-sender-frames\",\"version\":2,\"session\":\"{:016x}\",\"wall_us\":{},\"feed_id\":{},\"latency_us\":{}}}",
        header.t_us,
        header.session_id,
        wall_us(),
        header.feed_id,
        header.latency_us
    );
    out.put(&line, true);
    out.flush();
    let (tx, rx) = mpsc::sync_channel::<Msg>(QUEUE);
    let lost = Arc::new(AtomicU64::new(0));
    let lost_w = lost.clone();
    let handle = thread::Builder::new()
        .name("swl-frame-trace".into())
        .spawn(move || writer_loop(&rx, &mut out, &lost_w))?;
    Ok((Tracer { tx, lost }, Writer { path, handle }))
}

struct Out {
    w: BufWriter<File>,
    written: u64,
    max_bytes: u64,
    truncated: bool,
    records: u64,
    /// A write failed: nothing more is written.
    failed: bool,
    line: Vec<u8>,
}

impl Out {
    fn put(&mut self, line: &[u8], force: bool) {
        if self.failed || (self.truncated && !force) {
            return;
        }
        let len = line.len() as u64 + 1;
        let r = if !force && self.written + len > self.max_bytes {
            self.truncated = true;
            self.w.write_all(b"{\"truncated\":true}\n")
        } else {
            self.written += len;
            self.w
                .write_all(line)
                .and_then(|()| self.w.write_all(b"\n"))
        };
        if r.is_err() {
            self.failed = true;
        }
    }

    fn flush(&mut self) {
        if !self.failed && self.w.flush().is_err() {
            self.failed = true;
        }
    }

    fn record(&mut self, r: &Rec) {
        self.line_with(|line| format_rec(line, r));
    }

    fn record_rx(&mut self, r: &RxRec) {
        self.line_with(|line| format_rx(line, r));
    }

    fn line_with(&mut self, format: impl FnOnce(&mut Vec<u8>)) {
        if self.truncated || self.failed {
            return;
        }
        let mut line = std::mem::take(&mut self.line);
        line.clear();
        format(&mut line);
        self.records += 1;
        self.put(&line, false);
        self.line = line;
    }
}

/// Wire name of a packet type (§4.4, as in the ingest's packet trace).
pub fn packet_type_name(t: PacketType) -> &'static str {
    match t {
        PacketType::LinkHello => "LINK_HELLO",
        PacketType::Data => "DATA",
        PacketType::Ack => "ACK",
        PacketType::Nack => "NACK",
        PacketType::Probe => "PROBE",
        PacketType::Feedback => "FEEDBACK",
        PacketType::Metadata => "METADATA",
        PacketType::Control => "CONTROL",
        PacketType::ReturnData => "RETURN_DATA",
        PacketType::FecRepair => "FEC_REPAIR",
    }
}

/// An `rx` record as a JSON line (no newline).
pub(crate) fn format_rx(line: &mut Vec<u8>, r: &RxRec) {
    let _ = write!(
        line,
        "{{\"t_us\":{},\"ev\":\"rx\",\"link\":{},\"type\":\"{}\",\"tx_counter\":{},\"size\":{}",
        r.t_us,
        r.link_id,
        packet_type_name(r.packet_type),
        r.tx_counter,
        r.size
    );
    if let Some(rtt) = r.rtt_us {
        let _ = write!(line, ",\"rtt_us\":{rtt}");
    }
    line.push(b'}');
}

/// One record as a JSON line (no newline).
pub(crate) fn format_rec(line: &mut Vec<u8>, r: &Rec) {
    let ev = match r.ev {
        Ev::Queued { .. } => "queued",
        Ev::Start { .. } => "start",
        Ev::Sent { .. } => "sent",
        Ev::Drop(_) => "drop",
    };
    // Writing to a Vec cannot fail.
    let _ = write!(
        line,
        "{{\"t_us\":{},\"ev\":\"{ev}\",\"frame_type\":\"{}\",\"capture_ts\":{},\"size\":{}",
        r.t_us,
        frame_type_name(r.frame_type),
        r.capture_ts,
        r.size
    );
    let _ = match r.ev {
        Ev::Queued {
            depth,
            queued_bytes,
        } => write!(line, ",\"depth\":{depth},\"queued_bytes\":{queued_bytes}}}"),
        Ev::Start {
            frame_seq,
            seq,
            frags,
            wait_us,
            pacer_frames,
        } => write!(
            line,
            ",\"frame_seq\":{frame_seq},\"seq\":{seq},\"frags\":{frags},\"wait_us\":{wait_us},\"pacer_frames\":{pacer_frames}}}"
        ),
        Ev::Sent {
            frame_seq,
            frags,
            wait_us,
            filtered,
            failed,
            links,
        } => {
            let _ = write!(
                line,
                ",\"frame_seq\":{frame_seq},\"frags\":{frags},\"wait_us\":{wait_us},\"filtered\":{filtered},\"failed\":{failed}"
            );
            if let Some(links) = links {
                let _ = write!(line, ",\"links\":[");
                for (i, (id, n)) in links.iter().enumerate() {
                    let sep = if i == 0 { "" } else { "," };
                    let _ = write!(line, "{sep}[{id},{n}]");
                }
                let _ = write!(line, "]");
            }
            write!(line, "}}")
        }
        Ev::Drop(d) => write!(line, ",\"reason\":\"{}\"}}", d.as_str()),
    };
}

fn writer_loop(rx: &mpsc::Receiver<Msg>, out: &mut Out, lost: &AtomicU64) {
    let mut end_t = None;
    loop {
        match rx.recv_timeout(FLUSH) {
            Ok(Msg::Rec(r)) => out.record(&r),
            Ok(Msg::Rx(r)) => out.record_rx(&r),
            Ok(Msg::End { t_us }) => {
                end_t = Some(t_us);
                break;
            }
            Err(RecvTimeoutError::Timeout) => out.flush(),
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    // Records that came in before the end message are written above; any
    // after it are not.
    let mut line = Vec::with_capacity(128);
    let _ = write!(
        line,
        "{{\"t_us\":{},\"stats\":{{\"records\":{},\"lost_records\":{},\"truncated\":{}}}}}",
        end_t.unwrap_or(0),
        out.records,
        lost.load(Ordering::Relaxed),
        out.truncated
    );
    out.put(&line, true);
    out.flush();
}

#[cfg(test)]
mod tests;
