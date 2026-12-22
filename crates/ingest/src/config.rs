//! Receiver settings (architecture §5.3, §16).
//!
//! `ingest serve` reads them from the environment:
//!
//! | Variable | Default | |
//! |---|---|---|
//! | `SWL_LISTEN` | `0.0.0.0:7000` | UDP listen address for phones (public by design: every packet is authenticated and encrypted) |
//! | `SWL_UDP_RCVBUF_MIB` | `8` | receive buffer (`SO_RCVBUF`) asked for the phone socket, 0..=256 MiB, `0` = the kernel default (SWIRL-268, [`udp_socket`](crate::udp_socket)). Both links of every session arrive on this one socket; the kernel's default (about 208 KiB) holds about 0.15 s at 6 Mbit/s, so a process stall longer than that loses packets in the kernel. 8 MiB (Linux doubles it to 16 MiB for its bookkeeping) holds about 1.5 s of five 6 Mbit/s sessions. Linux grants at most `net.core.rmem_max` (a host setting, not settable per container): the start log line shows asked and granted and warns when granted is smaller |
//! | `SWL_OUTPUT_DIR` | `./recordings` | recordings, one directory per session |
//! | `SWL_TRACE_DIR` | unset (off) | per-session packet traces, with the frame lines the frame timing join reads (SWIRL-194, [`trace`](crate::trace)) |
//! | `SWL_LATENCY_MS` | `2000` | fallback latency budget, 800..=10000, for a session whose lookup has no `latency_ms` (rest-api older than SWIRL-133); a session's own value wins |
//! | `SWL_RECORD` | `0` | recordings on (`1`/`true`/`on`) or off (`0`/`false`/`off`) |
//! | `SWL_RECORD_MAX_SESSION_MIB` | `4096` | size cap of one session's recording; at the cap that recording stops, the stream continues |
//! | `SWL_RECORD_MAX_TOTAL_MIB` | `20480` | size cap of `SWL_OUTPUT_DIR`; at the cap a recording stops, the stream continues ([`recorder`](crate::recorder)) |
//! | `SWL_RECORD_CLEANUP` | `0` | `1`/`true`/`on`: at the total cap the oldest finished recordings are deleted first (down to 90 %); off: the ingest never deletes a recording |
//! | `SWL_SRT_OUTPUT` | `127.0.0.1:9000` | SRT output listener for OBS (plain SRT), `off` to disable |
//! | `SWL_SRT_EGRESS_LATENCY_MS` | `300` | SRT latency of the output, 20..=10000; match OBS's `latency=` |
//! | `SWL_SRT_VIDEO_OUTAGE` | `fill` | what the SRT output does when video stops while audio goes on (SWIRL-161, SWIRL-164, SWIRL-185; [`VideoOutageMode`]). OBS's Media Source holds its audio back while a video frame is missing and falls behind for good after a hole of about 2 s or more in the video timestamps; only a new SRT connection cures it. `fill` (phone sessions): the callers stay; from 100 ms without video the TS goes on with skip frames (the last picture again, a few dozen bytes each) at the stream's frame rate until a real keyframe comes, and with no media at all for 250 ms silent audio too, so OBS's timeline never stops; a session that takes over the output keys (the phone came back with a new session) takes the output with its callers and continues the timeline. A video stream the skip frames cannot be made for (interlaced H.264, separate colour planes, H.264 POC type 1 with deltas, HEVC SCC) and relayed SRT input fall back to `close`. `close`: when video has been missing for `SWL_SRT_VIDEO_OUTAGE_MS` while audio flows, the ingest closes the session's SRT callers; they reconnect and start at the first keyframe after video is back (the default before SWIRL-185). `off`: the audio-only TS goes on (OBS falls behind). The plugin path and recordings are not affected and keep the audio |
//! | `SWL_SRT_VIDEO_OUTAGE_MS` | `1500` | how long video must be missing while audio flows before it counts (and is logged) as a video outage, and in `close` mode closes the callers, 200..=10000 (the `fill` filler starts after 100 ms regardless): for a phone session an outage starts when an audio frame is captured more than this after the last video frame; for an SRT input session when audio packets have kept arriving this long without payload on the video PID (arrival time: SRT delivers with the sender's timing). Measured on 2026-11-23 (SWIRL-171): OBS's Media Source recovers from video holes of 1.03, 1.63 and 1.83 s and breaks for good at 2.03 s and 2.23 s; 1500 ms leaves holes under 1.5 s alone (a lost video frame leaves a hole of up to one keyframe interval, 2 s in the app) and still closes 0.5 s before the point where OBS breaks. A relayed stream with under ~1 video frame per second while audio flows (a slideshow) counts as an outage at 1500 ms: raise this or set `SWL_SRT_VIDEO_OUTAGE=off` for it |
//! | `SWL_SRT_CALLER_LEAD_MS` | `800` | 0..=3000: lead of every SRT output caller (SWIRL-185, [`srt_out`](crate::srt_out) module docs). A caller's stream from its entry point (the keyframe) on is held this long and then sent at 4x real time until it has caught up (a 400 ms lead after 533 ms), after that live with no added delay, so the caller holds this much stream ahead of its own pacing clock. OBS's Media Source paces by PTS from the first frame's arrival (a lead margin of zero) and libobs delays the source's video for good by every render tick that finds no frame, so without a lead every frame later than the start phase (ingress jitter, the start of a fill, a stall and burst) leaves video late for good. Costs this much more Media Source latency and a caller's start this much later. The held data is capped at the lead at 20 Mbit/s (at least 512 KiB); a fuller hold is sent at once with a warning. `0`: no lead (the behaviour before) |
//! | `SWL_SRT_MAX_CALLERS` | `4` | 1..=64: live SRT output callers per output key (SWIRL-458, [`srt_out`](crate::srt_out) module docs). One more is rejected in the handshake (1402, overload). Room for OBS (one or two callers) plus a stale caller of a reconnect, which holds its slot until a send fails (about 5 s, libsrt's peer idle timeout) |
//! | `SWL_SRT_MAX_CALLERS_NODE` | `64` | 1..=4096: live SRT output callers of all keys together; one more is rejected the same way |
//! | `SWL_SRT_TIMESTAMPS` | `release` | which clock the SRT output's MPEG-TS of a phone session is stamped on (SWIRL-145, [`TimestampMode`]). `release`: the ingest's release clock (the playout clock the plugin path presents on), so OBS's Media Source, which plays PTS at its own clock rate, does not fall behind or run dry when the phone's clock runs fast or slow against the ingest's; audio stays sample-continuous and is held within 0.75 AAC frame of the video timeline by leaving out or inserting a frame now and then (at 100 ppm about every 213 s). `capture`: the phone's capture timestamps (the behaviour before). Recordings and relayed TS (passthrough) are not affected; the remuxed SRT output of SRT input sessions (SWIRL-186) is always on the release clock |
//! | `SWL_SRT_HANDOVER_GRID` | `av` | what the SRT output keeps when a new source continues it (a phone session that took the output over from the phone's previous session, or a remuxed SRT input's new timeline; SWIRL-185, [`HandoverGrid`], [`ts`](crate::ts) module docs). The whole new source (audio and video alike, so its own A/V relation stays exact) is shifted. `av`: its first audio frame lands exactly on the running audio timeline and, of the shifts that do that (one AAC frame apart), the smallest one that puts its first video frame within 1 ms of the old source's video frame grid (estimated from its last 64 frames; else the closest), 0 to 280 ms later (earlier too with `SWL_SRT_HANDOVER_EARLY_MS`); the new source's first frames wait (at most 150 ms) until one audio and one video frame came. Later only, at 30 fps and 48 kHz the video lands within 2 ms of the grid (1 ms with shifts earlier allowed). Costs up to 280 ms more SRT output latency after a reconnect, nothing of the caller lead. An old video too irregular for a grid (spread over a quarter frame) falls back to `audio`. OBS's Media Source presents video on its own frame ticks, so a new phase of the frame grid moved the picture against the audio by up to one frame for the rest of the stream (measured 2026-11-25: +5 to +27 ms). `audio`: only the audio timeline, a shift of at most half an AAC frame (the behaviour before, byte for byte) |
//! | `SWL_SRT_HANDOVER_EARLY_MS` | `0` | 0..=280: how far `SWL_SRT_HANDOVER_GRID=av` may also move a new source earlier (at most half of `SWL_SRT_CALLER_LEAD_MS`). Earlier shifts reach every grid residue (within 1 ms of the grid at 30 fps / 48 kHz instead of 2 ms), but take that much of the caller's lead margin for good, and the gap filler runs that far behind real time while a new source is awaited. OBS measured one frame slip after a phone blackout with a 400 ms lead, none with 800 ms; less than 800 ms of margin is untested, so the default is 0 (later only, the filler's timing as before) |
//! | `SWL_STATS_INTERVAL_MS` | `10000` | period of the `session stats` and `plugin stats` log lines, `0` = off |
//! | `SWL_PLUGIN_LISTEN` | `127.0.0.1:7001` | UDP address for OBS plugin connections, `off` to disable |
//! | `SWL_PLUGIN_DEV_SESSIONS` | unset | JSON file with dev plugin sessions (local only, [`dev_sessions`](crate::plugin::dev_sessions)) |
//! | `SWL_PLUGIN_LATENCY_MS` | `300` | fallback latency budget of plugin connections, 100..=2000, for credentials without `latency_ms`; a connection's own value wins |
//! | `SWL_PLUGIN_AUDIO` | `release` | how a phone session's plugin feed stamps its audio (SWIRL-183, SWIRL-175, [`PluginAudioMode`]). `release`: each real frame's release time, no drift correction (the plugin resamples to the stamps), holes (by capture time, up to 2 s) filled with silent frames stamped back from the next real frame; `continuous` (for a plugin without the resampler): sample-continuous, held within 0.75 AAC frame of the release time by leaving out or inserting a frame now and then, holes (by capture time, up to 2 s) filled with silent frames, because OBS keeps audio sample-continuous within 70 ms; `frame`: each frame's release time (the behaviour before; for fake phones faster than real time). SRT input feeds are always continuous |
//! | `SWL_BITRATE_CONTROL` | `1` | server-driven bitrate control (§4.7): `FEEDBACK` with a video target every 100 ms; off (`0`/`false`/`off`): no target, keyframe requests only |
//! | `SWL_BITRATE_MAX_KBPS` | `6000` | ceiling of the video target, 100..=50000; a session's `max_bitrate_kbps` from its lookup wins (SWIRL-118) |
//! | `SWL_BITRATE_MIN_KBPS` | `500` | floor of the video target, 100..=`SWL_BITRATE_MAX_KBPS` |
//! | `SWL_BITRATE_START_KBPS` | `2500` | first target of a new stream, floor..=ceiling (a lower session ceiling caps it) |
//! | `SWL_BITRATE_DISPERSION_RAMP` | `1` | grow fast while frame-burst dispersion shows room; turn off when the phone paces its sends (SWIRL-135) |
//! | `SWL_BITRATE_TUNING` | `default` | named tuning of the bitrate controller ([`bitrate::PRESETS`](crate::bitrate::PRESETS)): `default` (production), or a SWIRL-209 candidate against the saw-tooth on weak cellular for test runs (`s209-anchor`, `s209-depth`, `s209-cap`, `s209-hyst`, `s209-ac`, `s209-all`, `s209-all-ceil`, `s209-acap`, `s209-acap15`, `s209-acaph`; see [`bitrate::preset`](crate::bitrate::preset)); an unknown name fails the start. `SWL_BITRATE_DISPERSION_RAMP` applies on top. Shown in the session start log line and the bitrate trace's `start` line |
//! | `SWL_BITRATE_FIXED_KBPS` | unset (off) | fixed-target mode for ground-truth runs (SWIRL-159): every `FEEDBACK` carries this target (clamped to the session's floor and ceiling) instead of the controller's, which still runs and logs the cuts it would have made; floor..=ceiling, needs `SWL_BITRATE_CONTROL` on |
//! | `SWL_BITRATE_TRACE_DIR` | unset (off) | per-session bitrate control input recording for the replay tool (SWIRL-159, [`bitrate_trace`](crate::bitrate_trace)) |
//! | `SWL_SRT_INPUT` | unset (off) | SRT input for SRT senders (IRL Pro, Moblin, Larix, OBS), protocol `srt` (SWIRL-87, [`srt_in`](crate::srt_in)); ingest-media's public `INGEST_SRT_PORT` (8888). Public by design, like the phone listener: every sender is authorized by stream key. Senders are authorized at rest-api through the session client (`SWL_REST_API_URL`, `SWL_NODE_API_KEY`; SWIRL-413) |
//! | `SWL_SRTLA_INPUT` | unset (off) | SRT input fed by BELABOX `srtla_rec` over local UDP, protocol `srtla` (ingest-media's `INGEST_SRTLA_SRT_PORT`, 8889); keep it on loopback or the container network |
//! | `SWL_SRTLA_LISTEN` | unset (off) | public UDP address of the built-in SRTLA front (SWIRL-469, [`srtla_front`](crate::srtla_front)), for example `0.0.0.0:5000`: bonded senders (IRL Pro, Moblin, BELABOX) register their links here; the front reorders and feeds an internal SRT listener on 127.0.0.1, protocol `srtla`. Public by design: every sender is authorized by stream key. `SWL_SRTLA_INPUT` (behind `srtla_rec`) stays as it is |
//! | `SWL_SRTLA_REORDER` | `1` | reorder buffer of the SRTLA front (design §4.4): the internal listener then runs with `SRTO_LOSSMAXTTL` 0. `0` forwards in arrival order, and the internal listener takes `SWL_SRTLA_LOSSMAXTTL` (the off switch) |
//! | `SWL_SRT_INGRESS_LATENCY_MS` | `4000` | SRT receive latency of both inputs, 20..=20000 (ingest-media's `INGEST_SRT_INGRESS_LATENCY_MS`, or its legacy `INGEST_SRT_LATENCY_MS`); the larger of this and the sender's wins. The delay map recommends revisiting 4000: the end-to-end delay follows it one to one |
//! | `SWL_SRT_LOSSMAXTTL` | `0` | `SRTO_LOSSMAXTTL` (maximum reorder tolerance, packets, 0..=1000) of the SRT input; 0 as ingest-media: a gap is reported lost at once. libsrt holds a gap's immediate loss report until that many more packets arrived, starting each connection at the maximum, lowering it after in-order runs and raising it again on reordering; the periodic NAK report is not held back ([`SrtInputSettings`](crate::srt_in::SrtInputSettings)) |
//! | `SWL_SRTLA_LOSSMAXTTL` | `40` | the same for the SRTLA input: 40 behind `srtla_rec` as the srtla README asks (SWIRL-154, SWIRL-193; ingest-media never set it), so packets a bonded sender's links reorder are not reported lost at once; `0` turns it off. Unset or empty: the default |
//! | `SWL_SRT_INPUT_MAX_SESSIONS` | `64` | SRT input sessions at most (both inputs, authorizations in flight included); more are rejected in the handshake (1402) |
//! | `SWL_SRT_INPUT_MAX_PENDING` | `16` | senders waiting for their authorize at most; more are rejected in the handshake (1402) |
//! | `SWL_SRT_INPUT_MAX_PENDING_PER_SOURCE` | `4` | of those, from one source at most (IPv4 address, IPv6 /64; behind `srtla_rec` only the cap above applies); more are rejected in the handshake (1402, SWIRL-508). Above `SWL_SRT_INPUT_MAX_PENDING` it has no effect |
//! | `SWL_SRT_INPUT_MAX_PER_ACCOUNT` | `2` | authorized SRT input sessions of one account at most (both inputs); one more is closed after its authorize and its ingest session ended (SWIRL-456) |
//! | `SWL_SRT_KEYFRAME_GATE` | `1` | an OBS caller of an SRT input session starts at a keyframe (random access point on the video PID, PAT/PMT first) instead of mid-GOP; off: plain passthrough from the next message, as ingest-media |
//! | `SWL_SRT_PLUGIN_FEED` | `1` | an SRT input session is also a plugin feed under its output keys (SWIRL-165): its TS is demuxed into frames for subscribed StreamWizard OBS plugins ([`ts_demux`](crate::ts_demux)), next to the SRT output (`SWL_SRT_RELAY`). Only with the plugin listener (`SWL_PLUGIN_LISTEN`) on; off: SRT output only |
//! | `SWL_SRT_PLUGIN_HOLD_MS` | `100` | 0..=2000: margin of an SRT input session's release scheduler (its plugin feed and, `SWL_SRT_RELAY=remux`, its SRT output) ([`srt_feed`](crate::srt_feed)): frames are released at PTS + the largest arrival − PTS of the start window (at least 1 s, until that delay is stable, at most SRT latency + 3 s) + this, then the offset slews (1 ms/s) up when frames come within hold/2 of it and down when they stay 1.5 × hold below it for 10 s, and steps over standing queues and timestamp jumps (SWIRL-186) |
//! | `SWL_SRT_RELAY` | `remux` | how an SRT input session's MPEG-TS reaches the SRT output (SWIRL-186, [`RelayMode`](crate::srt_in::RelayMode)). `remux`: demuxed, released by the session's release scheduler (the plugin feed's) and muxed again on the release clock, with the protection of phone sessions' output (silent AAC in audio holes, skip frames through video outages, one continuous timeline, the same start for every caller, the output handed over to a reconnecting sender); streams it cannot carry (video not H.264/HEVC, audio not AAC-LC 1-2 ch ADTS, B-frames, more than one video or audio stream or a data stream, more than one program) fall back to passthrough with one warning. Adds the release scheduler's hold to the delay. `passthrough`: the sender's TS unchanged (SWIRL-87, the behaviour before) |
//! | `SWL_HEALTH_LISTEN` | `127.0.0.1:8091` | `GET /health` for Docker's healthcheck (`ingest health`) `off` to disable (SWIRL-151, [`health`](crate::health)); plain HTTP without auth, so loopback or a private network only. Read by `main.rs`, not part of [`ServerConfig`] |
//!
//! `ingest serve` logs its version and every effective setting (this
//! config's and the session client's `Debug`, secrets redacted) in one
//! `starting` line at start.
//!
//! `SWL_REST_API_URL` and `SWL_NODE_API_KEY` are read by
//! [`SessionClient::from_env`](crate::session::SessionClient::from_env).
//!
//! Not from the environment (tests and code only): the SRT input's peer
//! idle timeout (libsrt's 5 s, which ends a silent sender), the keyframe
//! gate's wait bound (3 s, longer for a longer keyframe interval), the
//! per-address budget of refused stream keys (burst 20, 1 per second),
//! the keyframe request limits of phone sessions (at most one per second,
//! and per measured keyframe interval; joins per output key: burst 3, 1
//! per 20 s; SWIRL-144), and, like the invalid-packet budget and the other
//! lookup bounds, the lookup budget of new session ids
//! ([`ServerConfig::lookup_limits`]: per source 4 in flight and 10 misses,
//! 1 more per 30 s; per node 10 lookups/s, burst 32; SWIRL-179; phone
//! socket only). The plugin socket's session limits (SWIRL-222): at most
//! `max_plugin_conns` connections (1024, dev ones included), per user at
//! most `max_plugin_conns_per_user` looked-up ones (4) and
//! `max_spent_per_user` spent ids (512; SWIRL-459), a re-check of each
//! looked-up connection every `plugin_recheck_interval` (30 s; every
//! `plugin_idle_recheck_interval`, 300 s, while it is idle), and for its
//! rest-api lookups the phone socket's
//! numbers with their own counts: `max_pending_lookups` (32; on the phone
//! socket at most `max_new_lookups` (24) of them for new ids, SWIRL-261),
//! `negative_ttl` (10 s), `max_negative_entries` (65536) and
//! `max_known_sessions` (65536 connections, lookups and spent ids). The
//! phone key ring also caps the ids one user holds,
//! `max_known_sessions_per_user` (512, `SWL_MAX_KNOWN_SESSIONS_PER_USER`,
//! at least 1; SWIRL-460), so one account cannot fill `max_known_sessions`.
//!
//! The OBS-facing listeners (`SWL_SRT_OUTPUT`, `SWL_PLUGIN_LISTEN`) default
//! to loopback (SWIRL-134): the SRT output is plain SRT with the output key
//! in the stream id. Anything else is set explicitly, preferably a private
//! address (LAN, tailnet). Bound to any other address, `0.0.0.0` and `::`
//! included ([`is_exposed`]), the server warns at start, for
//! `SWL_SRTLA_INPUT` too; in a container that is expected, as long as the
//! host publishes the port on a private address only.

use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::time::Duration;

use protocol::ReliabilityConfig;

use crate::bitrate::{
    BitrateConfig, DEFAULT_MAX_KBPS, DEFAULT_MIN_KBPS, DEFAULT_START_KBPS, Limits,
    MAX_CEILING_KBPS, MIN_FLOOR_KBPS, PRESETS, Tuning, preset,
};
use crate::control::ControlConfig;
use crate::frame_grid::{HANDOVER_MAX_SHIFT, HandoverGrid};
use crate::live::VideoHook;
use crate::lookup_budget::LookupLimits;
use crate::plugin::PluginAudioMode;
use crate::ratelimit::RateLimit;
use crate::recorder::WriteHook;
use crate::session::ConfigError;
use crate::srt_in::{RelayMode, SrtInputSettings};
use crate::srt_out::{
    CallerCaps, DEFAULT_CALLER_LEAD, MAX_CALLER_LEAD, MAX_CALLERS_NODE, MAX_CALLERS_PER_KEY,
    VideoOutageConfig, VideoOutageMode,
};
use crate::ts::TimestampMode;

mod load;

pub const ENV_LISTEN: &str = "SWL_LISTEN";
pub const ENV_UDP_RCVBUF_MIB: &str = "SWL_UDP_RCVBUF_MIB";
pub const ENV_OUTPUT_DIR: &str = "SWL_OUTPUT_DIR";
pub const ENV_TRACE_DIR: &str = "SWL_TRACE_DIR";
pub const ENV_LATENCY_MS: &str = "SWL_LATENCY_MS";
pub const ENV_RECORD: &str = "SWL_RECORD";
pub const ENV_RECORD_MAX_SESSION_MIB: &str = "SWL_RECORD_MAX_SESSION_MIB";
pub const ENV_RECORD_MAX_TOTAL_MIB: &str = "SWL_RECORD_MAX_TOTAL_MIB";
pub const ENV_RECORD_CLEANUP: &str = "SWL_RECORD_CLEANUP";
pub const ENV_SRT_OUTPUT: &str = "SWL_SRT_OUTPUT";
pub const ENV_SRT_LATENCY_MS: &str = "SWL_SRT_EGRESS_LATENCY_MS";
pub const ENV_SRT_VIDEO_OUTAGE: &str = "SWL_SRT_VIDEO_OUTAGE";
pub const ENV_SRT_VIDEO_OUTAGE_MS: &str = "SWL_SRT_VIDEO_OUTAGE_MS";
pub const ENV_SRT_CALLER_LEAD_MS: &str = "SWL_SRT_CALLER_LEAD_MS";
pub const ENV_SRT_MAX_CALLERS: &str = "SWL_SRT_MAX_CALLERS";
pub const ENV_SRT_MAX_CALLERS_NODE: &str = "SWL_SRT_MAX_CALLERS_NODE";
pub const ENV_SRT_TIMESTAMPS: &str = "SWL_SRT_TIMESTAMPS";
pub const ENV_SRT_HANDOVER_GRID: &str = "SWL_SRT_HANDOVER_GRID";
pub const ENV_SRT_HANDOVER_EARLY_MS: &str = "SWL_SRT_HANDOVER_EARLY_MS";
pub const ENV_STATS_INTERVAL_MS: &str = "SWL_STATS_INTERVAL_MS";
pub const ENV_IDLE_HOLD_MAX_MS: &str = "SWL_IDLE_HOLD_MAX_MS";
pub const ENV_IDLE_LINK_QUIET_MS: &str = "SWL_IDLE_LINK_QUIET_MS";
pub const ENV_MAX_KNOWN_SESSIONS_PER_USER: &str = "SWL_MAX_KNOWN_SESSIONS_PER_USER";
pub const ENV_PLUGIN_LISTEN: &str = "SWL_PLUGIN_LISTEN";
pub const ENV_PLUGIN_DEV_SESSIONS: &str = "SWL_PLUGIN_DEV_SESSIONS";
pub const ENV_PLUGIN_LATENCY_MS: &str = "SWL_PLUGIN_LATENCY_MS";
pub const ENV_PLUGIN_AUDIO: &str = "SWL_PLUGIN_AUDIO";
pub const ENV_PLUGIN_MAX_CONNS_PER_USER: &str = "SWL_PLUGIN_MAX_CONNS_PER_USER";
pub const ENV_PLUGIN_MAX_SPENT_PER_USER: &str = "SWL_PLUGIN_MAX_SPENT_PER_USER";
pub const ENV_PLUGIN_IDLE_RECHECK_MS: &str = "SWL_PLUGIN_IDLE_RECHECK_MS";
pub const ENV_BITRATE_CONTROL: &str = "SWL_BITRATE_CONTROL";
pub const ENV_BITRATE_MAX_KBPS: &str = "SWL_BITRATE_MAX_KBPS";
pub const ENV_BITRATE_MIN_KBPS: &str = "SWL_BITRATE_MIN_KBPS";
pub const ENV_BITRATE_START_KBPS: &str = "SWL_BITRATE_START_KBPS";
pub const ENV_BITRATE_DISPERSION_RAMP: &str = "SWL_BITRATE_DISPERSION_RAMP";
pub const ENV_BITRATE_FIXED_KBPS: &str = "SWL_BITRATE_FIXED_KBPS";
pub const ENV_BITRATE_TUNING: &str = "SWL_BITRATE_TUNING";
pub const ENV_BITRATE_TRACE_DIR: &str = "SWL_BITRATE_TRACE_DIR";
pub const ENV_SRT_INPUT: &str = "SWL_SRT_INPUT";
pub const ENV_SRTLA_INPUT: &str = "SWL_SRTLA_INPUT";
pub const ENV_SRTLA_LISTEN: &str = "SWL_SRTLA_LISTEN";
pub const ENV_SRTLA_REORDER: &str = "SWL_SRTLA_REORDER";
pub const ENV_SRT_INGRESS_LATENCY_MS: &str = "SWL_SRT_INGRESS_LATENCY_MS";
pub const ENV_SRT_LOSSMAXTTL: &str = "SWL_SRT_LOSSMAXTTL";
pub const ENV_SRTLA_LOSSMAXTTL: &str = "SWL_SRTLA_LOSSMAXTTL";
pub const ENV_SRT_INPUT_MAX_SESSIONS: &str = "SWL_SRT_INPUT_MAX_SESSIONS";
pub const ENV_SRT_INPUT_MAX_PENDING: &str = "SWL_SRT_INPUT_MAX_PENDING";
pub const ENV_SRT_INPUT_MAX_PENDING_PER_SOURCE: &str = "SWL_SRT_INPUT_MAX_PENDING_PER_SOURCE";
pub const ENV_SRT_INPUT_MAX_PER_ACCOUNT: &str = "SWL_SRT_INPUT_MAX_PER_ACCOUNT";
pub const ENV_SRT_KEYFRAME_GATE: &str = "SWL_SRT_KEYFRAME_GATE";
pub const ENV_SRT_PLUGIN_FEED: &str = "SWL_SRT_PLUGIN_FEED";
pub const ENV_SRT_PLUGIN_HOLD_MS: &str = "SWL_SRT_PLUGIN_HOLD_MS";
pub const ENV_SRT_RELAY: &str = "SWL_SRT_RELAY";

pub const DEFAULT_LISTEN: &str = "0.0.0.0:7000";
/// Loopback: OBS on the same host. Anything else is set explicitly.
pub const DEFAULT_SRT_OUTPUT: &str = "127.0.0.1:9000";
/// Loopback: OBS on the same host. Anything else is set explicitly.
pub const DEFAULT_PLUGIN_LISTEN: &str = "127.0.0.1:7001";
/// 4 GiB: about 1.5 h at 6 Mbit/s.
pub const DEFAULT_RECORD_MAX_SESSION_MIB: u64 = 4096;
/// 20 GiB: about 7.5 stream hours at 6 Mbit/s, five full sessions.
pub const DEFAULT_RECORD_MAX_TOTAL_MIB: u64 = 20 * 1024;
const MIB: u64 = 1024 * 1024;
/// ingest-media's `INGEST_SRT_EGRESS_LATENCY_MS` default.
pub const DEFAULT_SRT_LATENCY_MS: u64 = 300;
/// Default period of the `session stats` log line.
pub const DEFAULT_STATS_INTERVAL_MS: u64 = 10_000;
pub const DEFAULT_OUTPUT_DIR: &str = "./recordings";
/// Default receive buffer of the phone socket (`SWL_UDP_RCVBUF_MIB`): about
/// 1.5 s of five 6 Mbit/s sessions once Linux has doubled it (SWIRL-268).
pub const DEFAULT_UDP_RCVBUF_MIB: u64 = 8;
/// Largest `SWL_UDP_RCVBUF_MIB`.
pub const MAX_UDP_RCVBUF_MIB: u64 = 256;

/// Server-driven bitrate control of phone sessions (SWIRL-38, §4.7).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BitrateSettings {
    /// `SWL_BITRATE_CONTROL`. Off: `FEEDBACK` only for keyframe requests,
    /// with target 0 (no target), as before SWIRL-38.
    pub enabled: bool,
    /// Ceiling (`SWL_BITRATE_MAX_KBPS`): the streamer's maximum, unless the
    /// session lookup has its own `max_bitrate_kbps`.
    pub max_kbps: u32,
    /// Floor (`SWL_BITRATE_MIN_KBPS`).
    pub min_kbps: u32,
    /// First target of a new stream (`SWL_BITRATE_START_KBPS`).
    pub start_kbps: u32,
    /// Fast growth from frame-burst dispersion
    /// (`SWL_BITRATE_DISPERSION_RAMP`); see [`Tuning::dispersion_ramp`].
    pub dispersion_ramp: bool,
    /// Fixed-target mode (`SWL_BITRATE_FIXED_KBPS`, SWIRL-159); see
    /// [`BitrateConfig::fixed_kbps`]. `None`: off.
    pub fixed_kbps: Option<u32>,
    /// The named tuning (`SWL_BITRATE_TUNING`, SWIRL-209): one of
    /// [`PRESETS`], `default` unless set.
    pub tuning_preset: &'static str,
}

impl Default for BitrateSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            max_kbps: DEFAULT_MAX_KBPS,
            min_kbps: DEFAULT_MIN_KBPS,
            start_kbps: DEFAULT_START_KBPS,
            dispersion_ramp: true,
            fixed_kbps: None,
            tuning_preset: "default",
        }
    }
}

impl BitrateSettings {
    /// Whether `kbps` is a usable per-session ceiling: at least the floor,
    /// at most [`MAX_CEILING_KBPS`].
    pub fn valid_ceiling(&self, kbps: u32) -> bool {
        (self.min_kbps..=MAX_CEILING_KBPS).contains(&kbps)
    }

    /// The controller settings of a session with this ceiling.
    pub fn session_config(&self, ceiling_kbps: u32) -> BitrateConfig {
        let limits = Limits {
            floor_kbps: self.min_kbps,
            ceiling_kbps: self.max_kbps,
            start_kbps: self.start_kbps,
        }
        .with_ceiling(ceiling_kbps);
        BitrateConfig {
            enabled: self.enabled,
            limits,
            tuning: Tuning {
                dispersion_ramp: self.dispersion_ramp,
                ..preset(self.tuning_preset).unwrap_or_default()
            },
            fixed_kbps: self.fixed_kbps,
            ..BitrateConfig::default()
        }
    }
}

/// Settings of the UDP receiver. All limits bound memory per server.
#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub listen: SocketAddr,
    /// Receive buffer (`SO_RCVBUF`) asked for the phone socket, bytes
    /// (`SWL_UDP_RCVBUF_MIB`, SWIRL-268); `0` leaves the kernel default.
    /// The kernel may grant less (`net.core.rmem_max`); the server logs
    /// both. Default 8 MiB.
    pub udp_rcvbuf_bytes: usize,
    /// Write recordings (`SWL_RECORD`). Default off.
    pub record: bool,
    pub output_dir: PathBuf,
    /// Size cap of one session's recording (`SWL_RECORD_MAX_SESSION_MIB`).
    /// Default 4 GiB.
    pub record_max_session_bytes: u64,
    /// Size cap of `output_dir` (`SWL_RECORD_MAX_TOTAL_MIB`). Default
    /// 20 GiB.
    pub record_max_total_bytes: u64,
    /// Delete the oldest finished recordings at the total cap
    /// (`SWL_RECORD_CLEANUP`). Default off: the recording stops instead.
    pub record_cleanup: bool,
    /// Frames queued per recording writer before they are dropped from the
    /// recording. Default 512 (about 6 s of 30 fps video with AAC, about
    /// 5 MB at 6 Mbit/s).
    pub record_queue: usize,
    /// Tests only: called by recording writers before each frame (block =
    /// slow disk, error = write error). Never read from the environment.
    pub record_write_hook: Option<WriteHook>,
    /// Packet traces per session; `None` turns them off.
    pub trace_dir: Option<PathBuf>,
    /// Bitrate control input recordings per session
    /// (`SWL_BITRATE_TRACE_DIR`, SWIRL-159); `None` turns them off.
    pub bitrate_trace_dir: Option<PathBuf>,
    /// Size limit of one bitrate trace file. Default 256 MiB (about an
    /// hour at 6 Mbit/s).
    pub bitrate_trace_max_bytes: u64,
    /// Events queued per bitrate trace writer before they are dropped.
    /// Default 8192 (about 10 s at 6 Mbit/s).
    pub bitrate_trace_queue: usize,
    /// Reliability tuning of phone sessions. Each session uses its own
    /// latency budget from the session lookup (SWIRL-133, the value the
    /// phone uses too); `latency_us` here (`SWL_LATENCY_MS`) is only the
    /// fallback for a lookup without `latency_ms`.
    pub reliability: ReliabilityConfig,
    /// How often a live session is checked against rest-api again. A 404
    /// ends the session. Default 60 s.
    pub recheck_interval: Duration,
    /// A session without authentic packets for this long ends (unless
    /// held for OBS callers, `idle_hold_max`); its keys are
    /// parked, and it is looked up again and resumes with them when packets
    /// return. Default 60 s: a 30 s total outage resumes without parking (SWIRL-39).
    pub idle_timeout: Duration,
    /// An idle session with at least one OBS SRT caller stays live (the
    /// output's fill keeps the callers fed) up to this long past
    /// `idle_timeout`, so OBS keeps its source (SWIRL-287). Zero: no
    /// hold. Default 10 min (`SWL_IDLE_HOLD_MAX_MS`).
    pub idle_hold_max: Duration,
    /// A link of a session with several links that sent no authentic
    /// packet for this long gets no probes and no `NACK`/`FEEDBACK`
    /// copies until its next one (SWIRL-477 spike: the phone's silent
    /// standby link). Never the reply link. Zero (default): off
    /// (`SWL_IDLE_LINK_QUIET_MS`).
    pub idle_link_quiet: Duration,
    /// How long an unknown, expired or revoked session id is remembered,
    /// so its packets are dropped without another lookup. Default 10 s.
    pub negative_ttl: Duration,
    /// Minimum time between two keyframe requests (`FEEDBACK`) of a
    /// session, and the limit while its regular keyframe interval is not
    /// measured yet; once measured, at most one request per interval
    /// (SWIRL-144, [`keyframe_policy`](crate::keyframe_policy)). Default
    /// 1 s.
    pub keyframe_request_interval: Duration,
    /// Keyframe requests for new SRT callers and plugin subscribers
    /// (joins) per output key of a session in a burst; a join over budget
    /// waits for the next regular keyframe. Loss repair is not limited by
    /// this. 0: joins never ask. Default 3.
    pub keyframe_join_burst: u32,
    /// One more join per output key per this long. Zero: no join limit.
    /// Default 20 s.
    pub keyframe_join_refill: Duration,
    /// Budget for invalid packets per source address.
    pub invalid_limit: RateLimit,
    /// Lookup budget of new session ids (SWIRL-179,
    /// [`lookup_budget`](crate::lookup_budget)): per source (IPv4 address,
    /// IPv6 /48) lookups in flight and misses, per node lookups. Resumes of
    /// parked ids and re-checks are never limited. Default: 4 in flight,
    /// misses burst 10 refilled 1 per 30 s, node burst 32 at 10/s; reasoned,
    /// not measured.
    pub lookup_limits: LookupLimits,
    /// Live sessions at most. Default 256.
    pub max_sessions: usize,
    /// rest-api lookups in flight at most. Default 32.
    pub max_pending_lookups: usize,
    /// Of those, new-id lookups at most, so the rest stay free for resumes
    /// of parked ids (SWIRL-261). The same reserve is kept below
    /// `max_sessions`. Must be below `max_pending_lookups`. Default 24.
    pub max_new_lookups: usize,
    /// Negative cache entries at most. While full, unknown ids get no
    /// lookup. Default 65536.
    pub max_negative_entries: usize,
    /// Source addresses tracked by the rate limiter, and by the lookup
    /// budget. Default 65536.
    pub max_tracked_sources: usize,
    /// Idle sessions whose keys (transmit counter, replay window) are kept
    /// so they can resume (about 1.2 KiB each). When full, the oldest is
    /// dropped and can no longer resume on this node. 0 turns parking off.
    /// Default 1024.
    pub max_parked_sessions: usize,
    /// Session ids whose keys were derived in this process and are still
    /// remembered (live, parked, or spent until they can no longer be
    /// valid, at least 24 h). While full, new ids get no lookup. Default
    /// 65536.
    pub max_known_sessions: usize,
    /// Of `max_known_sessions`: ids one user (the lookup's `user_id`) may
    /// hold in the key ring, in any state. At the cap that user's new ids
    /// get no keys (SWIRL-460). `SWL_MAX_KNOWN_SESSIONS_PER_USER`, at least
    /// 1. Default 512.
    pub max_known_sessions_per_user: usize,
    /// This process's start time (wall clock, UTC). Only sessions created
    /// at or after it get keys; older ones may have been used by an earlier
    /// process (an ingest restart, §4.3). `None` (the default, and always
    /// for `ingest serve`): the time [`Server::bind`](crate::Server::bind)
    /// is called, before the socket exists. Never read from the
    /// environment; tests set an earlier time for a node that has been up
    /// for a while.
    pub process_start: Option<time::OffsetDateTime>,
    /// Datagrams queued per session before the dispatcher drops. Default
    /// 4096.
    pub session_queue: usize,
    /// Size limit of one packet trace file. Default 512 MiB.
    pub max_trace_bytes: u64,
    /// SRT output listener for OBS; `None` turns it off.
    pub srt_output: Option<SocketAddr>,
    /// SRT latency of the output (receiver buffer, both directions).
    pub srt_latency: Duration,
    /// SRT messages (1316 B) queued per OBS caller before they are
    /// dropped. Default 4096, about 4 s at 10 Mbit/s.
    pub srt_queue: usize,
    /// What the SRT output does while video is out and audio goes on
    /// (`SWL_SRT_VIDEO_OUTAGE`, `SWL_SRT_VIDEO_OUTAGE_MS`), for phone
    /// sessions (SWIRL-161) and SRT input sessions (SWIRL-164; the server
    /// copies it into [`SrtInputSettings::video_outage`]). Default `close`,
    /// 1.5 s.
    pub srt_video_outage: VideoOutageConfig,
    /// How long each SRT output caller's first stream is held before it
    /// goes out at once (`SWL_SRT_CALLER_LEAD_MS`, SWIRL-185), so the
    /// caller keeps that lead; zero: none. Default 800 ms, at most 3 s.
    pub srt_caller_lead: Duration,
    /// Live SRT output callers at most per output key and per node
    /// (`SWL_SRT_MAX_CALLERS`, `SWL_SRT_MAX_CALLERS_NODE`, SWIRL-458).
    /// Default 4 and 64.
    pub srt_caller_caps: CallerCaps,
    /// Which clock the SRT output's MPEG-TS of a phone session is stamped
    /// on (`SWL_SRT_TIMESTAMPS`, SWIRL-145). Default `release`.
    pub srt_timestamps: TimestampMode,
    /// What a hand-over of the SRT output to a new source keeps
    /// (`SWL_SRT_HANDOVER_GRID`, SWIRL-185); the server copies it into
    /// [`SrtInputSettings::handover_grid`]. Default `av`.
    pub srt_handover_grid: HandoverGrid,
    /// How far `av` may move a new source earlier
    /// (`SWL_SRT_HANDOVER_EARLY_MS`, 0..=280 ms, at most half the caller
    /// lead); the server copies it into
    /// [`SrtInputSettings::handover_early`]. Default 0: later only.
    pub srt_handover_early: Duration,
    /// Period of the `session stats` log line per live session
    /// (`SWL_STATS_INTERVAL_MS`); zero turns it off. Default 10 s. Also
    /// the period of the `plugin stats` line per plugin connection.
    pub stats_interval: Duration,
    /// UDP socket for OBS plugin connections (`SWL_PLUGIN_LISTEN`); `None`
    /// turns it off.
    pub plugin_listen: Option<SocketAddr>,
    /// Dev plugin sessions file (`SWL_PLUGIN_DEV_SESSIONS`, local only).
    pub plugin_dev_sessions: Option<PathBuf>,
    /// Reliability of plugin connections: the plugin profile, RTT probes
    /// only while media flows. Each connection uses the `latency_ms` of its
    /// credentials (100 ms–2 s); `latency_us` here (default 300 ms,
    /// `SWL_PLUGIN_LATENCY_MS`) is the fallback without one.
    pub plugin_reliability: ReliabilityConfig,
    /// A plugin connection without authentic packets for this long is
    /// forgotten (subscriptions dropped). Default 30 s.
    pub plugin_idle_timeout: Duration,
    /// A dev plugin connection (`SWL_PLUGIN_DEV_SESSIONS`) without
    /// authentic packets for this long ends; its id is spent. Default 1 h
    /// (SWIRL-503).
    pub plugin_dev_idle_end: Duration,
    /// How a phone session's plugin feed stamps its audio
    /// (`SWL_PLUGIN_AUDIO`, SWIRL-183, SWIRL-175): `release` (default,
    /// each frame's release time with holes filled, for the plugin's
    /// resampler), `continuous` (sample-continuous with holes filled) or
    /// `frame` (each frame's release time, nothing filled, the behaviour
    /// before SWIRL-183; for fake phones faster than real time).
    pub plugin_audio: PluginAudioMode,
    /// Frames queued per plugin connection before they are dropped for it.
    /// Default 1024.
    pub plugin_media_queue: usize,
    /// Plugin connections at most (SWIRL-222), dev connections included.
    /// At the cap an unknown plugin session id gets no rest-api lookup (a
    /// dev pick-up is never refused by it). At least 1. Default 1024.
    pub max_plugin_conns: usize,
    /// How often a looked-up plugin connection that is not idle is checked
    /// against rest-api again (SWIRL-222). A 404 ends it. Dev connections
    /// are never re-checked. Default 30 s (stopped within 35 s of a
    /// revocation, plan §6).
    pub plugin_recheck_interval: Duration,
    /// How often an idle looked-up plugin connection (it had authentic
    /// packets, none for `plugin_idle_timeout`) is re-checked; a 404 ends
    /// it (SWIRL-459). Default 300 s (`SWL_PLUGIN_IDLE_RECHECK_MS`).
    pub plugin_idle_recheck_interval: Duration,
    /// Looked-up plugin connections per user at most (SWIRL-459): a found
    /// session of a user at the cap gets none (negative cache). Default 4
    /// (`SWL_PLUGIN_MAX_CONNS_PER_USER`).
    pub max_plugin_conns_per_user: usize,
    /// Spent plugin session ids per user at most (SWIRL-459): a found
    /// session of a user at the cap gets no connection (negative cache),
    /// so one user cannot fill `max_known_sessions`. Default 512
    /// (`SWL_PLUGIN_MAX_SPENT_PER_USER`).
    pub max_spent_per_user: usize,
    /// Server-driven bitrate control (SWIRL-38).
    pub bitrate: BitrateSettings,
    /// Tests only: called by session tasks for every video frame they hand
    /// to the outputs and every video gap. Never read from the environment.
    pub video_hook: Option<VideoHook>,
    /// Tests only: called by session tasks on every outage state change
    /// (SWIRL-40). Never read from the environment.
    pub outage_hook: Option<crate::outage::OutageHook>,
    /// Timing of the session reports to rest-api and ws-server
    /// (SWIRL-139, SWIRL-421). Not read from the environment: the defaults
    /// are the production values.
    pub report: ControlConfig,
    /// SRT input listener for SRT senders (`SWL_SRT_INPUT`, protocol
    /// `srt`, SWIRL-87); `None` (the default) turns it off. Senders are
    /// authorized at rest-api by stream key.
    pub srt_input: Option<SocketAddr>,
    /// SRT listener fed by `srtla_rec` over local UDP (`SWL_SRTLA_INPUT`,
    /// protocol `srtla`); `None` (the default) turns it off.
    pub srtla_input: Option<SocketAddr>,
    /// Public UDP address of the built-in SRTLA front (`SWL_SRTLA_LISTEN`,
    /// SWIRL-469); `None` (the default) turns it off.
    pub srtla_listen: Option<SocketAddr>,
    /// Latency, `SRTO_LOSSMAXTTL`, caps and the keyframe gate of both.
    pub srt_input_settings: SrtInputSettings,
}

impl ServerConfig {
    fn validate_srt_input(&self) -> Result<(), ConfigError> {
        let s = &self.srt_input_settings;
        let invalid = |var, reason| Err(ConfigError::Invalid { var, reason });
        if !(Duration::from_millis(20)..=Duration::from_secs(20)).contains(&s.latency) {
            return invalid(
                ENV_SRT_INGRESS_LATENCY_MS,
                "SRT ingress latency must be 20..=20000 ms",
            );
        }
        for (var, v) in [
            (ENV_SRT_LOSSMAXTTL, s.srt_loss_max_ttl),
            (ENV_SRTLA_LOSSMAXTTL, s.srtla_loss_max_ttl),
        ] {
            if v > 1000 {
                return invalid(var, "must be 0..=1000 packets");
            }
        }
        if s.max_sessions == 0 {
            return invalid(ENV_SRT_INPUT_MAX_SESSIONS, "must be at least 1");
        }
        if s.plugin_hold > Duration::from_secs(2) {
            return invalid(ENV_SRT_PLUGIN_HOLD_MS, "must be 0..=2000 ms");
        }
        if s.max_pending == 0 {
            return invalid(ENV_SRT_INPUT_MAX_PENDING, "must be at least 1");
        }
        if s.max_pending_per_source == 0 {
            return invalid(ENV_SRT_INPUT_MAX_PENDING_PER_SOURCE, "must be at least 1");
        }
        if s.max_sessions_per_account == 0 {
            return invalid(ENV_SRT_INPUT_MAX_PER_ACCOUNT, "must be at least 1");
        }
        if s.gate.timeout.is_zero()
            || s.peer_idle_timeout.is_zero()
            || s.refused_limit.burst == 0
            || !(s.refused_limit.per_second.is_finite() && s.refused_limit.per_second > 0.0)
        {
            return invalid("SRT input config", "timeouts and limits must be positive");
        }
        // Port 0 (an ephemeral port each) never clashes.
        if self.srt_input.is_some_and(|a| a.port() != 0) && self.srt_input == self.srtla_input {
            return invalid(ENV_SRTLA_INPUT, "must differ from SWL_SRT_INPUT");
        }
        Ok(())
    }
}

/// An address that may be reachable from the internet: anything but
/// loopback and private ranges (RFC 1918, IPv4 and IPv6 link-local, IPv6
/// ULA, and CGNAT `100.64.0.0/10`, where tailnets live). Every interface
/// (`0.0.0.0`, `::`) counts as exposed (SWIRL-503).
pub fn is_exposed(addr: SocketAddr) -> bool {
    match addr.ip().to_canonical() {
        IpAddr::V4(ip) => {
            let cgnat = ip.octets()[0] == 100 && ip.octets()[1] & 0xc0 == 64;
            !(ip.is_loopback() || ip.is_private() || ip.is_link_local() || cgnat)
        }
        IpAddr::V6(ip) => !(ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local()),
    }
}

#[cfg(test)]
mod tests;
