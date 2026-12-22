//! Join point for OBS callers of a relayed MPEG-TS (SWIRL-87, architecture
//! §5.3): the SRT input forwards a sender's TS unchanged, and a new OBS
//! caller should start at a keyframe instead of wherever the stream is.
//!
//! The old relay (ingest-media's `stream_relay.py`) forwards from the
//! current position. OBS's Media Source then starts its clock at the
//! oldest audio frame it has and can only show video from the next
//! keyframe, so the wait for that keyframe stays as a permanent delay of
//! 0 to one keyframe interval (research note `srt-delay-map`
//! 5d, measured median 1.0 s with a 2 s interval). Starting the caller at
//! a keyframe removes that offset; §6.2 of the delay map proposes exactly
//! this.
//!
//! [`TsGate`] reads only TS packet headers, the PAT and the PMT of the
//! stream as it passes (no PES parsing, no copies of media):
//!
//! - It keeps the latest PAT and PMT packet whose section fits in one
//!   packet and has a valid CRC, and from the PMT the **video PID** (the
//!   first elementary stream of a video stream type of the first program).
//! - [`TsGate::scan`] finds the first **random access point** in a
//!   message: a packet on the video PID that starts a PES
//!   (`payload_unit_start_indicator`) with `random_access_indicator` set
//!   in its adaptation field. Senders set it on keyframes (ffmpeg's muxer,
//!   IRL Pro, our own [`TsMuxer`](crate::ts::TsMuxer)). Audio packets carry
//!   it too (every AAC frame is a random access point), which is why only
//!   the video PID counts.
//! - [`TsGate::entry`] is what a waiting caller gets first: the cached PAT
//!   and PMT, then the message from the random access point on. The cached
//!   PSI packets are the newest ones the stream carried before that point,
//!   unchanged, so the next real PAT and PMT continue their continuity
//!   counters; the packets of the message before the point are left out
//!   for this caller (it never saw the ones before them either).
//! - [`Scan::video_payload`] and [`Scan::other_payload`] tell whether the
//!   message carries payload on the video PID or on another elementary
//!   stream of the PMT (audio), for the video outage close (SWIRL-164).
//!
//! What the caller does with that (wait bound, fallback to plain
//! passthrough, waiting through a video outage) is in
//! [`SessionOutput`](crate::srt_out::SessionOutput).
//! Messages that are not whole TS packets cannot be gated
//! ([`Scan::aligned`]).

use std::time::{Duration, Instant};

use crate::ts::{TS_PACKET_LEN, crc32_mpeg2};

/// A whole TS packet.
pub type Packet = [u8; TS_PACKET_LEN];

const SYNC: u8 = 0x47;
const PID_PAT: u16 = 0x0000;
const TABLE_PAT: u8 = 0x00;
const TABLE_PMT: u8 = 0x02;

/// Stream types that are video (ISO 13818-1 table 2-34 and the codecs
/// senders use): MPEG-1/2 video, MPEG-4 part 2, H.264, HEVC, VVC, AVS2,
/// Dirac, VC-1 (SMPTE 421M in a private stream type).
const VIDEO_STREAM_TYPES: &[u8] = &[0x01, 0x02, 0x10, 0x1b, 0x24, 0x33, 0xd2, 0xd1, 0xea];

/// What [`TsGate::scan`] found in one message.
#[derive(Debug, Clone, Default)]
pub struct Scan {
    /// The message is whole TS packets, each with the sync byte.
    pub aligned: bool,
    /// The first random access point on the video PID in this message.
    pub rai: Option<RandomAccess>,
    /// A packet on the video PID carries payload (not one with only an
    /// adaptation field, such as a PCR or stuffing).
    pub video_payload: bool,
    /// A packet of another elementary stream of the program (one the PMT
    /// lists that is not of a video stream type: in practice the audio)
    /// carries payload. PAT, PMT, other PSI (SDT, NIT, ...), null packets
    /// and a PCR-only PID never count.
    pub other_payload: bool,
}

/// A random access point and the PSI a caller needs before it.
#[derive(Debug, Clone)]
pub struct RandomAccess {
    /// Index of its packet in the message.
    pub packet: usize,
    /// The newest PAT and PMT before it (including earlier packets of the
    /// same message).
    pat: Option<Box<Packet>>,
    pmt: Option<Box<Packet>>,
}

/// Counters of one gate.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct GateStats {
    /// Messages scanned.
    pub messages: u64,
    /// Messages that are not whole TS packets.
    pub unaligned: u64,
    /// Random access points seen on the video PID.
    pub random_access: u64,
    /// PAT/PMT sections taken (valid, one packet).
    pub psi: u64,
    /// PAT/PMT sections left out: CRC wrong, longer than one packet, or
    /// not current.
    pub psi_skipped: u64,
}

/// See the module docs.
#[derive(Debug, Default)]
pub struct TsGate {
    pat: Option<Box<Packet>>,
    pmt_pid: Option<u16>,
    pmt: Option<Box<Packet>>,
    video_pid: Option<u16>,
    /// The other elementary streams of the PMT (not of a video type).
    other_pids: Vec<u16>,
    last_rai: Option<Instant>,
    /// Time between the last two random access points (the sender's
    /// keyframe interval).
    rai_interval: Option<Duration>,
    stats: GateStats,
}

/// The fields of a TS packet header this needs.
struct Header {
    pid: u16,
    pusi: bool,
    /// `random_access_indicator` in the adaptation field.
    rai: bool,
    /// Offset of the payload, if there is one.
    payload: Option<usize>,
}

fn header(p: &Packet) -> Option<Header> {
    if p[0] != SYNC {
        return None;
    }
    let pid = (u16::from(p[1] & 0x1f) << 8) | u16::from(p[2]);
    let pusi = p[1] & 0x40 != 0;
    let afc = (p[3] >> 4) & 0x03;
    let mut pos = 4;
    let mut rai = false;
    if afc & 0x02 != 0 {
        let len = usize::from(p[4]);
        if 5 + len > TS_PACKET_LEN {
            return None;
        }
        rai = len > 0 && p[5] & 0x40 != 0;
        pos = 5 + len;
    }
    let payload = (afc & 0x01 != 0 && pos < TS_PACKET_LEN).then_some(pos);
    Some(Header {
        pid,
        pusi,
        rai,
        payload,
    })
}

/// The PSI section that starts in `p` (pointer field), if it is complete
/// in this packet, of `table_id`, current, and its CRC matches.
fn section<'a>(p: &'a Packet, h: &Header, table_id: u8) -> Option<&'a [u8]> {
    if !h.pusi {
        return None;
    }
    let payload = &p[h.payload?..];
    let ptr = usize::from(*payload.first()?);
    let s = payload.get(1 + ptr..)?;
    if s.len() < 3 || s[0] != table_id {
        return None;
    }
    let len = (usize::from(s[1] & 0x0f) << 8) | usize::from(s[2]);
    let s = s.get(..3 + len)?;
    // Header to last_section_number (8 bytes) plus the CRC.
    if len < 9 || s[5] & 0x01 == 0 {
        return None;
    }
    let crc = u32::from_be_bytes(s[s.len() - 4..].try_into().ok()?);
    (crc32_mpeg2(&s[..s.len() - 4]) == crc).then_some(s)
}

/// The PMT PID of the first program (program number 0 is the NIT).
fn pat_pmt_pid(s: &[u8]) -> Option<u16> {
    s[8..s.len() - 4].as_chunks::<4>().0.iter().find_map(|e| {
        let program = u16::from_be_bytes([e[0], e[1]]);
        (program != 0).then(|| (u16::from(e[2] & 0x1f) << 8) | u16::from(e[3]))
    })
}

/// The first video elementary PID of a PMT section; the PIDs of the
/// elementary streams that are not of a video type go to `others` (a
/// malformed tail ends the list).
fn pmt_streams(s: &[u8], others: &mut Vec<u16>) -> Option<u16> {
    others.clear();
    let body = &s[8..s.len() - 4];
    let info_len = (usize::from(*body.get(2)? & 0x0f) << 8) | usize::from(*body.get(3)?);
    let mut es = body.get(4 + info_len..)?;
    let mut video = None;
    while es.len() >= 5 {
        let stream_type = es[0];
        let pid = (u16::from(es[1] & 0x1f) << 8) | u16::from(es[2]);
        let es_len = (usize::from(es[3] & 0x0f) << 8) | usize::from(es[4]);
        if !VIDEO_STREAM_TYPES.contains(&stream_type) {
            others.push(pid);
        } else if video.is_none() {
            video = Some(pid);
        }
        let Some(rest) = es.get(5 + es_len..) else {
            break;
        };
        es = rest;
    }
    video
}

impl TsGate {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn stats(&self) -> GateStats {
        self.stats
    }

    /// The video PID from the latest PMT.
    pub fn video_pid(&self) -> Option<u16> {
        self.video_pid
    }

    /// The program is known and has no video: nothing to wait for.
    pub fn audio_only(&self) -> bool {
        self.pmt.is_some() && self.video_pid.is_none()
    }

    /// When the last random access point passed.
    pub fn last_random_access(&self) -> Option<Instant> {
        self.last_rai
    }

    /// How long a caller may wait for a random access point: `base`, or
    /// the sender's keyframe interval plus 0.5 s when that is longer, at
    /// most 10 s.
    pub fn wait_bound(&self, base: Duration) -> Duration {
        match self.rai_interval {
            Some(iv) => base
                .max(iv + Duration::from_millis(500))
                .min(Duration::from_secs(10)),
            None => base,
        }
    }

    /// Reads one message: updates the PAT/PMT cache and returns the first
    /// random access point in it.
    pub fn scan(&mut self, msg: &[u8], now: Instant) -> Scan {
        self.stats.messages += 1;
        let (packets, rest) = msg.as_chunks::<TS_PACKET_LEN>();
        if !rest.is_empty() || packets.is_empty() {
            self.stats.unaligned += 1;
            return Scan::default();
        }
        let mut scan = Scan {
            aligned: true,
            ..Scan::default()
        };
        for (i, p) in packets.iter().enumerate() {
            let Some(h) = header(p) else {
                self.stats.unaligned += 1;
                scan.aligned = false;
                return scan;
            };
            if h.pid == PID_PAT {
                self.on_pat(p, &h);
            } else if Some(h.pid) == self.pmt_pid {
                self.on_pmt(p, &h);
            } else if Some(h.pid) == self.video_pid {
                scan.video_payload |= h.payload.is_some();
                if scan.rai.is_none() && h.rai && h.pusi {
                    self.stats.random_access += 1;
                    if let Some(last) = self.last_rai {
                        self.rai_interval = Some(now.saturating_duration_since(last));
                    }
                    self.last_rai = Some(now);
                    scan.rai = Some(RandomAccess {
                        packet: i,
                        pat: self.pat.clone(),
                        pmt: self.pmt.clone(),
                    });
                }
            } else if h.payload.is_some() && !scan.other_payload {
                scan.other_payload = self.other_pids.contains(&h.pid);
            }
        }
        scan
    }

    fn on_pat(&mut self, p: &Packet, h: &Header) {
        if !h.pusi {
            return;
        }
        let Some(pmt_pid) = section(p, h, TABLE_PAT).and_then(pat_pmt_pid) else {
            self.stats.psi_skipped += 1;
            return;
        };
        self.stats.psi += 1;
        self.pat = Some(Box::new(*p));
        if self.pmt_pid != Some(pmt_pid) {
            self.pmt_pid = Some(pmt_pid);
            self.pmt = None;
            self.video_pid = None;
            self.other_pids.clear();
        }
    }

    fn on_pmt(&mut self, p: &Packet, h: &Header) {
        if !h.pusi {
            return;
        }
        let Some(s) = section(p, h, TABLE_PMT) else {
            self.stats.psi_skipped += 1;
            return;
        };
        self.stats.psi += 1;
        self.video_pid = pmt_streams(s, &mut self.other_pids);
        self.pmt = Some(Box::new(*p));
    }

    /// What a waiting caller gets first at `rai` in `msg` (the message
    /// [`Self::scan`] returned it for): PAT and PMT, then the message from
    /// the random access point on.
    pub fn entry(msg: &[u8], rai: &RandomAccess) -> Vec<u8> {
        let from = rai.packet * TS_PACKET_LEN;
        let mut out = Vec::with_capacity(2 * TS_PACKET_LEN + msg.len() - from);
        for p in [&rai.pat, &rai.pmt].into_iter().flatten() {
            out.extend_from_slice(&p[..]);
        }
        out.extend_from_slice(&msg[from..]);
        out
    }
}

#[cfg(test)]
pub(crate) mod tests;
