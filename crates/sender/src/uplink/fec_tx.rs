//! Phone side of FEC (§4.5, SWIRL-281): the ingest's `fec_parity_pct`
//! from `FEEDBACK`, Reed-Solomon repairs after each protected video frame,
//! and the audio copy 30 ms later.
//!
//! While the parity is above 0, video frames are cut at
//! [`FEC_FRAGMENT_PAYLOAD`] and, once a frame's last `DATA` went out, its
//! fragments are encoded in blocks of at most [`MAX_FEC_BLOCK`] with
//! `m = ceil(k × pct / 100)` repairs each. Repairs go out through the
//! pacer and the scheduler like `DATA` (after retransmits, before new
//! media), each sealed once with its own counter; they are never resent
//! and the reliability sender never sees them. An audio original that went
//! on one link only is sent again (same seq, new counter) 30 ms later.
//!
//! Fallback: while the driver's 1 s no-`FEEDBACK`/`ACK` bitrate fallback
//! runs ([`crate::BitrateControl::in_fallback`]), the parity is at least
//! [`protocol::FEC_FALLBACK_PCT`]; the next `FEEDBACK` ends it.

use std::collections::VecDeque;

use protocol::{
    Body, FEC_FRAGMENT_PAYLOAD, FecRepair, fec_effective_pct, fec_encode_frame, fec_fragment_size,
};

use super::*;

/// Delay of the audio copy.
pub const AUDIO_COPY_DELAY_US: u64 = 30_000;
/// Audio copies waiting at most (about 1.3 s of AAC frames).
const MAX_AUDIO_COPIES: usize = 64;
/// Repairs waiting at most (~600 kB; 40 % of 64-packet keyframes is 26
/// each). Beyond it the oldest go.
const MAX_REPAIRS: usize = 512;
/// Window of the measured FEC overhead for the encoder share: two GOPs
/// of 2 s, so keyframes and small delta frames average out.
const OVERHEAD_WINDOW_US: u64 = 4_000_000;
/// Below this video rate over the window (a stall or outage, where audio
/// copies alone would read as a huge overhead) the parity in use counts.
const MIN_OVERHEAD_VIDEO_BPS: u64 = 200_000;
/// Measured overhead at most max(2 × parity, this), ‰.
const MAX_OVERHEAD_PERMILLE: u32 = 600;

/// One repair waiting to be sealed.
#[derive(Debug)]
pub(super) struct PendingRepair {
    first_seq: u32,
    count: u16,
    index: u8,
    parity_count: u8,
    shard: Vec<u8>,
    /// When its frame was queued: it goes stale with the frame's age limit.
    queued_us: u64,
}

/// An audio original to send again at `due_us`.
#[derive(Debug)]
struct AudioCopy {
    due_us: u64,
    header: MediaHeader,
    payload: Vec<u8>,
}

#[derive(Debug, Default)]
pub(super) struct FecTx {
    /// The ingest's last value; kept when `FEEDBACK` stops.
    pct: u8,
    /// The return path is silent (the bitrate fallback runs).
    fallback: bool,
    repairs: VecDeque<PendingRepair>,
    audio: VecDeque<AudioCopy>,
    pub(super) repairs_sent: u64,
    pub(super) audio_copies_sent: u64,
    /// Repairs dropped stale or over [`MAX_REPAIRS`].
    pub(super) repairs_dropped: u64,
    /// Video original bytes and FEC bytes (repairs, audio copies) sent.
    video_w: RateWindow,
    extra_w: RateWindow,
}

impl Uplink {
    /// The parity in use (0: FEC off): the ingest's last
    /// `fec_parity_pct`, at least 20 % during the fallback.
    pub fn fec_parity_pct(&self) -> u8 {
        fec_effective_pct(self.fec.pct, self.fec.fallback)
    }

    /// The driver's no-`FEEDBACK` fallback started or ended.
    pub fn set_fec_fallback(&mut self, on: bool) {
        self.fec.fallback = on;
    }

    /// `FEC_REPAIR` packets and audio copies sent.
    pub fn fec_sent(&self) -> (u64, u64) {
        (self.fec.repairs_sent, self.fec.audio_copies_sent)
    }

    /// Repairs dropped because they went stale or the queue was full.
    pub fn fec_repairs_dropped(&self) -> u64 {
        self.fec.repairs_dropped
    }

    /// FEC bytes per video byte, ‰, for the encoder share: the bytes sent
    /// over the last 4 s (ceil and minimum of one repair per block,
    /// padding to the longest body, audio copies), at least the parity in
    /// use, so a turn-on counts at once, and at most max(2 × parity,
    /// 60 %). With almost no video in the window (a stall, an outage) the
    /// parity in use.
    pub fn fec_overhead_permille(&mut self, now_us: u64) -> u32 {
        let nominal = u32::from(self.fec_parity_pct()) * 10;
        let video = self.fec.video_w.bps(now_us, OVERHEAD_WINDOW_US);
        let extra = self.fec.extra_w.bps(now_us, OVERHEAD_WINDOW_US);
        if video < MIN_OVERHEAD_VIDEO_BPS {
            return nominal;
        }
        let measured = (extra.saturating_mul(1000) / video).min(u64::from(u32::MAX)) as u32;
        measured.clamp(nominal, (2 * nominal).max(MAX_OVERHEAD_PERMILLE))
    }

    /// A video original of `bytes` on the wire (for the overhead).
    pub(super) fn fec_note_video(&mut self, now_us: u64, bytes: usize) {
        self.fec.video_w.push(now_us, bytes as u64);
    }

    /// Drops repairs whose frame is older than the frames' age limit
    /// (they arrive too late to help), like [`Self::drop_stale`] does for
    /// frames.
    pub(super) fn drop_stale_repairs(&mut self, now_us: u64) {
        let max_wait = self.max_wait_us;
        while self
            .fec
            .repairs
            .front()
            .is_some_and(|r| now_us.saturating_sub(r.queued_us) > max_wait)
        {
            self.fec.repairs.pop_front();
            self.fec.repairs_dropped += 1;
        }
    }

    pub(super) fn set_fec_parity_pct(&mut self, pct: u8) {
        self.fec.pct = pct.min(100);
    }

    /// Media bytes per fragment for a new frame (a phone sends no
    /// `pts_offset`).
    pub(super) fn frag_size(&self, frame_type: FrameType, len: usize) -> usize {
        fec_fragment_size(frame_type, 0, len, self.fec_parity_pct())
    }

    /// After a frame's last `DATA`: queues its repairs if it is protected.
    pub(super) fn queue_repairs(&mut self, cur: &InFlight) {
        if self.fec_parity_pct() == 0
            || cur.frag_size != FEC_FRAGMENT_PAYLOAD
            || !matches!(
                cur.info.frame_type,
                FrameType::VideoKey | FrameType::VideoDelta
            )
        {
            return;
        }
        let bodies: Vec<Vec<u8>> = (0..cur.frag_count)
            .map(|i| {
                let body = Body::Data(cur.packet_at(i));
                let mut b = vec![0u8; body.encoded_len()];
                // A fragment of a valid frame always encodes.
                let n = body.encode(&mut b).unwrap_or(0);
                b.truncate(n);
                b
            })
            .collect();
        let refs: Vec<&[u8]> = bodies.iter().map(Vec::as_slice).collect();
        // The shared core (also run by the protocol simulation).
        for block in fec_encode_frame(cur.first_seq, &refs, self.fec_parity_pct()) {
            self.fec
                .repairs
                .extend(block.repairs().map(|r| PendingRepair {
                    first_seq: r.first_seq,
                    count: r.count,
                    index: r.index,
                    parity_count: r.parity_count,
                    shard: r.shard.to_vec(),
                    queued_us: cur.queued_us,
                }));
        }
        while self.fec.repairs.len() > MAX_REPAIRS {
            self.fec.repairs.pop_front();
            self.fec.repairs_dropped += 1;
        }
    }

    /// After an audio original went out on `links` links: its copy 30 ms
    /// later, unless it already has one on another link (SWIRL-283).
    pub(super) fn note_audio_sent(&mut self, p: &MediaPacket<'_>, links: usize, now_us: u64) {
        if self.fec_parity_pct() == 0
            || links > 1
            || p.header.frame_type != FrameType::Audio
            || !self.power.audio_copies
        {
            return;
        }
        if self.fec.audio.len() >= MAX_AUDIO_COPIES {
            self.fec.audio.pop_front();
        }
        self.fec.audio.push_back(AudioCopy {
            due_us: now_us + AUDIO_COPY_DELAY_US,
            header: p.header,
            payload: p.payload.to_vec(),
        });
    }

    /// Something FEC waits to send now.
    pub(super) fn fec_due(&self, now_us: u64) -> bool {
        !self.fec.repairs.is_empty() || self.fec.audio.front().is_some_and(|a| a.due_us <= now_us)
    }

    /// When FEC has something to send (pacer token not included).
    pub(super) fn fec_next_us(&self) -> Option<u64> {
        if !self.fec.repairs.is_empty() {
            return Some(0);
        }
        self.fec.audio.front().map(|a| a.due_us)
    }

    /// The next due audio copy, else the next repair, sealed; the caller
    /// has checked the pacer.
    pub(super) fn poll_fec(&mut self, now_us: u64) -> Result<Option<Outgoing>, SealError> {
        if self.fec.audio.front().is_some_and(|a| a.due_us <= now_us) {
            let Some(a) = self.fec.audio.pop_front() else {
                return Ok(None);
            };
            let p = MediaPacket {
                header: a.header,
                payload: &a.payload,
            };
            let slot = self.route_one(PacketClass::Original(FrameType::Audio), now_us);
            let id = self.link(slot).map_or(0, |l| l.id);
            let bytes = self.seal(id, Body::Data(p))?;
            self.fec.audio_copies_sent += 1;
            if let Some(l) = self.link_mut(slot) {
                l.stats.audio_copies += 1;
            }
            self.fec.extra_w.push(now_us, bytes.len() as u64);
            self.stats.duplicates += 1;
            self.pacer.on_sent(now_us);
            return Ok(Some(self.outgoing(
                bytes,
                PacketType::Data,
                Some(a.header.seq),
                id,
            )));
        }
        let Some(r) = self.fec.repairs.pop_front() else {
            return Ok(None);
        };
        let body = Body::FecRepair(FecRepair {
            first_seq: r.first_seq,
            count: r.count,
            index: r.index,
            parity_count: r.parity_count,
            shard: &r.shard,
        });
        let slot = self.route_one(PacketClass::Original(FrameType::VideoDelta), now_us);
        let id = self.link(slot).map_or(0, |l| l.id);
        let bytes = self.seal(id, body)?;
        self.fec.repairs_sent += 1;
        if let Some(l) = self.link_mut(slot) {
            l.stats.fec_repairs += 1;
        }
        self.fec.extra_w.push(now_us, bytes.len() as u64);
        self.pacer.on_sent(now_us);
        Ok(Some(self.outgoing(bytes, PacketType::FecRepair, None, id)))
    }

    /// One link for a repair or an audio copy: the scheduler's first pick.
    fn route_one(&mut self, class: PacketClass, now_us: u64) -> u8 {
        let set = self.route(class, now_us);
        set.iter().next().unwrap_or(0)
    }

    fn outgoing(
        &self,
        bytes: Vec<u8>,
        packet_type: PacketType,
        seq: Option<u32>,
        id: u8,
    ) -> Outgoing {
        Outgoing {
            bytes,
            packet_type,
            seq,
            retransmit: false,
            frame_index: None,
            frame_started: None,
            frame: None,
            link_id: id,
            duplicate: seq.is_some(),
            last_copy: true,
        }
    }
}

#[cfg(test)]
mod tests;
