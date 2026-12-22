//! SRT output for OBS, the fallback path of architecture §5.2 (§5.3).
//!
//! Same model as ingest-media's `output_router.py`: one SRT listener
//! (`SWL_SRT_OUTPUT`, default `127.0.0.1:9000`, live mode, latency
//! `SWL_SRT_EGRESS_LATENCY_MS`, payload 1316 = 7 TS packets). An OBS Media
//! Source connects as a caller with an **output key** as its `streamid`
//! (the plain key or `#!::r=<key>,...`, as [`parse_stream_key`] reads it)
//! and gets the MPEG-TS of the live session that has that key in its
//! `output_keys` (from the session lookup).
//!
//! - **Routing.** Each live session registers its output keys
//!   ([`SrtOutput::register`]); the registration ends with the session.
//!   A phone session's re-check that returns other keys changes them in
//!   place ([`Registration::set_keys`], SWIRL-143): a removed key stops
//!   routing to it and its callers of that key are closed
//!   ([`SessionOutput::drop_removed`]); an added key routes to it as for a
//!   new session; callers of kept keys see nothing. Unknown keys and callers without a `streamid` are rejected in the SRT
//!   handshake (reject codes 1404 / 1400), so they never get a socket.
//!   OBS retries. Logs show no part of a key, only the peer and
//!   the reason. A source with too many refused keys (60, then 5 per
//!   second, [`REFUSED_LIMIT`]) is rejected (1402) before any route lookup
//!   (SWIRL-503). 1404 also answers a known key whose phone is not live
//!   yet, so the budget is loose: it limits repeated refused callers (keys
//!   are long random strings).
//! - **Sessions sharing a key** (an app restart gives a new session with
//!   the same output keys before the old one idles out). Each key has a
//!   stack of registrations, oldest first; the newest one still registered
//!   gets new callers. When it ends, the one below gets them again; a key
//!   is unknown only when no registration holds it. When a newer
//!   registration takes a key ([`Registration::key_moved`],
//!   [`SessionOutput::key_moved`]) and it took all of the older session's
//!   keys (the phone came back with a new session), the older session hands
//!   its muxed output with its connected callers to the new one
//!   ([`Handover`], SWIRL-185): the new session's media continue the same
//!   TS (continuity counters, PCR, the PTS timeline on the old session's
//!   clock; video at its first keyframe), so OBS never reconnects.
//!   Otherwise (some keys only, relayed TS (passthrough), or the new session already
//!   sends to callers of its own) the older session closes its callers of
//!   the moved keys ([`SessionOutput::drop_moved`]), so OBS reconnects
//!   (after 2 s) and lands on the new session. Callers of its other keys
//!   stay. A caller accepted while its key moves is handed on to the new
//!   session.
//! - **Caller caps** (SWIRL-458, `SWL_SRT_MAX_CALLERS`, default 4 per
//!   output key; `SWL_SRT_MAX_CALLERS_NODE`, default 64 per node). Each
//!   caller costs a sender thread, a queue and a libsrt socket, so a key
//!   or a node at its cap rejects new callers in the handshake (1402,
//!   overload) before any of that exists; the accept thread checks again
//!   (handshakes can pass the filter together) and closes a caller over
//!   the cap (that rare race loser sees no reject code and retries after
//!   its peer idle timeout). A caller holds its slot from accept until its sender thread
//!   ends: at a failed send, or when the thread, idle (a caller waiting
//!   for a keyframe sends nothing), finds its socket no longer connected
//!   (checked every 100 ms). A caller that closed frees it within about
//!   100 ms; one that vanished without closing (OBS killed) holds it until
//!   libsrt marks the socket broken after the peer idle timeout
//!   (`SRTO_PEERIDLETIMEO`, libsrt's default 5 s, not changed here), so a
//!   stale slot lives about 5 s; OBS reconnects after 2 s and fits next
//!   to it under the default cap.
//! - **Fan-out.** Up to the caller cap per key. OBS connects and
//!   disconnects independently of the phone: callers can come and go while
//!   the session runs. When the session ends, its callers are closed and
//!   its keys unregistered, as ingest-media closes the session's
//!   `OutputChannel`; OBS then retries and is rejected until the next
//!   session.
//! - **Join.** A new caller gets nothing until the next keyframe, which
//!   starts with PAT and PMT and carries the parameter sets, and the
//!   session asks the phone for a keyframe right away (`FEEDBACK`, rate
//!   limited like every keyframe request). On the muxed output its audio
//!   starts at the first audio PES at or after the keyframe's PTS +
//!   [`START_AUDIO_AFTER`] (100 ms; whole PES are left out before it), so
//!   every caller gets the same start: picture first, then audio a fixed
//!   100–121 ms later, never older audio (SWIRL-185: OBS's Media Source
//!   paces both streams from the oldest first timestamp, and libobs anchors
//!   a source's audio by the video frame it last showed only if one was
//!   shown before the first audio came).
//! - **Lead** (SWIRL-185, `SWL_SRT_CALLER_LEAD_MS`, default
//!   [`DEFAULT_CALLER_LEAD`]). A caller's sender thread holds what it gets
//!   from its entry point on for the lead time, then sends it at
//!   [`LEAD_SEND_SPEED`] (4) times real time until it has caught up (a
//!   400 ms lead after 533 ms) and goes on live with no added delay
//!   ([`LeadHold`]). OBS's Media Source
//!   paces by PTS from the first frame's arrival and libobs delays a
//!   source's video for good by every render tick that finds no frame, so
//!   without a lead any frame later than the first one's arrival phase
//!   (ingress jitter, the start of a fill, a stall and burst) makes video
//!   late for good; with it the caller holds the lead of stream ahead of
//!   its pacing clock. Only the first lead of a connection is delayed. The
//!   bytes, the entry point and the audio start are the same as without
//!   it. The held data is capped at the lead at 20 Mbit/s (at least
//!   512 KiB); a fuller hold is sent at once (warning). libsrt itself does
//!   not limit a burst (default `SRTO_MAXBW` unlimited, 1 Gbit/s; 8192
//!   packets of send buffer), but a held stream sent at once leaves in
//!   about a millisecond, and on loopback that lost a packet to the UDP
//!   receive buffer, after which in-order delivery held the rest back for
//!   ~100 ms; at 4x no burst is larger than the stream's own (a keyframe
//!   comes from the muxer at once anyway). A caller handed over to a newer
//!   session keeps its thread, so it gets no second lead.
//! - **Never blocking the session.** Each caller has a sender thread
//!   (libsrt calls block) and a bounded queue of messages. When the queue
//!   is full the message is dropped and counted, and the caller waits for
//!   the next keyframe again, so it never sees a broken GOP.
//! - **Caller stats** (SWIRL-161). While a caller's thread sends, it logs
//!   once per second at debug level, target [`CALLER_STATS_TARGET`]
//!   (`RUST_LOG=ingest::srt_out::caller_stats=debug`), "SRT output: caller
//!   stats": messages queued for it, sent and dropped (queue full, send
//!   timeout), the queue depth, and libsrt's send side (`srt_bistats`:
//!   send buffer in packets, bytes and ms, too-late drops, retransmits,
//!   RTT, send rate, packets in flight), to see where a backlog sits.
//! - **Timestamps** (SWIRL-145, `SWL_SRT_TIMESTAMPS`, [`TimestampMode`]).
//!   The muxed TS of a phone session is stamped on the ingest's release
//!   clock by default: [`SessionOutput::on_frame`] takes each frame's
//!   scheduled release time (the playout clock's `release_at`, the same
//!   time the plugin path presents the frame at), and the muxer turns it
//!   into PTS that run at the ingest's clock rate whatever the phone's
//!   clock does, with audio kept sample-continuous and held to it in whole
//!   AAC frames ([`crate::ts`] module docs). OBS's Media Source plays PTS
//!   at its own clock rate, so with the phone's capture times
//!   (`capture`, the behaviour before) a phone clock 100 ppm fast made it
//!   fall 0.36 s behind per hour. Video outage detection still measures
//!   capture time; relayed TS (passthrough) is not touched.
//! - **Two sources, one routing** (SWIRL-87). A session of our protocol
//!   muxes its frames here ([`SessionOutput::new`], [`SessionOutput::on_frame`]),
//!   and so does an SRT input session by default (SWIRL-186,
//!   `SWL_SRT_RELAY=remux`: its release thread hands in the demuxed frames
//!   with their release times, [`crate::srt_feed`]); with
//!   `SWL_SRT_RELAY=passthrough`, or after a fallback, it hands in the
//!   sender's MPEG-TS messages, which go out unchanged
//!   ([`SessionOutput::passthrough`], [`SessionOutput::on_ts`]). Routes,
//!   the newest-wins key stacks, caller queues and slow-caller handling are
//!   the same for both ([`RouteOwner`] only names the owner in logs). A
//!   caller of relayed TS starts at a random access point on the video PID
//!   with the latest PAT and PMT in front ([`ts_gate`](crate::ts_gate)),
//!   or with plain passthrough when the stream gives nothing to gate on
//!   ([`GateConfig`]).
//! - **Video outage** (SWIRL-161; relayed TS SWIRL-164). The camera stops
//!   while audio goes on (camera off or taken by another app on the phone).
//!   OBS's Media Source falls behind for good after a hole of about 2 s or
//!   more in the video timestamps (measured with the fake phone and a 10 s
//!   gap: the OBS delay went from 26 s to 76 s and kept growing with the
//!   audio-only TS sent on; from 13 s to 21 s and growing with nothing sent
//!   during the gap, so the trigger is the jump in the video timestamps,
//!   not the audio-only stretch). Measured on 2026-11-23 (SWIRL-171), OBS
//!   recovers from holes of 1.03, 1.63 and 1.83 s and breaks for good at
//!   2.03 s and 2.23 s; camera flips (0.6–0.7 s) are fine too. Only a new
//!   SRT connection cures a broken Media Source.
//!   - `fill` (default since SWIRL-185, [`VideoOutageMode::Fill`]): the
//!     callers stay and the video stream never has a hole: from 100 ms
//!     without video the muxer sends skip frames ([`crate::skip_frame`]:
//!     the last picture again, a few dozen bytes) at the stream's frame
//!     rate until a real keyframe comes (the phone is asked for one), and
//!     [`SessionOutput::tick`] (the session's timer) fills video and audio
//!     (silent AAC) when nothing comes at all for 250 ms
//!     ([`crate::ts`] module docs). They come at the frame rate because
//!     OBS's decoder runs with frame threads and gives a picture only some
//!     15 packets later: a slower filler would stall the Media Source for
//!     15 filler intervals. One log line when skip frames start and one
//!     when video is back at a keyframe; the counters are in the session
//!     stats. A stream no skip frame can be made for falls back to `close`
//!     (logged once).
//!   - `close` (the default from SWIRL-161 to SWIRL-185): the output closes
//!     the session's callers when an audio frame is captured more than the
//!     threshold (`SWL_SRT_VIDEO_OUTAGE_MS`, default 1.5 s) after the last
//!     muxed video frame ([`VideoOutageMode::Close`],
//!     `SWL_SRT_VIDEO_OUTAGE`). OBS reconnects after its Media Source
//!     "reconnect delay" and, as any new caller, starts at the first
//!     keyframe after video is back; with that the delay stayed at the
//!     normal ~4 s, and sound was back about 2 s after the picture, but the
//!     A/V offset in OBS is decided anew at every reconnect (SWIRL-185).
//!   - `off` keeps the audio-only TS going (the behaviour before SWIRL-161).
//!
//!   One log line when an outage passes the threshold and one when video is
//!   back, in all modes; the sender threads of closed callers log
//!   `reason="video outage"`. The recording and the plugin feed are not
//!   affected (their own outputs) and keep the audio.
//!
//!   The relayed TS of an SRT input session in passthrough gets the same
//!   close (SWIRL-164; in `fill` mode too, there is no filler for relayed
//!   bytes; the remuxed output of SWIRL-186 is muxed here and fills):
//!   SWIRL-163 measured ffmpeg as SRT sender with a 3 s video
//!   hole (audio going on) leaving OBS distorted for the rest of the run.
//!   There the gate's scan of each message ([`TsGate::scan`]) tells
//!   payload on the video PID from payload of the program's other
//!   elementary streams (audio); PSI, null packets, a separate PCR PID and
//!   PCR-only packets on the video PID count as neither. An outage starts
//!   when audio has kept arriving for more than the threshold without video
//!   payload, by arrival time: SRT's TSBPD delivers with the sender's
//!   timing, and it needs no PES parsing of every packet and no handling of
//!   timestamp wraps. It is measured from the first audio after the last
//!   video payload, so a stall of everything followed by a burst is none.
//!   Never for a program without video, before the first video payload, or
//!   on messages that are not whole TS packets. In `close` mode callers
//!   that attach during it get nothing until the first video payload: not
//!   by the gate's wait bound, not by the plain fallbacks, and also not
//!   with the gate off. From there the normal join rules apply, and their
//!   wait bound starts then. A relayed stream with under ~1 video frame per second while
//!   audio flows (a slideshow) counts as an outage at the default 1.5 s:
//!   `SWL_SRT_VIDEO_OUTAGE_MS` (up to 10 s) or `off` is the knob.

use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender, TrySendError, sync_channel};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use protocol::{Frame, FrameType};
use srt::{
    AcceptFilter, ConnectRequest, ErrorKind, Options, RejectCode, SocketState, SrtListener,
    SrtSocket,
};
use tokio::sync::{Notify, mpsc};
use tracing::{debug, info, warn};
use zeroize::Zeroizing;

use crate::frame_grid::HandoverConfig;
use crate::ratelimit::{InvalidLimiter, RateLimit};
use crate::server::{LogLimiter, ServerStats, add, inc, lock};
use crate::session::SessionId;
use crate::ts::{
    FillConfig, FillNote, PID_AUDIO, TS_PACKET_LEN, TimestampMode, TsMuxer, us_to_90k,
};
use crate::ts_gate::{GateStats, TsGate};

mod caller;
mod fanout;
mod listener;
mod routes;
mod session_build;
mod session_callers;
mod session_frames;
mod session_relay;
mod session_types;

#[cfg(test)]
use caller::{LEAD_SEND_SPEED, LeadHold};
use caller::{QueueCounters, Subscriber, send_loop};
#[cfg(test)]
use fanout::pes_pts;
use fanout::{PTS_MASK, fan_out, relay_outage};
pub use listener::{SrtOutput, SrtOutputError};
pub(crate) use routes::unique_keys;
use routes::{CallerKey, CallerSlot, Route, Routes};
pub use routes::{KeyChange, Registration};
pub use session_types::{
    DEFAULT_VIDEO_OUTAGE_THRESHOLD, FILL_TICK, GateConfig, PassthroughStats, START_AUDIO_AFTER,
    VideoOutageConfig, VideoOutageMode,
};
use session_types::{Join, Passthrough, RelayOutage, Source, VideoOutage};

/// Payload of one SRT message: 7 TS packets.
pub const MESSAGE_LEN: usize = srt::LIVE_PAYLOAD_SIZE;
/// New callers waiting for their session task.
const CALLER_QUEUE: usize = 8;
const ACCEPT_POLL: Duration = Duration::from_millis(200);
/// A send that blocks longer drops the message.
const SEND_TIMEOUT: Duration = Duration::from_millis(500);
/// Log target of the per-caller stats line (see the module docs).
pub const CALLER_STATS_TARGET: &str = "ingest::srt_out::caller_stats";
/// How often an idle caller thread checks that its socket is connected.
const STATE_POLL: Duration = Duration::from_millis(100);
/// How often a sending caller logs its stats.
const CALLER_STATS_EVERY: Duration = Duration::from_secs(1);
/// Default caller lead (`SWL_SRT_CALLER_LEAD_MS`; module docs).
pub const DEFAULT_CALLER_LEAD: Duration = Duration::from_millis(800);
/// Largest caller lead.
pub const MAX_CALLER_LEAD: Duration = Duration::from_secs(3);
/// Live callers at most per output key and per node
/// (`SWL_SRT_MAX_CALLERS`, `SWL_SRT_MAX_CALLERS_NODE`; module docs).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CallerCaps {
    pub per_key: usize,
    pub node: usize,
}

/// Room for OBS (one or two callers) plus stale callers of a reconnect.
pub const DEFAULT_CALLER_CAPS: CallerCaps = CallerCaps {
    per_key: 4,
    node: 64,
};
/// Largest `SWL_SRT_MAX_CALLERS`.
pub const MAX_CALLERS_PER_KEY: usize = 64;
/// Largest `SWL_SRT_MAX_CALLERS_NODE`.
pub const MAX_CALLERS_NODE: usize = 4096;

impl Default for CallerCaps {
    fn default() -> Self {
        DEFAULT_CALLER_CAPS
    }
}
/// Refused output keys a source may try: a burst, then this many per
/// second. About 10 OBS sources behind one NAT, each retrying every ~2 s
/// while its phone is offline, stay under it indefinitely.
const REFUSED_LIMIT: RateLimit = RateLimit {
    burst: 60,
    per_second: 5.0,
};
/// Sources the refused-key budget tracks (as the SRT input).
const REFUSED_SOURCES: usize = 65_536;
/// A lead holds at most the lead at this rate (bytes per second,
/// 20 Mbit/s) ...
const LEAD_CAP_BYTES_PER_SEC: u64 = 20_000_000 / 8;
/// ... and at least this much (a large keyframe).
const LEAD_CAP_MIN_BYTES: usize = 512 * 1024;

/// The output key in an SRT `streamid`: the plain key, or the `r=` value
/// of the access-control syntax `#!::r=<key>,...` (same as ingest-media's
/// `parse_stream_key`). Empty if there is none.
pub fn parse_stream_key(stream_id: &str) -> &str {
    match stream_id.strip_prefix("#!::") {
        Some(rest) => rest
            .split(',')
            .find_map(|pair| pair.strip_prefix("r="))
            .unwrap_or(""),
        None => stream_id,
    }
}

/// A caller accepted for a session.
#[derive(Debug)]
pub struct NewCaller {
    pub socket: SrtSocket,
    pub peer: Option<SocketAddr>,
    key: CallerKey,
    /// The output's caller lead ([`SrtOutput::caller_lead`]).
    lead: Duration,
    /// Held until the caller's sender thread ends.
    slot: CallerSlot,
}

/// Whose output a route is: a session of our protocol, or an SRT input
/// session (SWIRL-87, numbered per process). Only for logs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RouteOwner {
    Live(SessionId),
    SrtInput(u64),
}

impl From<SessionId> for RouteOwner {
    fn from(id: SessionId) -> Self {
        RouteOwner::Live(id)
    }
}

impl std::fmt::Display for RouteOwner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RouteOwner::Live(id) => id.fmt(f),
            RouteOwner::SrtInput(n) => write!(f, "srt-in-{n}"),
        }
    }
}

/// What reaches a session through its registration: a new caller, or the
/// output of an older session of the same output keys (SWIRL-185).
#[derive(Debug)]
pub enum Incoming {
    Caller(NewCaller),
    Handover(Handover),
}

impl Incoming {
    /// The output key a new caller connected with (a secret: never log
    /// it); `None` for a hand-over. Its keyframe wish is a join on this key
    /// (SWIRL-144, [`crate::keyframe_policy`]).
    pub(crate) fn caller_key(&self) -> Option<&str> {
        match self {
            Incoming::Caller(c) => Some(&c.key.0),
            Incoming::Handover(_) => None,
        }
    }
}

/// The muxed output of a session whose output keys moved to a newer
/// session (the phone came back with a new session), with its connected
/// callers, so they keep one continuous stream ([`SessionOutput::key_moved`],
/// [`SessionOutput::incoming`]).
#[derive(Debug)]
pub struct Handover {
    from: RouteOwner,
    muxer: Box<TsMuxer>,
    subscribers: Vec<Subscriber>,
    /// The muxer's clock: its release times are µs since this instant.
    clock: Instant,
    fill_fallback: bool,
}

// ---------------------------------------------------------------------------
// Per-session side

/// Why the session dropped a caller's queue, for the caller's close log
/// line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
enum CloseReason {
    /// The session ended (or the output went away): the default.
    SessionEnded = 0,
    /// A video outage closed the callers (SWIRL-161).
    VideoOutage = 1,
    /// A newer session took the caller's output key (SWIRL-129).
    KeyMoved = 2,
    /// The session that took the output over sends another video codec.
    CodecChanged = 3,
    /// A remuxed SRT input fell back to passthrough (SWIRL-186).
    RelayFallback = 4,
    /// A re-check took the caller's output key off the session (SWIRL-143).
    KeyRemoved = 5,
    /// The phone stopped the stream (SWIRL-137): the caller gets the rest
    /// of it before its socket closes.
    StreamEnded = 6,
}

impl CloseReason {
    fn as_str(self) -> &'static str {
        match self {
            CloseReason::SessionEnded => "session ended",
            CloseReason::VideoOutage => "video outage",
            CloseReason::KeyMoved => "output key moved",
            CloseReason::CodecChanged => "video codec changed",
            CloseReason::RelayFallback => "relay fell back to passthrough",
            CloseReason::KeyRemoved => "output key removed",
            CloseReason::StreamEnded => "stream ended",
        }
    }
}

/// The session's MPEG-TS output: the muxer of feed 0 (or the relayed TS of
/// an SRT sender) and the callers. Feeds other than 0 are not output (one
/// program per session for now).
#[derive(Debug)]
pub struct SessionOutput {
    session: RouteOwner,
    source: Source,
    subscribers: Vec<Subscriber>,
    queue: usize,
    stats: Arc<ServerStats>,
    drop_log: LogLimiter,
    /// Callers come and go at the peer's will: their lines are limited.
    attach_log: LogLimiter,
    close_log: Arc<Mutex<LogLimiter>>,
    /// The config of both sources; the capture times are of the muxed
    /// output only (a relayed one keeps its state in [`RelayOutage`]).
    outage: VideoOutage,
    /// The session clock (release times are µs since it) and the muxer's
    /// clock (another session's, after a hand-over).
    epoch: Instant,
    clock: Instant,
    /// `fill` mode, but no skip frames for this stream: outages close.
    fill_fallback: bool,
    /// How the muxer aligns a new source taken over (`SWL_SRT_HANDOVER_GRID`).
    handover: HandoverConfig,
    /// When the muxed output last got anything (frames or a tick).
    last_out: Option<Instant>,
    /// When [`Self::tick`] last ran.
    last_tick: Option<Instant>,
    handovers_in: u64,
    handovers_out: u64,
}

/// Counters for the session-end log line.
#[derive(Debug, Clone, Copy, Default)]
pub struct SessionOutputStats {
    pub callers: usize,
    pub video_frames: u64,
    pub audio_frames: u64,
    pub audio_silence_frames: u64,
    pub audio_gaps_unfilled: u64,
    /// Release-clock audio correction (SWIRL-145, [`crate::ts::MuxStats`]).
    pub audio_drift_dropped: u64,
    pub audio_drift_inserted: u64,
    pub audio_resyncs: u64,
    /// Video outages detected (SWIRL-161, relayed TS SWIRL-164), in both
    /// modes.
    pub video_outages: u64,
    /// The filler (SWIRL-185, [`crate::ts::MuxStats`]): skip frames, video
    /// holes bridged, silent frames from the timer.
    pub video_fill_frames: u64,
    pub video_fills: u64,
    pub audio_fill_frames: u64,
    /// Outputs taken over from an older session of the same keys, and
    /// handed over to a newer one.
    pub handovers_in: u64,
    pub handovers_out: u64,
}

#[cfg(test)]
mod tests;
