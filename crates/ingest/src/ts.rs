//! MPEG-TS muxer for one feed (architecture §5.3), and a small demuxer for
//! tests and diagnostics ([`demux`]).
//!
//! Input: the released frames of a session, as the payload rules of §4.4
//! define them. Output: 188-byte TS packets, one program:
//!
//! | PID | |
//! |---|---|
//! | `0x0000` | PAT |
//! | `0x1000` | PMT, program 1, PCR on the video PID |
//! | `0x0100` | video, stream type `0x1B` (H.264) or `0x24` (HEVC), stream id `0xE0` |
//! | `0x0101` | audio, stream type `0x0F` (AAC ADTS), stream id `0xC0` |
//!
//! - **Start.** Nothing is written before the first video keyframe of the
//!   feed (with known parameter sets); audio before it is skipped. An
//!   audio-only feed produces no output (the phone always sends video).
//! - **Timestamps** ([`TimestampMode`], `SWL_SRT_TIMESTAMPS`). No
//!   B-frames (§4.4), so DTS = PTS and, as ISO 13818-1 recommends, only the
//!   PTS is written; PCR = DTS - 0.7 s (ffmpeg's mpegts defaults), never
//!   decreasing. The 33-bit PTS and PCR wrap about 26.5 h after the first
//!   keyframe ((2^33 - 1.4 s) / 90 kHz), and a session can run longer than
//!   that (renewal, SWIRL-140), so the muxer keeps every timestamp as
//!   unwrapped 64-bit ticks (all comparisons, the never-decreasing rules,
//!   the PSI and PCR intervals, the audio timeline) and takes it modulo
//!   2^33 only where it is written into a packet (SWIRL-187). Across the
//!   wrap the stream runs on as before it: a demuxer that unwraps (ffmpeg,
//!   OBS) sees no jump.
//!   - `release` (default, SWIRL-145): the ingest's **release clock**, as
//!     the plugin path presents frames. A player plays PTS at its own clock
//!     rate, so PTS on the phone's clock (100 ppm fast, say) make OBS's
//!     Media Source fall behind (or run dry) for good. The muxer keeps a
//!     correction `corr` ≈ `release_us - capture_ts` from the scheduled
//!     release time [`TsMuxer::push_at`] gets with each frame (the playout
//!     clock's `release_at`; phone and session epochs are unrelated, so the
//!     difference is taken wrapping). The first value is taken as it is;
//!     after that `corr` moves toward each new value by at most 1000 ppm of
//!     the capture time since its last step ([`CORR_MAX_SLEW_PPM`]), so the
//!     playout clock's warm-up steps and latency changes are absorbed, never
//!     a jump. While it slews down, video frames are up to 0.1 % closer
//!     than the sender's: a tool that re-stamps them in a 1/fps time base
//!     (`ffmpeg -f null` without `-enc_time_base -1`) puts two in one slot
//!     once per frame interval of slew and reports "non monotonically
//!     increasing dts"; the DTS in the TS increase strictly (SWIRL-331).
//!     The release-clock time of a frame is `capture_ts + corr`.
//!     Video PTS = that, in 90 kHz relative to the first keyframe's, plus
//!     1.4 s, and never decreasing. Frames released together get the same
//!     `corr`, so co-captured audio and video keep their offset exactly.
//!     Audio PTS are **sample-continuous** ([`silence::AudioTimeline`],
//!     shared with the SRT plugin feed's audio stamps): an anchor (the
//!     release-clock time of the first audio frame, or of a resync) plus
//!     the samples muxed since, from the cumulative count. Each real audio frame is held
//!     to its release-clock time T with whole AAC frames: counter ahead of T
//!     by more than 0.75 frame (the phone's audio clock runs fast against
//!     the ingest's) drops the frame (`audio_drift_dropped`), behind by
//!     more than 0.75 frame inserts silent frames before it
//!     (`audio_drift_inserted`). So audio stays within ±0.75 frame (16 ms
//!     at 48 kHz) of the video timeline at any clock drift, at one skipped
//!     or inserted frame per frame duration of drift (every ~213 s at
//!     100 ppm). More than 2 s off, or after an unfilled hole, the counter
//!     is re-anchored to T (`audio_resyncs`). OBS keeps a sample-continuous
//!     audio timeline anyway (it replaces timestamps within 70 ms of the
//!     expected one), which is why audio is corrected in whole frames.
//!     Configs without a silent frame (not AAC-LC with 1–2 channels) get
//!     audio PTS = T per frame instead (logged once).
//!   - `capture` (the behaviour before SWIRL-145): PTS = `capture_ts` in
//!     90 kHz relative to the capture time of that first keyframe, plus
//!     1.4 s; the phone's clock rate goes to the player.
//! - **Video PES**: one access unit, `PES_packet_length` 0. An access unit
//!   delimiter is added unless the access unit starts with one (required
//!   for H.264/HEVC in TS). Before every keyframe: the latest
//!   `VIDEO_CONFIG` parameter sets, unless the keyframe carries them
//!   in-band, so any keyframe is a clean entry point. The first packet of
//!   each video PES carries the PCR; keyframes set
//!   `random_access_indicator`.
//! - **Audio PES**: one ADTS frame (header from the AudioSpecificConfig).
//!   A PCR-only packet on the video PID goes before an audio PES when the
//!   next PCR could otherwise come more than 40 ms after the last one (it
//!   comes with the next video or audio frame at the latest), so the PCR
//!   interval stays at most 40 ms at any video frame rate, and while
//!   video stalls.
//! - **PSI**: PAT and PMT before every keyframe and at least every 100 ms
//!   of media time, and right away when the PMT changes (version bumped,
//!   e.g. audio config after the first keyframe).
//! - **Gaps**: after a lost or late video frame, delta frames are skipped
//!   until the next keyframe ([`TsMuxer::video_gap`]), like the recording.
//!   Missing audio frames (a capture-time hole of at least half a frame,
//!   up to 2 s) are replaced by silent AAC frames with continuous PTS, put
//!   out with the next real audio frame ([`crate::silence`]), so players
//!   don't pull audio forward over the hole. In `release` mode the silent
//!   frames advance the sample counter, and the drift correction above
//!   only acts on what is left after the hole is filled (a hole is never
//!   filled twice; when the fill alone would put the counter too far ahead,
//!   one silent frame fewer goes in instead of dropping the real frame).
//!
//! - **Video outage filler** (SWIRL-185, [`TsMuxer::set_fill`], the SRT
//!   output's `fill` mode). OBS's Media Source holds its audio back while
//!   a video frame is missing and breaks for good after a video hole of
//!   about 2 s, so with the filler on the video stream never has a hole:
//!   when the time of an audio frame (or of a delta frame skipped while
//!   waiting for a keyframe) is more than [`FILL_VIDEO_AFTER`] past the
//!   last video PTS, skip frames ([`crate::skip_frame`]: the last picture
//!   again, a few dozen bytes) go out at the stream's frame interval up to
//!   that time, PAT/PMT and PCR as for real frames. Real video comes back
//!   only at a keyframe (deltas after skip frames would reference the
//!   wrong pictures; the SRT output asks the phone for one), with an
//!   end-of-sequence NAL unit in front. [`TsMuxer::tick`] (release clock
//!   only) does the same from a timer when nothing comes at all: after
//!   [`FILL_IDLE_AFTER`] without audio, silent AAC frames continue the audio
//!   timeline up to now, and the next real audio frame joins it without a
//!   resync. Within one source both grids keep their phase (skip frames
//!   continue the last real frame's grid, real frames keep their own
//!   release-clock PTS), so the A/V relation is the same after a gap.
//!   Counted as `video_fill_frames`, `video_fills` (holes bridged) and
//!   `audio_fill_frames`; [`TsMuxer::take_fill_notes`] tells the caller
//!   when a fill starts and ends.
//! - **A new source** ([`TsMuxer::continue_with_new_source`]: a hand-over
//!   of the SRT output to the phone's next session, a remuxed SRT input's
//!   new timeline) has its own audio cadence and its own video frame phase.
//!   The whole source, audio and video alike (so its own A/V relation stays
//!   exact), is shifted by `s` ([`HandoverConfig`], `SWL_SRT_HANDOVER_GRID`,
//!   [`crate::frame_grid`]):
//!   - `audio`: at its first audio frame, the remainder to the timeline's
//!     nearest frame boundary (at most half an AAC frame either way), so
//!     its audio continues the timeline.
//!   - `av` (default): of the shifts that do that (one AAC frame apart),
//!     the smallest one that puts its first video frame within 1 ms of the
//!     old source's video frame grid (or the closest, if none is), at
//!     most `max_late` (280 ms) later and, by default, never earlier
//!     (`max_early`, `SWL_SRT_HANDOVER_EARLY_MS`, 0; at most 280 ms and
//!     half the caller lead). Later only, 13 candidates fit: at 30 fps and
//!     48 kHz they reach 13 of the 25 grid residues, up to 2 ms of error;
//!     with 280 ms earlier too, all of them (1 ms). The grid is a fit to
//!     the old source's last 64 real video PTS (index gaps for dropped
//!     frames); with more than a quarter frame of spread there is none and
//!     `audio` applies. The shift never reaches into what was already
//!     sent: its first video frame half a frame after the last video frame
//!     out, its first audio frame at or after the timeline's next frame
//!     (no real audio dropped; silent frames fill up to it). With
//!     `max_early` above 0 the timer fills only up to that far behind real
//!     time while the new source is awaited, so a shift earlier finds the
//!     gap free; with 0 it fills as with `audio`. Its frames are held back
//!     until one audio and one video frame of it came (at most
//!     [`HANDOVER_WAIT`]), then aligned and muxed together: skip frames up
//!     to half a frame before its first keyframe, the keyframe (its PAT
//!     starts at [`Muxed::entry`]). Skip frames sit on the grid too, and
//!     after the shift the timer fills up to the source's shifted time. The
//!     new source's phase comes from its first video frame only, so that
//!     frame's jitter adds to the error. A shift later costs that much SRT
//!     output latency for good (up to 280 ms after a reconnect); a shift
//!     earlier would cost the caller that much of its lead margin instead.
//!
//! Each [`TsMuxer::push_at`] (or [`TsMuxer::push`], without a release time)
//! returns the packets of one frame. A keyframe's output starts with PAT and
//! PMT ([`Muxed::random_access`]), so a new consumer can start there.

use std::collections::VecDeque;

use protocol::{Frame, FrameType};
use tracing::{debug, info, warn};

use crate::frame_grid::{
    self, GRID_FRAMES, GridIssue, HandoverConfig, HandoverGrid, VideoGrid, audio_only_shift,
};
use crate::media::{self, AudioSpecificConfig, VideoCodec};
use crate::silence::{self, AudioTimeline, GapFiller, Hold, Outcome};
use crate::skip_frame::SkipFrames;

mod mux_align;
mod mux_audio;
mod mux_fill;
mod mux_packets;
mod mux_setup;
mod types;

pub use types::{AlignKind, Alignment, FillConfig, FillNote, MuxStats, Muxed, TimestampMode};
use types::{AudioMux, Batch, FillRun, HandoverWait, Pid};

pub const TS_PACKET_LEN: usize = 188;
pub const PID_PAT: u16 = 0x0000;
pub const PID_PMT: u16 = 0x1000;
pub const PID_VIDEO: u16 = 0x0100;
pub const PID_AUDIO: u16 = 0x0101;
pub const PROGRAM_NUMBER: u16 = 1;
pub const STREAM_TYPE_H264: u8 = 0x1b;
pub const STREAM_TYPE_HEVC: u8 = 0x24;
pub const STREAM_TYPE_AAC_ADTS: u8 = 0x0f;
pub const STREAM_ID_VIDEO: u8 = 0xe0;
pub const STREAM_ID_AUDIO: u8 = 0xc0;

/// 90 kHz ticks.
pub const CLOCK_HZ: u64 = 90_000;
/// First PTS: 1.4 s, as ffmpeg's mpegts muxer starts.
pub const PTS_OFFSET: u64 = 126_000;
/// PCR runs this far behind the DTS (ffmpeg's default `max_delay`).
pub const PCR_DELAY: u64 = 63_000;
const PSI_INTERVAL: u64 = 9_000; // 100 ms
/// Largest PCR interval (DVB's 40 ms; ISO 13818-1 allows 100 ms).
pub const PCR_MAX_INTERVAL: u64 = 3_600;
/// PTS and PCR base are 33 bits on the wire. Applied only when a timestamp
/// is written ([`timestamp_bytes`], [`pcr_bytes`]); everything before that
/// works on unwrapped ticks (see the module docs).
const TIMESTAMP_MASK: u64 = (1 << 33) - 1;
/// How fast the release-clock correction follows a new value: µs per
/// second of capture time (see the module docs).
pub const CORR_MAX_SLEW_PPM: u64 = 1000;

/// Video missing this long (or 3 frame intervals, if longer) while the
/// time moves on (an audio frame, a skipped delta): the filler starts
/// (SWIRL-185). 3 frames at 30 fps; a lost frame already forces a wait for
/// the next keyframe.
pub const FILL_VIDEO_AFTER: std::time::Duration = std::time::Duration::from_millis(100);
/// [`TsMuxer::tick`]: nothing for this long, the timer fills (both
/// streams). Longer than [`FILL_VIDEO_AFTER`], so a late session task does
/// not fill what is about to be released.
pub const FILL_IDLE_AFTER: std::time::Duration = std::time::Duration::from_millis(250);
/// Frame interval of the filler before two real frames gave one: 30 fps.
const DEFAULT_VIDEO_INTERVAL: u64 = 3_000;
/// At most this many skip frames per call (10 s at 30 fps); a longer jump
/// (the session task stood still) leaves a hole instead.
const MAX_FILL_FRAMES: u64 = 300;
/// `av` hand-over alignment: a new source's frames are held back until one
/// audio and one video frame of it came, at most this long (capture time)
/// or this many frames; then it is aligned with what came.
pub const HANDOVER_WAIT: std::time::Duration = std::time::Duration::from_millis(150);
const HANDOVER_WAIT_FRAMES: usize = 64;

const H264_AUD: &[u8] = &[0, 0, 0, 1, 0x09, 0xf0];
const HEVC_AUD: &[u8] = &[0, 0, 0, 1, 0x46, 0x01, 0x50];

/// Microseconds to 90 kHz ticks, rounded.
pub fn us_to_90k(us: u64) -> u64 {
    (u128::from(us) * 9 / 100 + u128::from(u128::from(us) * 9 % 100 >= 50)) as u64
}

/// CRC-32/MPEG-2 of PSI sections.
pub fn crc32_mpeg2(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in data {
        crc ^= u32::from(b) << 24;
        for _ in 0..8 {
            crc = if crc & 0x8000_0000 != 0 {
                (crc << 1) ^ 0x04c1_1db7
            } else {
                crc << 1
            };
        }
    }
    crc
}

/// The muxer of one feed. See the module docs.
#[derive(Debug)]
pub struct TsMuxer {
    feed_id: u8,
    codec: Option<VideoCodec>,
    params: Option<Vec<u8>>,
    audio: Option<AudioSpecificConfig>,
    /// Holes in the muxed audio.
    audio_gaps: GapFiller,
    mode: TimestampMode,
    /// `release` mode: release time minus capture time in use, µs (see the
    /// module docs); `None` until the first release time.
    corr: Option<i64>,
    /// Capture time up to which `corr` has used its slew allowance.
    corr_at: u64,
    /// `release` mode: the last video PTS (unwrapped), so it never
    /// decreases.
    last_video_pts: Option<u64>,
    /// `release` mode: the audio timeline and the last audio PTS.
    audio_clock: Option<AudioTimeline>,
    last_audio_pts: Option<u64>,
    /// `release` mode: logged that this audio config gets no drift
    /// correction.
    no_drift_logged: bool,
    /// Clock time (capture time, or release-clock time in `release` mode)
    /// of the first muxed keyframe.
    base_us: Option<u64>,
    need_keyframe: bool,
    cc: [u8; 4],
    pmt_version: u8,
    /// Streams of the last PMT written: (video stream type, has audio).
    pmt_streams: Option<(u8, bool)>,
    /// PTS of the last PSI and the last PCR base, unwrapped like every
    /// timestamp here (see [`Self::pts`]).
    last_psi: Option<u64>,
    last_pcr: Option<u64>,
    out: Vec<u8>,
    pes: Vec<u8>,
    warned: bool,
    stats: MuxStats,
    /// The video outage filler (SWIRL-185); off unless set.
    fill: Option<FillConfig>,
    skip: Option<SkipFrames>,
    /// Frame interval of the filler (90 kHz), from the last two real
    /// frames.
    video_interval: u64,
    /// PTS of the last real video frame, and of the last video PES of any
    /// kind (unwrapped).
    last_real_video: Option<u64>,
    last_video_out: Option<u64>,
    filling: Option<FillRun>,
    fill_unsupported: bool,
    /// The next real keyframe gets an end-of-sequence NAL unit in front.
    eos_pending: bool,
    /// Silent frames the timer put on the audio timeline since the last
    /// real audio frame (`Some` while it fills).
    audio_filling: Option<u64>,
    /// `release` mode, after [`Self::continue_with_new_source`]: the new
    /// source's frames are shifted by this many 90 kHz ticks, so its first
    /// real audio frame lands exactly on the running audio timeline (and,
    /// `av`, its video on the old frame grid: within the hand-over bounds;
    /// `audio`: at most half an audio frame either way); `None` until it is
    /// set (see the module docs).
    source_shift: Option<i64>,
    /// The shift is still to be taken (a new source, no audio yet).
    shift_pending: bool,
    /// How a new source is aligned (`SWL_SRT_HANDOVER_GRID`).
    handover: HandoverConfig,
    /// PTS of the current source's last real video frames (at most
    /// [`GRID_FRAMES`]).
    video_hist: VecDeque<u64>,
    /// `av`: the stream's video frame grid, estimated at a fill start and
    /// at a hand-over from `video_hist` (the old source's; kept while the
    /// new source, aligned to it, has too few frames of its own). Skip
    /// frames sit on it.
    grid: Option<VideoGrid>,
    /// `av`: a new source is held back until it can be aligned.
    wait: Option<HandoverWait>,
    /// `av`: the new source's first keyframe is still to come; the filler
    /// fills up to it (it may sit later than where the timer stopped).
    handover_key: bool,
    alignment: Option<Alignment>,
    batch: Batch,
    notes: Vec<FillNote>,
}

/// PES header with a PTS only. `len` is the payload length for a bounded
/// PES (audio); `None` writes `PES_packet_length` 0 (video).
fn pes_header(out: &mut Vec<u8>, stream_id: u8, pts: u64, len: Option<usize>) {
    let packet_len = len.map_or(0, |l| (l + 8).min(0xffff) as u16);
    out.extend_from_slice(&[0, 0, 1, stream_id]);
    out.extend_from_slice(&packet_len.to_be_bytes());
    out.extend_from_slice(&[0x84, 0x80, 5]); // data_alignment, PTS only
    out.extend_from_slice(&timestamp_bytes(0x2, pts));
}

fn timestamp_bytes(prefix: u8, ts: u64) -> [u8; 5] {
    let ts = ts & TIMESTAMP_MASK;
    [
        (prefix << 4) | (((ts >> 30) as u8 & 0x07) << 1) | 1,
        (ts >> 22) as u8,
        (((ts >> 15) as u8 & 0x7f) << 1) | 1,
        (ts >> 7) as u8,
        (((ts & 0x7f) as u8) << 1) | 1,
    ]
}

fn pcr_bytes(base: u64) -> [u8; 6] {
    let b = base & TIMESTAMP_MASK;
    [
        (b >> 25) as u8,
        (b >> 17) as u8,
        (b >> 9) as u8,
        (b >> 1) as u8,
        (((b & 1) as u8) << 7) | 0x7e,
        0x00,
    ]
}

/// A small MPEG-TS demuxer for tests and diagnostics: checks sync bytes,
/// continuity counters and PSI CRCs, and returns the program and every
/// PES with its timestamps.
pub mod demux;

#[cfg(test)]
pub(crate) mod tests;
