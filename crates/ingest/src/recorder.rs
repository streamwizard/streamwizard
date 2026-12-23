//! Recordings off the session task, with size caps (SWIRL-134,
//! architecture §5.3).
//!
//! A session with `SWL_RECORD` on gets a [`RecordingHandle`]: released
//! frames go through a bounded queue to a writer thread of its own, which
//! owns the [`Recording`] (the file format, [`crate::output`]). The session
//! task never waits for the disk:
//!
//! - **Queue full** (disk too slow): the frame is dropped from the
//!   recording, counted (`recording_frames_dropped`) and warned about once
//!   per session. A dropped video frame makes the recording skip deltas
//!   until the next keyframe, so the file still decodes; a dropped audio
//!   frame becomes a silent frame like any other audio hole.
//! - **Caps:** before each frame the writer checks the per-session cap
//!   (`SWL_RECORD_MAX_SESSION_MIB`) and the total cap of the output
//!   directory (`SWL_RECORD_MAX_TOTAL_MIB`, [`DiskBudget`]). A write that
//!   could pass the session cap, or the total cap (after clean-up, if it
//!   is on), stops that session's recording with one warning. A write
//!   error does the same. The stream is never affected
//!   (`recordings_stopped`). Before it stops or deletes anything, the
//!   directory is scanned again, so recordings deleted by hand make room.
//! - **Clean-up** (`SWL_RECORD_CLEANUP`, default **off**, SWIRL-158): by
//!   default the ingest never deletes a recording; at the total cap the
//!   recording stops. With clean-up on, the oldest finished session
//!   directories are deleted first to stay under the total cap, down to
//!   90 % of the cap. Only
//!   directories directly in `SWL_OUTPUT_DIR` whose name has this layout
//!   (`<16 hex>-<YYYYMMDDTHHMMSSZ>[-<n>]`), that are real directories (not
//!   symlinks), hold only regular files named `feed<N>.h264|hevc|aac` and
//!   are not being written by this process. Anything else is never touched
//!   (it still counts towards the total). One ingest per output directory.
//! - **Flush:** the writer writes its buffers out every second, and closes
//!   the files (flush and `fsync`) when the session ends, shutdown
//!   included; the session task waits for that, at most
//!   [`FINISH_TIMEOUT`].

use std::collections::BTreeSet;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use protocol::{Frame, FrameType};
use time::OffsetDateTime;
use tokio::sync::oneshot;
use tracing::{debug, info, warn};

use crate::output::{Recording, RecordingStats};
use crate::server::{ServerStats, add, inc};
use crate::session::SessionId;

mod disk;

pub use disk::DiskBudget;
use disk::MIB;
#[cfg(test)]
use disk::{is_recording_file, recording_dir_key};

/// How often the writer writes its buffers to the files.
const FLUSH_INTERVAL: Duration = Duration::from_secs(1);
/// How long a session end waits for its writer to close the files.
pub const FINISH_TIMEOUT: Duration = Duration::from_secs(10);
/// Reserved per frame on top of its payload for what the writer adds
/// (parameter sets before a keyframe, ADTS headers, silent frames).
const HEADROOM: u64 = 4096;

/// Test hook: called by the writer thread before each frame. It may block
/// (a slow disk) or fail (a write error). Never set outside tests.
#[derive(Clone)]
pub struct WriteHook(pub Arc<dyn Fn() -> io::Result<()> + Send + Sync>);

impl fmt::Debug for WriteHook {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("WriteHook")
    }
}

// ----- writer -----

enum Cmd {
    Frame {
        frame: Frame,
        /// Skip video deltas until the next keyframe before this frame
        /// (a loss upstream or a video frame dropped from the queue).
        gap_before: bool,
    },
}

/// Why a recording stopped before its session ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopReason {
    SessionCap,
    TotalCap,
    WriteError,
}

impl StopReason {
    pub fn as_str(self) -> &'static str {
        match self {
            StopReason::SessionCap => "session_cap",
            StopReason::TotalCap => "total_cap",
            StopReason::WriteError => "write_error",
        }
    }
}

/// What the writer reports when it is done.
#[derive(Debug)]
pub struct RecordingOutcome {
    pub dir: Option<PathBuf>,
    pub stats: RecordingStats,
    pub stopped: Option<StopReason>,
    /// Closing the files failed (after a normal end).
    pub close_error: Option<io::Error>,
}

/// Settings of one session's recording.
#[derive(Debug, Clone)]
pub struct RecordingParams {
    pub root: PathBuf,
    pub session: SessionId,
    pub started: OffsetDateTime,
    pub max_session: u64,
    pub queue: usize,
    pub budget: Arc<DiskBudget>,
    pub stats: Arc<ServerStats>,
    pub hook: Option<WriteHook>,
}

struct Writer {
    rec: Recording,
    session: SessionId,
    max_session: u64,
    budget: Arc<DiskBudget>,
    stats: Arc<ServerStats>,
    hook: Option<WriteHook>,
    stopped: Arc<AtomicBool>,
}

impl Writer {
    /// Runs until the session drops its sender or the recording stops.
    fn run(mut self, rx: mpsc::Receiver<Cmd>) -> RecordingOutcome {
        let mut next_flush = Instant::now() + FLUSH_INTERVAL;
        let stopped = loop {
            let wait = next_flush.saturating_duration_since(Instant::now());
            match rx.recv_timeout(wait) {
                Ok(Cmd::Frame { frame, gap_before }) => {
                    if let Err(reason) = self.frame(&frame, gap_before) {
                        break Some(reason);
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break None,
            }
            if Instant::now() >= next_flush {
                next_flush = Instant::now() + FLUSH_INTERVAL;
                if let Err(e) = self.rec.flush() {
                    self.warn_write(&e);
                    break Some(StopReason::WriteError);
                }
            }
        };
        if stopped.is_some() {
            self.stopped.store(true, Ordering::Relaxed);
            inc(&self.stats.recordings_stopped);
        }
        // Nothing more is read; the session sees the queue closed.
        drop(rx);
        let dir = self.rec.dir().map(Path::to_owned);
        let stats = self.rec.stats();
        let close_error = self.rec.finish().err();
        if let Some(d) = &dir {
            self.budget.close(d, stats.bytes);
        }
        RecordingOutcome {
            dir,
            stats,
            stopped,
            // A stopped recording was already warned about.
            close_error: close_error.filter(|_| stopped.is_none()),
        }
    }

    fn warn_write(&self, e: &io::Error) {
        warn!(session = %self.session, error = %e, "recording write failed; recording stopped, the stream continues");
    }

    fn frame(&mut self, frame: &Frame, gap_before: bool) -> Result<(), StopReason> {
        if let Some(hook) = &self.hook
            && let Err(e) = (hook.0)()
        {
            self.warn_write(&e);
            return Err(StopReason::WriteError);
        }
        if gap_before {
            self.rec.video_gap(frame.feed_id);
        }
        let need = frame.data.len() as u64 + HEADROOM;
        let before = self.rec.stats();
        if before.bytes.saturating_add(need) > self.max_session {
            warn!(
                session = %self.session,
                mib = before.bytes / MIB,
                cap_mib = self.max_session / MIB,
                "recording stopped: SWL_RECORD_MAX_SESSION_MIB reached; the stream continues"
            );
            return Err(StopReason::SessionCap);
        }
        if !self.budget.make_room(need) {
            let how = if self.budget.cleanup() {
                "no old recording left to delete"
            } else {
                "nothing is deleted (SWL_RECORD_CLEANUP is off)"
            };
            warn!(
                session = %self.session,
                used_mib = self.budget.used() / MIB,
                cap_mib = self.budget.max_total() / MIB,
                "recording stopped: SWL_RECORD_MAX_TOTAL_MIB reached and {how}; the stream continues. To free space: delete old recordings by hand, raise SWL_RECORD_MAX_TOTAL_MIB, or turn on SWL_RECORD_CLEANUP"
            );
            return Err(StopReason::TotalCap);
        }
        let written = if self.rec.dir().is_none() {
            // The first write creates the directory: under the budget lock,
            // so clean-up never sees it unregistered.
            let mut active = self.budget.lock();
            let r = self.rec.write_frame(frame);
            if let Some(d) = self.rec.dir() {
                active.insert(d.to_owned());
            }
            r
        } else {
            self.rec.write_frame(frame)
        };
        let after = self.rec.stats();
        self.budget.add(after.bytes - before.bytes);
        add(
            &self.stats.recording_audio_silence_frames,
            after.audio_silence_frames - before.audio_silence_frames,
        );
        written.map_err(|e| {
            self.warn_write(&e);
            StopReason::WriteError
        })
    }
}

// ----- session side -----

/// The session's end of its recording. See the module docs.
#[derive(Debug)]
pub struct RecordingHandle {
    session: SessionId,
    tx: Option<SyncSender<Cmd>>,
    /// Set by the writer when the recording stopped (cap, write error).
    stopped: Arc<AtomicBool>,
    /// Feeds whose next queued frame must start with a video gap.
    pending_gap: BTreeSet<u8>,
    dropped: u64,
    stats: Arc<ServerStats>,
    done: oneshot::Receiver<RecordingOutcome>,
}

impl RecordingHandle {
    /// Starts the writer thread. `None` (with a warning) if it cannot be
    /// started; the session then runs without a recording.
    pub fn start(p: RecordingParams) -> Option<Self> {
        let (tx, rx) = mpsc::sync_channel(p.queue.max(1));
        let (done_tx, done) = oneshot::channel();
        let stopped = Arc::new(AtomicBool::new(false));
        let writer = Writer {
            rec: Recording::new(&p.root, p.session, p.started),
            session: p.session,
            max_session: p.max_session,
            budget: p.budget,
            stats: p.stats.clone(),
            hook: p.hook,
            stopped: stopped.clone(),
        };
        let spawned = std::thread::Builder::new()
            .name("swl-recorder".to_owned())
            .spawn(move || {
                let _ = done_tx.send(writer.run(rx));
            });
        if let Err(e) = spawned {
            warn!(session = %p.session, error = %e, "recording writer could not be started; no recording for this session");
            return None;
        }
        Some(Self {
            session: p.session,
            tx: Some(tx),
            stopped,
            pending_gap: BTreeSet::new(),
            dropped: 0,
            stats: p.stats,
            done,
        })
    }

    /// Frames dropped because the queue was full.
    pub fn dropped(&self) -> u64 {
        self.dropped
    }

    /// After a lost or late video frame: the recording skips deltas of this
    /// feed until the next keyframe.
    pub fn video_gap(&mut self, feed_id: u8) {
        self.pending_gap.insert(feed_id);
    }

    /// Queues a released frame; never blocks. See the module docs.
    pub fn frame(&mut self, frame: Frame) {
        let Some(tx) = &self.tx else { return };
        if self.stopped.load(Ordering::Relaxed) {
            self.tx = None;
            return;
        }
        let feed_id = frame.feed_id;
        let video = matches!(
            frame.frame_type,
            FrameType::VideoConfig | FrameType::VideoKey | FrameType::VideoDelta
        );
        let gap_before = self.pending_gap.contains(&feed_id);
        match tx.try_send(Cmd::Frame { frame, gap_before }) {
            Ok(()) => {
                self.pending_gap.remove(&feed_id);
            }
            Err(TrySendError::Full(_)) => {
                if self.dropped == 0 {
                    warn!(session = %self.session, "recording queue full (disk too slow?); recording data dropped, the stream continues");
                }
                self.dropped += 1;
                inc(&self.stats.recording_frames_dropped);
                if video {
                    self.pending_gap.insert(feed_id);
                }
            }
            // The writer stopped (and warned).
            Err(TrySendError::Disconnected(_)) => self.tx = None,
        }
    }

    /// Closes the queue and waits for the writer to close the files, at
    /// most [`FINISH_TIMEOUT`]. `None`: it did not finish in time (warned)
    /// or is gone.
    pub async fn finish(mut self) -> Option<RecordingOutcome> {
        self.tx = None;
        match tokio::time::timeout(FINISH_TIMEOUT, &mut self.done).await {
            Ok(Ok(outcome)) => Some(outcome),
            Ok(Err(_)) => {
                warn!(session = %self.session, "recording writer ended without a result");
                None
            }
            Err(_) => {
                warn!(
                    session = %self.session,
                    timeout_s = FINISH_TIMEOUT.as_secs(),
                    "recording writer did not finish in time; the files may be incomplete"
                );
                None
            }
        }
    }
}

#[cfg(test)]
mod tests;
