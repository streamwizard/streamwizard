//! An SRT input session's release thread (architecture §5.3): its plugin
//! feed (SWIRL-165) and its remuxed SRT output (SWIRL-186).
//!
//! The relay hands every received message (after a passthrough SRT output
//! had it) to [`SrtFeed::on_message`]: a copy goes into a bounded channel
//! (`try_send`, never waits) to the session's **release thread**, which
//! demuxes it ([`TsDemuxer`]), queues the frames and hands each **at its
//! release time** to the session's [`PluginFeed`] and to its remuxed SRT
//! output, the way a phone session's jitter buffer releases frames. Both
//! then see a constant arrival − `capture_ts`, whatever the sender's TS
//! interleaving: one set of frames with release times for both.
//!
//! Why a thread and not a shorter receive timeout in the relay: the relay
//! must never wait for release work, the demux runs off the relay too, and
//! the thread can sleep exactly until the next release (`recv_timeout` on
//! the channel) without a `setsockopt` per receive. The relay's cost per
//! message is one copy into the channel. A full channel (~7 s of messages
//! behind) drops the message for the feed and the remuxed output (counted,
//! `srt_in_plugin_overflow`), which the demuxer sees as lost input.
//!
//! - **Remuxed SRT output** (SWIRL-186, `SWL_SRT_RELAY=remux`, a
//!   [`RelayOutput`]): the thread owns the session's [`SessionOutput`]
//!   (a [`TsMuxer`](crate::ts::TsMuxer) on the release clock, the same as
//!   a phone session's), its route registration and its callers. Each
//!   released frame goes in with its release time (µs on this thread's
//!   clock, the output's session clock): video PTS = PTS + the slewed
//!   offset, audio sample-continuous and held within 0.75 frame of it,
//!   silent frames in holes, skip frames while video is missing, the timer
//!   fill ([`SessionOutput::tick`]) while nothing is released, new callers
//!   at a keyframe with audio from 100 ms after it, a hand-over to a
//!   reconnecting sender (SWIRL-185). A frame released more than
//!   [`MUX_LATE_TOLERANCE`] (50 ms) after its release time is left out (a
//!   video gap for video; audio is filled): its PTS would be behind the
//!   time it reaches OBS. A new start window (a discontinuity) continues
//!   the output as after a hand-over; a step of the offset (below) resets
//!   the muxer's correction. At the sender's end the output waits, filling,
//!   for the drain (SRT latency + 3 s) while it has callers, so a sender
//!   that reconnects takes it over.
//! - **Fallback to passthrough** (once per session, one warning line,
//!   `srt_in_relay_fallbacks`): a PMT with more than one program, video
//!   other than H.264/HEVC or none, audio other than AAC ADTS, any other
//!   elementary stream (a second video or audio, SCTE-35, metadata), an
//!   audio config other than AAC-LC with 1–2 channels (no silent frame),
//!   or B-frames (the muxer writes no DTS). From then on every message goes
//!   unchanged to the
//!   passthrough output, before the demuxer; callers that already got
//!   muxed TS are closed (OBS reconnects to the passthrough).
//!
//! - **Delay of a frame**: `d = arrival − capture_ts` on the ingest clock
//!   (arrival: when the message that completed it came in). `capture_ts`
//!   is the demuxer's: the DTS for video (the PTS without B-frames), the
//!   PTS for audio. "PTS" below means that time.
//! - **Start window**: from the first frame (the first keyframe) frames
//!   are queued, nothing is released, until the delay is stable: at least
//!   [`START_WINDOW`] (1 s) of arrival time and at least [`START_STABLE`]
//!   (1 s) since `max(d)` last grew by more than hold/2. With a long SRT
//!   latency the sender works off its start-up backlog within it and `d`
//!   grows for seconds (measured with ffmpeg and a 4 s latency: +3.2 s over
//!   4 s, then flat; a 1 s window made every frame late). Capped at the
//!   SRT latency + [`START_CAP_SLACK`] (3 s), logged. Then
//!   `offset = max(d) + hold` (`SWL_SRT_PLUGIN_HOLD_MS`,
//!   100 ms) and every frame is released at `PTS + offset`. The maximum
//!   absorbs a sender's start burst and its audio PES of many frames
//!   (ffmpeg: up to ~16 AAC frames, 0.5 s initial burst). Frames of the
//!   window whose release time has already passed are skipped: released
//!   late they would make the plugin's presentation clock (one offset,
//!   anchored on its first frame) late for good. The plugin's start gate
//!   waits for the next keyframe with configs; the feed goes live at the
//!   first release.
//! - **Order**: frames are released in `capture_ts` order (configs before
//!   the keyframe of the same time), so video in decode order (SWIRL-174:
//!   a B-frame stream's `pts_offset` rides along to the plugin connection,
//!   and the presentation is release + `pts_offset`, on the audio's
//!   timeline); a video gap is a barrier: it reaches the
//!   plugin after every frame queued before it and before every frame
//!   queued after it.
//! - **Steady state: slew** (the plugin's clock is one fixed offset). Per
//!   frame: arrived after its release time (`d > offset`) is *late*:
//!   released at once, counted (`srt_in_plugin_late_frames`), never
//!   dropped. `d` within hold/2 of the offset, and late by at most
//!   [`LATE_STEP`] (50 ms), raises the target to `d + hold`. A
//!   [`SLEW_WINDOW`] (10 s) without late frames whose maximum `d` + hold
//!   stayed more than hold/2 below the offset lowers the target to that
//!   maximum + hold (before SWIRL-186: only from 2 × hold below, and only
//!   once the offset had reached a raised target), so sender clock drift
//!   does not grow the delay. The offset moves to the target at
//!   [`SLEW_PPM`] (1 ms per second) at most, so release spacing changes by
//!   at most 0.1 % and release times stay monotonic. Clock drift (a few
//!   hundred ppm) never leaves this.
//! - **Steps** (SWIRL-186): what is no drift is stepped over instead of
//!   slewed. Before, very late frames raised the target too, so a 2 s
//!   standing queue for 2 min (TSBPD delivering late) made every frame of
//!   it late and the offset slew on at 1 ms/s for 35 min after the queue
//!   was gone (+2 s), then 35 min back. Now:
//!   - *very late* frames (late by more than [`LATE_STEP`]) that keep
//!     coming (none missing for [`LATE_RUN_GAP`], 0.5 s) for
//!     [`STEP_LATE_AFTER`] (1 s) step the offset up to their largest `d` +
//!     hold: a standing queue, or the sender's timestamps jumping back. A
//!     stall followed by a burst is shorter and stays late frames.
//!   - every frame waiting more than hold + [`EARLY_STEP`] (250 ms) for
//!     [`STEP_EARLY_AFTER`] (2 s, longer than an audio PES interval: only
//!     the PES's first frame has the largest `d`), or more than hold +
//!     [`FAR_EARLY_STEP`] (1 s, more than any PES spread) for
//!     [`STEP_FAR_EARLY_AFTER`] (0.5 s), steps it down to their largest
//!     `d` + hold: the queue drained, or the timestamps jumped forward.
//!     What is then already due is left out (a catch-up, counted), with a
//!     video gap before the rest.
//!
//!   Release times stay monotonic through both. Stamps (below) are release
//!   times, so the plugin sees a pause at a step up and a skip in content
//!   at a step down, never a step back; the audio timeline restarts.
//! - **Discontinuity** (PTS jump, discontinuity indicator): what is queued
//!   goes out at once (early, which the plugin holds), then a video gap,
//!   then a new start window and offset. `capture_ts` at the plugin is the
//!   release time on the ingest clock, so it does not jump: the plugin
//!   needs nothing (its "clock jump" re-anchor is for steps over 1 s).
//! - **Stamps** (the `release_at` given to [`PluginFeed::on_frame`], which
//!   becomes `capture_ts` at the plugin). Video: the slewed release time.
//!   Audio: **sample-continuous** ([`AudioStamps`], shared with phone
//!   sessions' plugin feeds, the SWIRL-145 recipe of the SRT output,
//!   architecture §5.2, on
//!   [`AudioTimeline`](crate::silence::AudioTimeline)), because OBS
//!   replaces audio timestamps within 70 ms of the expected one and so
//!   keeps audio sample-continuous while video follows the slew: with
//!   audio stamped frame by frame, a +54 ms slew in 120 s put the plugin's
//!   audio 66 ms behind its video (real OBS, 2026-11-24). Now: an anchor
//!   (the first audio frame's release time after a start, a new start
//!   window, a video gap or a new audio config) plus 1024 samples per
//!   frame; each real frame is held to its own release time with whole
//!   AAC frames: more than 0.75 frame ahead it is left out
//!   (`srt_in_plugin_audio_drift_dropped`), more than 0.75 frame behind
//!   silent frames go before it (`srt_in_plugin_audio_drift_inserted`, a
//!   lost audio frame too), more than 2 s off the timeline is re-anchored
//!   (`srt_in_plugin_audio_resyncs`). So A/V stays within ±0.75 frame
//!   (16 ms at 48 kHz). A config without a silent frame (not AAC-LC with
//!   1–2 channels) gets each frame's own release time (logged once).
//!   Stamps are monotonic per stream. An audio frame's PTS and capture
//!   time move with its stamp, so the plugin connection's `CLOCK_MAP`
//!   stays the video's. When a frame is sent, and the release jitter,
//!   stay on the scheduled time.
//! - **Bounds**: the queue holds at most [`MAX_QUEUE_SPAN_US`] (10 s) of
//!   PTS, [`MAX_QUEUE_FRAMES`] frames and [`MAX_QUEUE_BYTES`] (32 MiB);
//!   beyond that the frame is dropped, a gap queued, counted
//!   (`srt_in_plugin_overflow`).
//! - **End**: when the sender is gone the queue is released on schedule
//!   (at most the SRT latency + [`MAX_DRAIN`]: what is queued waits at
//!   most about the offset), then the feed goes offline. On shutdown at
//!   once.
//! - **Capture time** (`CLOCK_MAP`, SWIRL-101). libsrt's `srctime` of a
//!   received message is its TSBPD play time: the sender's origin time on
//!   this side's SRT clock plus the receive latency, so origin = `srctime`
//!   − latency (checked in `crates/srt/tests/loopback.rs`). Per frame, the
//!   origin of the message that carried its PES start minus its PTS is a
//!   sample; the mapping is the smallest sample over this and the previous
//!   10 s window, so `captured` = origin clock at `PTS + that`, converted
//!   to an [`Instant`] with one `srt_time_now()`/`Instant::now()` sample
//!   per session (both steady clocks). Per-frame samples would move the
//!   mapping past the plugin connection's 1 ms threshold on almost every
//!   frame. Uncertainty 0 (not on the wire). Without `srctime`, `None`.
//!   This is the sender's send time, not its camera's capture time.
//!   Independent of the release.
//! - **Quiet video PID**: a video PES ends only with the next one, so when
//!   a message arrives 100 ms (arrival times) after the last video packet
//!   and has none, the open one is completed ([`TsDemuxer::flush_video`]):
//!   the frame before a video hole does not wait for its end. Arrival
//!   times, not the thread's clock, so a stall of the relay or this thread
//!   never cuts a PES whose rest is still on its way. SRT messages missing
//!   since its last packet make it a gap. At the sender's end the last PES
//!   is completed only if the sender went on after it (a payload packet on
//!   another PID than video and null), else dropped without a gap
//!   ([`TsDemuxer::end_video`]; SWIRL-335: a sender's close in the middle
//!   of a PES wrote a cut frame).
//! - **Loss**: a video gap from the demuxer (continuity counter, transport
//!   error, broken PES, three or more SRT messages missing from the packet
//!   sequence or dropped at the channel) is queued as a barrier and goes to
//!   [`PluginFeed::video_gap`].
//! - **Keyframe requests** from plugins cannot reach an SRT sender: counted
//!   (`srt_in_plugin_keyframe_requests`), nothing else.
//! - **B-frames** (SWIRL-174): released by decode time with their
//!   `pts_offset` (above); a plugin connection sends the offset only to a
//!   plugin that announced `CAP_PTS_OFFSET`. Logged once per session. The
//!   SRT output carries them in passthrough (the remuxed output falls back
//!   to it, above).
//! - Logged once per session: codecs (H.264/HEVC, AAC rate and channels),
//!   an unsupported audio type, no usable video stream; each
//!   discontinuity.

use std::collections::{BTreeMap, VecDeque};
use std::pin::pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender, TrySendError, sync_channel};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use protocol::{Frame, FrameType};
use tokio::sync::{Notify, mpsc};
use tracing::{debug, info, warn};
use zeroize::Zeroizing;

use crate::media::AudioSpecificConfig;
use crate::plugin::audio::{
    AudioPlace, AudioStampStats, AudioStamps, Stamped, micros, shifted, stamp_audio,
};
use crate::plugin::{CaptureTime, PluginFeed};
use crate::server::{LogLimiter, ServerStats, add, inc, lock};
use crate::srt_out::{
    GateConfig, Incoming, PassthroughStats, Registration, RouteOwner, SessionOutput,
    SessionOutputStats,
};
use crate::ts_demux::{DemuxEvent, DemuxStats, ProgramInfo, TsDemuxer};

mod relay;
mod sched_types;
mod scheduler;
mod worker_media;
mod worker_run;

pub(crate) use relay::RelayOutput;
use relay::{FeedSummary, MUX_LATE_TOLERANCE, Relay, audio_fallback, layout_fallback};
use sched_types::{CaptureMap, Phase, Queued, Run, SchedStats, Scheduler, Segment, rank};
pub(crate) use sched_types::{Release, SrtClock};

/// Arrival time collected at least before the first release (from the
/// first frame).
pub(crate) const START_WINDOW: Duration = Duration::from_secs(1);
/// ...and at least this long after the largest delay last grew by more
/// than hold/2 (a sender working off a start-up backlog within a long SRT
/// latency makes it grow for seconds).
pub(crate) const START_STABLE: Duration = Duration::from_secs(1);
/// The start window ends at the latest this long after the first frame,
/// on top of the SRT latency.
pub(crate) const START_CAP_SLACK: Duration = Duration::from_secs(3);
/// Window of the steady-state delay maximum (slew down) and of the
/// capture-time mapping.
pub(crate) const SLEW_WINDOW: Duration = Duration::from_secs(10);
/// Largest offset change per time: 1000 ppm, 1 ms per second.
pub(crate) const SLEW_PPM: i128 = 1000;
/// A frame that arrives more than this after its release time is *very
/// late*: it does not raise the slew target (SWIRL-186), and the muxed SRT
/// output leaves it out ([`MUX_LATE_TOLERANCE`]).
pub(crate) const LATE_STEP: Duration = Duration::from_millis(50);
/// Very late frames that keep coming (none missing for [`LATE_RUN_GAP`])
/// for this long step the offset up to their largest delay + hold.
pub(crate) const STEP_LATE_AFTER: Duration = Duration::from_secs(1);
/// A late run ends when no very late frame came for this long.
pub(crate) const LATE_RUN_GAP: Duration = Duration::from_millis(500);
/// Every frame waiting more than hold + this ...
pub(crate) const EARLY_STEP: Duration = Duration::from_millis(250);
/// ... for this long steps the offset down to their largest delay + hold
/// (a catch-up: what is then already due is left out, a gap). Longer than
/// a sender's audio PES interval: only its first frames have the largest
/// delay.
pub(crate) const STEP_EARLY_AFTER: Duration = Duration::from_secs(2);
/// Every frame waiting more than hold + this (more than any PES spread)
/// for [`STEP_FAR_EARLY_AFTER`] steps down too: a timestamp jump forward.
pub(crate) const FAR_EARLY_STEP: Duration = Duration::from_secs(1);
pub(crate) const STEP_FAR_EARLY_AFTER: Duration = Duration::from_millis(500);
pub(crate) const MAX_QUEUE_SPAN_US: u64 = 10_000_000;
pub(crate) const MAX_QUEUE_FRAMES: usize = 4096;
pub(crate) const MAX_QUEUE_BYTES: usize = 32 << 20;
/// After the sender is gone, the queue is released for at most the SRT
/// latency + this long.
const MAX_DRAIN: Duration = Duration::from_secs(3);
/// Messages waiting for the release thread (~7 s at 6 Mbit/s).
const CHANNEL: usize = 4096;
/// An open video PES is complete when other packets arrived this long
/// after the last video packet ([`TsDemuxer::flush_video`]).
const VIDEO_IDLE_FLUSH: Duration = Duration::from_millis(100);
/// The release thread looks at keyframe requests at least this often.
const IDLE_POLL: Duration = Duration::from_millis(100);
/// SRT sequence numbers are 31 bits.
const SEQ_MASK: i32 = 0x7fff_ffff;

/// Whether `n` holds a notification, taking it (never waits).
pub(crate) fn take_notification(n: &Notify) -> bool {
    let mut fut = pin!(n.notified());
    let mut cx = Context::from_waker(Waker::noop());
    matches!(fut.as_mut().poll(&mut cx), Poll::Ready(()))
}

// ---------------------------------------------------------------------------
// The release thread

/// One message for the release thread.
#[derive(Debug)]
struct Msg {
    data: Vec<u8>,
    srctime_us: i64,
    pktseq: i32,
    arrival: Instant,
    /// Messages dropped at the channel right before this one.
    dropped_before: u64,
}

#[derive(Debug, Default)]
struct Logged {
    program: bool,
    no_video: bool,
    unsupported_audio: bool,
    audio: Option<AudioSpecificConfig>,
    b_frames: bool,
    reorder_dropped: bool,
}

struct Worker {
    owner: RouteOwner,
    /// The plugin feed, if the session is one.
    feed: Option<PluginFeed>,
    wanted: Option<Arc<Notify>>,
    /// The remuxed SRT output, if the session has one (SWIRL-186).
    relay: Option<Relay>,
    /// Output keys of a re-check to take over (SWIRL-457).
    new_keys: Arc<Mutex<Option<Zeroizing<Vec<String>>>>>,
    /// The `SRT input: session stats` line: period (zero: off) and when
    /// it is due next.
    stats_every: Duration,
    next_stats: Option<Instant>,
    demux: TsDemuxer,
    sched: Scheduler,
    audio: AudioStamps,
    audio_out: Vec<Stamped>,
    /// The scheduler's start windows seen at the last release.
    starts: u64,
    /// ...and its steps (up, down).
    steps: (u64, u64),
    capture: CaptureMap,
    events: Vec<DemuxEvent>,
    released: Vec<Release>,
    last_seq: Option<i32>,
    last_video: Option<(u64, Instant)>,
    last_arrival: Option<Instant>,
    /// How long the queue is released after the sender is gone.
    drain: Duration,
    logged: Logged,
    /// The sender drives discontinuities: their log lines are limited.
    discontinuity_log: LogLimiter,
    stats: Arc<ServerStats>,
    summary: FeedSummary,
    jitter_sum_us: u64,
    jitter_n: u64,
}

/// The relay's side of a session's release thread (module docs): its
/// plugin feed and its remuxed SRT output.
pub(crate) struct SrtFeed {
    tx: SyncSender<Msg>,
    new_keys: Arc<Mutex<Option<Zeroizing<Vec<String>>>>>,
    abort: Arc<AtomicBool>,
    thread: JoinHandle<FeedSummary>,
    dropped: u64,
    channel_dropped: u64,
    stats: Arc<ServerStats>,
}

impl std::fmt::Debug for SrtFeed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SrtFeed").finish_non_exhaustive()
    }
}

/// A feed whose sender is gone: its release thread drains the queue.
pub(crate) struct ClosingFeed {
    thread: JoinHandle<FeedSummary>,
    channel_dropped: u64,
}

impl ClosingFeed {
    /// Waits for the release thread (at most the drain: the SRT latency +
    /// 3 s) and returns the feed's numbers. The feed is offline then, the
    /// remuxed output's routes and callers are gone.
    pub(crate) fn join(self) -> FeedSummary {
        let mut s = self.thread.join().unwrap_or_default();
        s.channel_dropped = self.channel_dropped;
        s
    }
}

/// What a release thread serves.
pub(crate) struct FeedParts {
    /// The session's plugin feed, if it is one.
    pub plugin: Option<PluginFeed>,
    /// Its remuxed SRT output (SWIRL-186), if it has one.
    pub relay: Option<RelayOutput>,
    /// `SWL_SRT_PLUGIN_HOLD_MS`.
    pub hold: Duration,
    /// The session's SRT receive latency (`srctime` - latency = origin).
    pub latency: Duration,
    /// The session's clock sample.
    pub clock: SrtClock,
    /// Period of the `SRT input: session stats` line (zero: off).
    pub stats_interval: Duration,
}

impl SrtFeed {
    /// Starts the release thread.
    pub(crate) fn start(
        owner: RouteOwner,
        parts: FeedParts,
        stats: Arc<ServerStats>,
    ) -> std::io::Result<Self> {
        let FeedParts {
            plugin,
            relay,
            hold,
            latency,
            clock,
            stats_interval,
        } = parts;
        let (tx, rx) = sync_channel(CHANNEL);
        let abort = Arc::new(AtomicBool::new(false));
        // The scheduler's clock is the remuxed output's session clock.
        let epoch = Instant::now();
        let relay = relay.map(|r| {
            inc(&stats.srt_in_remux_sessions);
            Relay {
                out: r.out.with_clock(epoch),
                moved: r.registration.key_moved(),
                registration: r.registration,
                callers: r.callers,
                gate: r.gate,
                fallback: None,
                late_dropped: 0,
            }
        });
        let new_keys = Arc::<Mutex<Option<Zeroizing<Vec<String>>>>>::default();
        let worker = Worker {
            owner,
            new_keys: new_keys.clone(),
            wanted: plugin.as_ref().map(PluginFeed::keyframe_wanted),
            feed: plugin,
            relay,
            stats_every: stats_interval,
            next_stats: None,
            demux: TsDemuxer::new(),
            sched: Scheduler::new(hold, latency, epoch),
            audio: AudioStamps::default(),
            audio_out: Vec::with_capacity(4),
            starts: 0,
            steps: (0, 0),
            capture: CaptureMap {
                clock,
                latency_us: i64::try_from(latency.as_micros()).unwrap_or(i64::MAX),
                window_start: None,
                current: None,
                previous: None,
            },
            events: Vec::with_capacity(16),
            released: Vec::with_capacity(16),
            last_seq: None,
            last_video: None,
            last_arrival: None,
            drain: latency + MAX_DRAIN,
            logged: Logged::default(),
            discontinuity_log: LogLimiter::new(5),
            stats: stats.clone(),
            summary: FeedSummary::default(),
            jitter_sum_us: 0,
            jitter_n: 0,
        };
        let a = abort.clone();
        let thread = std::thread::Builder::new()
            .name(format!("{owner}-feed"))
            .spawn(move || worker.run(rx, a))?;
        Ok(Self {
            tx,
            new_keys,
            abort,
            thread,
            dropped: 0,
            channel_dropped: 0,
            stats,
        })
    }

    /// One received SRT message (`srctime_us`, `pktseq` from
    /// [`srt::Received`]) that arrived at `arrival`. Never waits.
    pub(crate) fn on_message(
        &mut self,
        msg: &[u8],
        srctime_us: i64,
        pktseq: i32,
        arrival: Instant,
    ) {
        let m = Msg {
            data: msg.to_vec(),
            srctime_us,
            pktseq,
            arrival,
            dropped_before: self.dropped,
        };
        match self.tx.try_send(m) {
            Ok(()) => self.dropped = 0,
            Err(TrySendError::Full(_)) => {
                self.dropped += 1;
                self.channel_dropped += 1;
                inc(&self.stats.srt_in_plugin_overflow);
            }
            Err(TrySendError::Disconnected(_)) => {}
        }
    }

    /// A re-check's output keys (SWIRL-457): the release thread hands them
    /// to the plugin feed and the remuxed output's registration at its next
    /// wake. Never waits on it.
    pub(crate) fn set_keys(&self, keys: Zeroizing<Vec<String>>) {
        *lock(&self.new_keys) = Some(keys);
    }

    /// The sender is gone: the release thread releases what is queued on
    /// schedule (`abort`: shutdown, drop it at once), then the feed goes
    /// offline. Never waits.
    pub(crate) fn close(self, abort: bool) -> ClosingFeed {
        if abort {
            self.abort.store(true, Ordering::Relaxed);
        }
        drop(self.tx);
        ClosingFeed {
            thread: self.thread,
            channel_dropped: self.channel_dropped,
        }
    }
}

#[cfg(test)]
mod tests;
