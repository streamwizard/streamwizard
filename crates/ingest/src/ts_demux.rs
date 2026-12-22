//! Streaming MPEG-TS demuxer for the SRT input's plugin feed (SWIRL-165,
//! architecture §4.4, §5.3): a sender's TS becomes the protocol [`Frame`]s
//! the plugin path takes from phone sessions.
//!
//! [`TsDemuxer::push`] takes whole SRT messages (7 × 188-byte packets; any
//! run of whole packets works) and appends [`DemuxEvent`]s. It never
//! blocks, keeps memory bounded and never panics on malformed input.
//!
//! - **Program.** The first program of the PAT; in its PMT the first H.264
//!   (`0x1B`) or HEVC (`0x24`) stream is the video, the first AAC ADTS
//!   (`0x0F`) stream the audio. Other audio types (MPEG audio, LATM `0x11`,
//!   AC-3, Opus, ...) give no audio frames; [`ProgramInfo`] names them so
//!   the caller can log once. PMT version changes are applied; a new video
//!   PID or codec waits for the next keyframe again.
//! - **Video.** One PES is one access unit (as ffmpeg, OBS and every SRT
//!   sender we know mux it). A PES with `PES_packet_length` 0 is complete
//!   at the next `payload_unit_start_indicator` on the PID, one with a
//!   length as soon as it is in; the caller may complete an open one
//!   earlier when the video PID has gone quiet ([`TsDemuxer::flush_video`]). Each becomes one Annex B access unit in
//!   decode order (§4.4), bytes before the first start code dropped. A
//!   keyframe is an access unit with an H.264 IDR (NAL type 5) or HEVC IRAP
//!   (16–23) slice, from the NAL types (not `random_access_indicator`).
//!   Before every keyframe go `VIDEO_CONFIG` with the parameter sets
//!   (H.264 SPS + PPS, HEVC VPS + SPS + PPS: the ones in-band in that
//!   access unit, or the last ones seen for the types it does not carry)
//!   and `AUDIO_CONFIG` if the audio config is known, with the keyframe's
//!   `capture_ts`. Nothing is emitted before the first keyframe with
//!   parameter sets.
//! - **Loss.** A continuity-counter gap or `transport_error_indicator` on
//!   the video PID, a video PES that is not whole (cut by the next start,
//!   over [`MAX_VIDEO_PES`], no PTS, no start code) and
//!   [`TsDemuxer::input_lost`] (SRT messages that never came) emit one
//!   [`DemuxEvent::VideoGap`]; then delta frames are dropped until the next
//!   keyframe. A duplicate packet (same counter, once) is dropped; the
//!   `discontinuity_indicator` allows a counter jump.
//! - **Audio.** ADTS headers (with or without CRC) are stripped: one
//!   `Audio` frame per raw AAC access unit. Several ADTS frames in one PES
//!   get PTS + k·1024/rate; a frame split across PES packets is joined.
//!   `AUDIO_CONFIG` (the AudioSpecificConfig built from the ADTS header)
//!   goes before the first audio frame, whenever it changes and with every
//!   `VIDEO_CONFIG`. **Audio before the first video keyframe is skipped**,
//!   as [`TsMuxer`](crate::ts::TsMuxer) does: the plugin's start gate drops
//!   it anyway (it opens at a keyframe), and so the first frame, where the
//!   caller anchors its timing, is the keyframe. "Before" is by PTS: audio
//!   that arrives while the keyframe's PES is still open (it ends with the
//!   next video PES) is held (at most 64 frames) and goes out right after
//!   the keyframe if its PTS is not earlier. Loss on the audio PID drops
//!   the broken PES only.
//! - **Timestamps.** `capture_ts` is the DTS in µs (the PTS for audio and
//!   for video without a DTS), unwrapped from 33 bits to 64, plus an
//!   arbitrary constant: only differences mean anything.
//!   All PIDs share one reference (the program clock), so a video hole
//!   while audio goes on is no jump. A jump of more than
//!   [`DISCONTINUITY_JUMP`] (90 kHz ticks, 5 s) from the last DTS/PTS of any
//!   PID, or a `discontinuity_indicator` on the PCR PID (for the PES
//!   packets that start after it), emits [`DemuxEvent::Discontinuity`]
//!   before the next frame: the caller re-anchors. The unwrapped time goes
//!   on from where it was.
//! - **B-frames** (SWIRL-174). A video PES whose DTS differs from its PTS:
//!   frames stay in decode order (as they arrive), `capture_ts` is the DTS
//!   (rising in decode order) and `pts_offset` the PTS − DTS, so the PTS is
//!   `capture_ts + pts_offset`; configs get the keyframe's DTS and offset
//!   0. [`DemuxStats::reordered_frames`] counts them and
//!   [`DemuxEvent::BFrames`] comes once. A PTS before its DTS or more than
//!   [`MAX_PTS_OFFSET_US`] after it, or a reordered access unit over
//!   [`MAX_REORDERED_AU`] (it would not fit a plugin connection's
//!   fragments with the offset), is a broken access unit: a gap, counted in
//!   [`DemuxStats::reorder_dropped`]. Audio "before the first keyframe"
//!   compares with the keyframe's PTS.
//!
//! `frame_seq` counts every emitted frame (configs included), `feed_id` is
//! 0, `priority` as the phone sets it ([`sender::uplink::priority`]).

use std::collections::VecDeque;

use protocol::{
    Frame, FrameType, MAX_FRAG_COUNT, MAX_FRAGMENT_PAYLOAD, MAX_PTS_OFFSET_US, PTS_OFFSET_LEN,
};

use crate::media::{self, AudioSpecificConfig, VideoCodec};
use crate::ts::{TS_PACKET_LEN, crc32_mpeg2};

mod frames;
mod packets;

/// Largest video PES (header included) kept; a larger one is dropped as a
/// gap. 4 MiB holds a 4K keyframe at any bitrate a sender uses.
pub const MAX_VIDEO_PES: usize = 4 << 20;
/// Largest access unit with a `pts_offset` (SWIRL-174): what
/// `MAX_FRAG_COUNT` fragments carry next to the offset (4 179 612 B).
pub const MAX_REORDERED_AU: usize =
    MAX_FRAG_COUNT as usize * (MAX_FRAGMENT_PAYLOAD - PTS_OFFSET_LEN);
/// Most parameter-set units, and their bytes, kept from one access unit
/// and in total (SWIRL-205). 256 units: H.264 allows 32 SPS and 256 PPS
/// ids, so a legal stream keeps all its PPS; the byte cap bounds the rest.
const MAX_PARAM_UNITS: usize = 256;
const MAX_PARAM_BYTES: usize = 64 << 10;
/// Largest audio PES kept (an ADTS frame is at most 8 KiB).
pub const MAX_AUDIO_PES: usize = 64 << 10;
/// A timestamp this far (90 kHz ticks, 5 s) from the program clock's last
/// one is a discontinuity. Muxers interleave audio and video within about
/// a second.
pub const DISCONTINUITY_JUMP: u64 = 5 * 90_000;
/// SRT messages lost in a row from which a loss on the video PID can no
/// longer be ruled out by its continuity counter (4 bits: 16 or more lost
/// video packets may wrap it to the expected value; a message holds at
/// most 7 packets).
const LOST_MESSAGES_CC_BLIND: u64 = 3;
/// Unwrapped timestamps start here (ticks), so steps back never go below 0.
const UNWRAP_BASE: u64 = 1 << 40;
const TIMESTAMP_MODULO: u64 = 1 << 33;
const MAX_SECTION: usize = 4096;
const MAX_ADTS_BUFFER: usize = 16 << 10;
/// Audio frames kept while the first keyframe is not complete (about 1.4 s
/// at 48 kHz; the keyframe's PES ends with the next video PES).
const MAX_EARLY_AUDIO: usize = 64;

const NULL_PID: u16 = 0x1fff;
const STREAM_TYPE_H264: u8 = 0x1b;
const STREAM_TYPE_HEVC: u8 = 0x24;
const STREAM_TYPE_AAC_ADTS: u8 = 0x0f;
/// Audio stream types we do not decode: MPEG-1/2 audio, AAC LATM, AC-3,
/// E-AC-3, DTS (and private data with an audio descriptor, below).
const OTHER_AUDIO_TYPES: &[u8] = &[0x03, 0x04, 0x11, 0x81, 0x82, 0x87];
/// Video stream types we do not decode (for the log): MPEG-1/2 video,
/// MPEG-4 part 2, VVC, AVS2, VC-1, Dirac.
const OTHER_VIDEO_TYPES: &[u8] = &[0x01, 0x02, 0x10, 0x33, 0xd2, 0xea, 0xd1];

/// What the PMT offers, sent as [`DemuxEvent::Program`] whenever it
/// changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProgramInfo {
    /// The video stream's codec, if the PMT has H.264 or HEVC.
    pub video: Option<VideoCodec>,
    /// Without supported video: the first other video stream type.
    pub unsupported_video: Option<u8>,
    /// The PMT has an AAC ADTS stream.
    pub audio: bool,
    /// Without AAC ADTS: the first other audio stream type (`0x06` for
    /// private data with an AC-3, E-AC-3, DTS or Opus descriptor).
    pub unsupported_audio: Option<u8>,
    /// The first elementary stream of the PMT besides the video and audio
    /// used here: a second video or audio stream, or data (SCTE-35,
    /// timed metadata, subtitles). Its stream type. The remuxed SRT output
    /// cannot carry it (SWIRL-186).
    pub other_stream: Option<u8>,
    /// Programs in the PAT (only the first one is used).
    pub programs: u8,
}

/// One result of [`TsDemuxer::push`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DemuxEvent {
    /// A frame, with the `tag` of the message that carried the start of
    /// its PES.
    Frame { frame: Frame, tag: i64 },
    /// Video was lost: wait for the next keyframe (deltas until then are
    /// already dropped here).
    VideoGap,
    /// The timeline jumped: the next frame's `capture_ts` does not follow
    /// the previous ones (re-anchor).
    Discontinuity,
    /// A new PMT (first, or another version that changed what it offers).
    Program(ProgramInfo),
    /// The first video frame with a DTS other than its PTS.
    BFrames,
}

/// Counters of one demuxer.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DemuxStats {
    pub packets: u64,
    /// Packets with payload on the video PID.
    pub video_packets: u64,
    /// Video PES packets completed by [`TsDemuxer::flush_video`] that turned
    /// out to go on (a gap).
    pub video_cut: u64,
    /// Not a TS packet (no sync byte, bad adaptation field, trailing bytes).
    pub bad_packets: u64,
    /// Continuity-counter gaps on the video and audio PIDs.
    pub cc_errors: u64,
    /// Packets with `transport_error_indicator` (dropped).
    pub transport_errors: u64,
    /// Duplicate packets (dropped).
    pub duplicates: u64,
    pub video_frames: u64,
    pub keyframes: u64,
    pub audio_frames: u64,
    pub video_configs: u64,
    pub audio_configs: u64,
    /// [`DemuxEvent::VideoGap`]s emitted.
    pub video_gaps: u64,
    /// Video access units not emitted: before the first keyframe, after a
    /// gap until the next keyframe, broken or without parameter sets.
    pub video_dropped: u64,
    /// Audio frames not emitted (before the first keyframe) or bytes that
    /// were no ADTS frame (counted per resync).
    pub audio_dropped: u64,
    /// PES packets over their cap.
    pub pes_overflows: u64,
    pub discontinuities: u64,
    /// Video frames with DTS ≠ PTS.
    pub reordered_frames: u64,
    /// Video access units dropped (as a gap) for their reordering: PTS
    /// before DTS, more than [`MAX_PTS_OFFSET_US`] after it, or over
    /// [`MAX_REORDERED_AU`] with an offset (SWIRL-174).
    pub reorder_dropped: u64,
}

/// An audio frame waiting for the first keyframe.
#[derive(Debug)]
struct EarlyAudio {
    at: u64,
    asc: AudioSpecificConfig,
    data: Vec<u8>,
    tag: i64,
}

/// A PES being collected.
#[derive(Debug, Default)]
struct Pes {
    data: Vec<u8>,
    tag: i64,
    /// [`TsDemuxer::epoch`] when it started.
    epoch: u32,
    active: bool,
    broken: bool,
    /// Whole size (header included) when `PES_packet_length` is not 0.
    expected: Option<usize>,
}

impl Pes {
    fn reset(&mut self) {
        self.data.clear();
        self.active = false;
        self.broken = false;
        self.expected = None;
    }
}

#[derive(Debug, Default)]
struct Es {
    pid: Option<u16>,
    cc: Option<u8>,
    pes: Pes,
}

impl Es {
    fn reset(&mut self, pid: Option<u16>) {
        self.pid = pid;
        self.cc = None;
        self.pes.reset();
    }
}

/// A PSI section being assembled.
#[derive(Debug, Default)]
struct Section {
    buf: Vec<u8>,
    active: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Video,
    Audio,
}

/// Reference of the timestamp unwrap: a 33-bit value and its unwrapped
/// position.
#[derive(Debug, Clone, Copy)]
struct Clock {
    raw: u64,
    unwrapped: u64,
    /// The time base it is on ([`TsDemuxer::epoch`]).
    epoch: u32,
}

/// See the module docs.
#[derive(Debug)]
pub struct TsDemuxer {
    pat: Section,
    pmt: Section,
    pmt_pid: Option<u16>,
    pmt_version: Option<u8>,
    pcr_pid: Option<u16>,
    program: Option<ProgramInfo>,
    video: Es,
    audio: Es,
    codec: Option<VideoCodec>,
    /// Latest parameter set NAL units (span with start code) per NAL type.
    params: Vec<(u8, Vec<u8>)>,
    /// Waiting for a keyframe (stream start, after a gap).
    need_keyframe: bool,
    /// The first keyframe went out.
    started: bool,
    asc: Option<AudioSpecificConfig>,
    /// The config of the last `AUDIO_CONFIG` that went out.
    asc_sent: Option<AudioSpecificConfig>,
    /// Audio frames that came before the first keyframe was complete (its
    /// PES ends only with the next one), kept until the keyframe is out:
    /// those at or after its PTS go out right after it.
    early_audio: VecDeque<EarlyAudio>,
    /// ADTS bytes not yet a whole frame, and the time of the first one.
    adts: Vec<u8>,
    adts_pts_us: Option<u64>,
    adts_tag: i64,
    clock: Option<Clock>,
    /// Time bases signalled so far (`discontinuity_indicator` on the PCR
    /// PID): PES packets that start after one are on the new time base.
    epoch: u32,
    b_frames: bool,
    /// Programs in the last PAT.
    programs: u8,
    /// The last video PES was completed by [`Self::flush_video`]; a packet
    /// that continues it means it was cut.
    video_flushed: bool,
    /// A payload packet on a PID other than video and null came after the
    /// last video packet: the sender went on after that PES (SWIRL-335).
    video_followed: bool,
    /// SRT messages went missing since the last video packet: only the
    /// next one's continuity counter tells whether video was in them.
    video_unsure: bool,
    frame_seq: u32,
    stats: DemuxStats,
}

impl Default for TsDemuxer {
    fn default() -> Self {
        Self::new()
    }
}

/// 90 kHz ticks to µs, rounded down.
fn ticks_to_us(t: u64) -> u64 {
    (u128::from(t) * 100 / 9) as u64
}

/// `a - b` of two 33-bit timestamps, the short way round.
fn signed_diff(a: u64, b: u64) -> i64 {
    let d = a.wrapping_sub(b) & (TIMESTAMP_MODULO - 1);
    if d >= TIMESTAMP_MODULO / 2 {
        d as i64 - TIMESTAMP_MODULO as i64
    } else {
        d as i64
    }
}

fn read_timestamp(b: &[u8]) -> u64 {
    (u64::from(b[0] >> 1 & 0x07) << 30)
        | (u64::from(b[1]) << 22)
        | (u64::from(b[2] >> 1) << 15)
        | (u64::from(b[3]) << 7)
        | u64::from(b[4] >> 1)
}

/// The header of a whole PES: (PTS, DTS, payload offset).
fn parse_pes(data: &[u8]) -> Option<(Option<u64>, Option<u64>, usize)> {
    if data.len() < 9 || data[..3] != [0, 0, 1] {
        return None;
    }
    // Streams without the optional header (padding, private 2, ECM, ...)
    // are never audio or video.
    if matches!(
        data[3],
        0xbc | 0xbe | 0xbf | 0xf0 | 0xf1 | 0xf2 | 0xf8 | 0xff
    ) {
        return None;
    }
    if data[6] & 0xc0 != 0x80 {
        return None;
    }
    let flags = data[7] >> 6;
    let start = 9 + usize::from(data[8]);
    if start > data.len() {
        return None;
    }
    let (pts, dts) = match flags {
        2 if start >= 14 => (Some(read_timestamp(&data[9..14])), None),
        3 if start >= 19 => (
            Some(read_timestamp(&data[9..14])),
            Some(read_timestamp(&data[14..19])),
        ),
        0 => (None, None),
        _ => return None,
    };
    Some((pts, dts, start))
}

fn is_keyframe(codec: VideoCodec, au: &[u8]) -> bool {
    media::nal_units(au).any(|n| {
        n.first_byte().is_some_and(|b| {
            let t = codec.nal_type(b);
            match codec {
                VideoCodec::H264 => t == media::H264_IDR,
                VideoCodec::Hevc => (16..=23).contains(&t),
            }
        })
    })
}

/// Whether a PMT ES descriptor loop marks a private stream (`0x06`) as
/// audio: AC-3 (0x6A), E-AC-3 (0x7A), DTS (0x7B) or an `Opus` registration.
fn private_audio(descriptors: &[u8]) -> bool {
    let mut d = descriptors;
    while let [tag, len, rest @ ..] = d {
        let len = usize::from(*len);
        let Some(body) = rest.get(..len) else {
            return false;
        };
        if matches!(tag, 0x6a | 0x7a | 0x7b) || (*tag == 0x05 && body == b"Opus") {
            return true;
        }
        d = &rest[len..];
    }
    false
}

impl TsDemuxer {
    pub fn new() -> Self {
        Self {
            pat: Section::default(),
            pmt: Section::default(),
            pmt_pid: None,
            pmt_version: None,
            pcr_pid: None,
            program: None,
            video: Es::default(),
            audio: Es::default(),
            codec: None,
            params: Vec::new(),
            need_keyframe: true,
            started: false,
            asc: None,
            asc_sent: None,
            early_audio: VecDeque::new(),
            adts: Vec::new(),
            adts_pts_us: None,
            adts_tag: 0,
            clock: None,
            epoch: 0,
            b_frames: false,
            programs: 0,
            video_flushed: false,
            video_followed: false,
            video_unsure: false,
            frame_seq: 0,
            stats: DemuxStats::default(),
        }
    }

    pub fn stats(&self) -> DemuxStats {
        self.stats
    }

    /// What the current PMT offers (`None` before one).
    pub fn program(&self) -> Option<ProgramInfo> {
        self.program
    }

    /// Demuxes `msg` (whole TS packets; trailing bytes are counted as a bad
    /// packet). `tag` comes back with every frame whose PES started in it.
    pub fn push(&mut self, msg: &[u8], tag: i64, out: &mut Vec<DemuxEvent>) {
        let (packets, rest) = msg.as_chunks::<TS_PACKET_LEN>();
        for p in packets {
            self.packet(p, tag, out);
        }
        if !rest.is_empty() {
            self.stats.bad_packets += 1;
        }
    }

    /// `messages` SRT messages in a row never came (the sender's packet
    /// sequence jumped). With up to two lost, the video PID's continuity
    /// counter shows any video loss; with more it may have wrapped, so it
    /// counts as a video gap.
    pub fn input_lost(&mut self, messages: u64, out: &mut Vec<DemuxEvent>) {
        if messages >= LOST_MESSAGES_CC_BLIND {
            self.video.pes.reset();
            self.video_gap(out);
            self.audio.pes.reset();
            self.adts.clear();
        }
        self.video_unsure = true;
    }

    /// Whether a video PES is being collected (it ends with the next one,
    /// unless its length is known).
    pub fn video_pes_open(&self) -> bool {
        self.video.pes.active
    }

    /// Completes the open video PES now: the caller saw other packets but
    /// none on the video PID for a while (the sender's camera stopped), so
    /// the last frame need not wait for the next one. Senders write a PES
    /// in one run of packets, so a quiet video PID means it is whole,
    /// unless SRT messages went missing since its last packet: then its
    /// rest may be in them and it is a video gap, never a cut frame
    /// (SWIRL-335). If more of it comes after all, that is a video gap
    /// ([`DemuxStats::video_cut`]).
    pub fn flush_video(&mut self, out: &mut Vec<DemuxEvent>) {
        if self.video.pes.active {
            self.video.pes.broken |= self.video_unsure;
            self.finish(Kind::Video, out);
            self.video_flushed = true;
        }
    }

    /// The input ended (the sender is gone): no quiet time shows the open
    /// video PES is whole, so it is completed only when the sender went
    /// on after it (a payload packet on another PID than video and null
    /// came, SWIRL-335: a close in the middle of a PES wrote a cut frame)
    /// and no message went missing since. Else it is dropped, without a
    /// gap as nothing follows it (counted in
    /// [`DemuxStats::video_dropped`]).
    pub fn end_video(&mut self, out: &mut Vec<DemuxEvent>) {
        if self.video.pes.active && (!self.video_followed || self.video_unsure) {
            self.video.pes.reset();
            self.stats.video_dropped += 1;
        }
        self.flush_video(out);
    }

    /// Completes PES packets still open (end of the input; tests).
    pub fn flush(&mut self, out: &mut Vec<DemuxEvent>) {
        self.finish(Kind::Video, out);
        self.finish(Kind::Audio, out);
    }
}

#[cfg(test)]
mod tests;
