// SPDX-License-Identifier: MIT
//! Packet bodies (the part the AEAD layer encrypts).

use crate::error::{DecodeError, EncodeError, Invalid};
use crate::fec::FecRepair;
use crate::header::PacketType;
use crate::media::MediaPacket;
use crate::wire::{Reader, Writer};
use crate::{MAX_ACK_RANGES, MAX_BODY_LEN, MAX_FEEDBACK_LINKS, MAX_NACK_RANGES};

mod privacy;
pub use privacy::{CMD_PRIVACY, PrivacyCmd};

/// Network type of a link, sent in `LINK_HELLO`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum LinkKind {
    Wifi = 1,
    Cellular = 2,
    Ethernet = 3,
    /// Relay through a second phone (§9).
    Relay = 4,
    Other = 255,
}

impl LinkKind {
    pub const ALL: [LinkKind; 5] = [
        LinkKind::Wifi,
        LinkKind::Cellular,
        LinkKind::Ethernet,
        LinkKind::Relay,
        LinkKind::Other,
    ];
}

impl TryFrom<u8> for LinkKind {
    type Error = DecodeError;

    fn try_from(v: u8) -> Result<Self, DecodeError> {
        Ok(match v {
            1 => LinkKind::Wifi,
            2 => LinkKind::Cellular,
            3 => LinkKind::Ethernet,
            4 => LinkKind::Relay,
            255 => LinkKind::Other,
            _ => return Err(DecodeError::UnknownLinkKind(v)),
        })
    }
}

/// Client app version. Ordered by major, minor, patch (the build gate,
/// architecture §4.10).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ClientVersion {
    pub major: u16,
    pub minor: u16,
    pub patch: u16,
}

/// `LINK_HELLO` body (19 B): `link_kind u8 | major u16 | minor u16 |
/// patch u16 | send_ts u64 | first_seq u32`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct LinkHello {
    pub link_kind: LinkKind,
    pub client_version: ClientVersion,
    /// Sender's clock in microseconds at send time.
    pub send_ts: u64,
    /// The sender's first media `seq` of the session (the same on every
    /// link). The receiver tracks gaps from here, so `DATA` packets lost
    /// before the first one that arrives are NACKed too (§4.5).
    pub first_seq: u32,
}

impl LinkHello {
    const LEN: usize = 19;
}

/// A run of `count` consecutive sequence numbers starting at `start`
/// (wrapping). Encoded as `start u32 | count u16` (6 B). `count` >= 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SeqRange {
    pub start: u32,
    pub count: u16,
}

impl SeqRange {
    const LEN: usize = 6;

    fn write(&self, w: &mut Writer<'_>) {
        w.u32(self.start);
        w.u16(self.count);
    }

    fn read(r: &mut Reader<'_>) -> Result<Self, DecodeError> {
        let range = Self {
            start: r.u32()?,
            count: r.u16()?,
        };
        if range.count == 0 {
            return Err(Invalid::EmptyRange.into());
        }
        Ok(range)
    }
}

/// `ACK` body: `next_expected u32 | range_count u8 | ranges`.
///
/// Every `seq` before `next_expected` was received or given up by the
/// receiver (§4.5: do not resend it); `next_expected` itself was not
/// received. `ranges` lists received seqs after it (selective ACK). Ranges
/// are ascending, do not touch or overlap, and lie within 2^31 of
/// `next_expected` (serial-number arithmetic).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Ack {
    pub next_expected: u32,
    pub ranges: Vec<SeqRange>,
}

impl Ack {
    fn validate(&self) -> Result<(), Invalid> {
        if self.ranges.len() > MAX_ACK_RANGES {
            return Err(Invalid::TooManyRanges {
                count: self.ranges.len(),
                max: MAX_ACK_RANGES,
            });
        }
        // Offsets from next_expected. The first range starts at offset >= 1
        // (next_expected is missing); each next range leaves a gap.
        let mut min_start: u64 = 1;
        for range in &self.ranges {
            if range.count == 0 {
                return Err(Invalid::EmptyRange);
            }
            let start = u64::from(range.start.wrapping_sub(self.next_expected));
            let end = start + u64::from(range.count) - 1;
            if start < min_start || end >= 1 << 31 {
                return Err(Invalid::AckRangeOrder);
            }
            min_start = end + 2;
        }
        Ok(())
    }
}

/// `NACK` body: `range_count u8 | ranges`. Seqs the receiver is missing and
/// wants retransmitted. 1..=[`MAX_NACK_RANGES`] ranges, any order.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Nack {
    pub ranges: Vec<SeqRange>,
}

impl Nack {
    /// The payload of a `CONTROL` [`CMD_GONE`]: this NACK's body encoding.
    /// Writes at most the first [`MAX_NACK_RANGES`] ranges (one packet).
    pub fn gone_payload(&self) -> Vec<u8> {
        let ranges = &self.ranges[..self.ranges.len().min(MAX_NACK_RANGES)];
        let n = Body::Nack(Nack {
            ranges: ranges.to_vec(),
        });
        let mut buf = vec![0; n.encoded_len()];
        // An invalid set (no or empty ranges) gives an empty payload,
        // which the receiver ignores.
        let len = n.encode(&mut buf).unwrap_or(0);
        buf.truncate(len);
        buf
    }

    /// Reads a [`CMD_GONE`] payload; `None` if it is malformed.
    pub fn from_gone_payload(payload: &[u8]) -> Option<Self> {
        match Body::decode(PacketType::Nack, payload) {
            Ok(Body::Nack(n)) => Some(n),
            _ => None,
        }
    }

    fn validate(&self) -> Result<(), Invalid> {
        if self.ranges.is_empty() {
            return Err(Invalid::NoRanges);
        }
        if self.ranges.len() > MAX_NACK_RANGES {
            return Err(Invalid::TooManyRanges {
                count: self.ranges.len(),
                max: MAX_NACK_RANGES,
            });
        }
        if self.ranges.iter().any(|r| r.count == 0) {
            return Err(Invalid::EmptyRange);
        }
        Ok(())
    }
}

/// `PROBE` body (21 B): `probe_id u32 | is_reply u8 | send_ts u64 |
/// echo_ts u64`.
///
/// A request has `is_reply = false` and `echo_ts = 0`. The reply copies
/// `probe_id`, sets `echo_ts` to the request's `send_ts` and `send_ts` to
/// the replier's clock. Used for RTT, keepalive and clock offset (§4.8).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Probe {
    pub probe_id: u32,
    pub is_reply: bool,
    /// Sender's clock in microseconds.
    pub send_ts: u64,
    /// The `send_ts` being echoed (replies), else 0.
    pub echo_ts: u64,
}

impl Probe {
    const LEN: usize = 21;
}

/// Per-link receive stats in `FEEDBACK` (11 B): `link_id u8 | rtt_us u32 |
/// loss u16 | recv_rate_kbps u32`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct LinkStats {
    pub link_id: u8,
    /// Smoothed round-trip time in microseconds.
    pub rtt_us: u32,
    /// Packet loss in units of 0.01 % (0..=10000).
    pub loss_permyriad: u16,
    /// Received rate on this link in kbit/s.
    pub recv_rate_kbps: u32,
}

impl LinkStats {
    const LEN: usize = 11;
}

/// `FEEDBACK` body (server to phone): `target_bitrate_kbps u32 | flags u8 |
/// link_count u8 | links`.
///
/// Flag bit 0: keyframe request. Flag bit 1: a `fec_parity_pct u8`
/// follows the links (§4.5). Flag bit 2: a `latency_ms u16` follows that
/// (SWIRL-391). Other flag bits are written as 0 and ignored on decode.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Feedback {
    pub target_bitrate_kbps: u32,
    pub keyframe_request: bool,
    pub links: Vec<LinkStats>,
    /// FEC parity the ingest asks for, in % (0 = off, 0..=100). `None`:
    /// not sent, the phone keeps its last value.
    pub fec_parity_pct: Option<u8>,
    /// The ingest's current delay budget in ms (auto-grow, §4.5). `None`:
    /// not sent (auto-grow off, or a phone build without the field).
    pub latency_ms: Option<u16>,
}

impl Feedback {
    const FIXED_LEN: usize = 6;
    const FLAG_KEYFRAME: u8 = 0x01;
    const FLAG_FEC: u8 = 0x02;
    const FLAG_LATENCY: u8 = 0x04;

    fn validate(&self) -> Result<(), Invalid> {
        if self.links.len() > MAX_FEEDBACK_LINKS {
            return Err(Invalid::TooManyLinks {
                count: self.links.len(),
                max: MAX_FEEDBACK_LINKS,
            });
        }
        if let Some(l) = self.links.iter().find(|l| l.loss_permyriad > 10_000) {
            return Err(Invalid::LossOutOfRange(l.loss_permyriad));
        }
        if let Some(pct) = self.fec_parity_pct.filter(|&p| p > 100) {
            return Err(Invalid::FecParityPct(pct));
        }
        Ok(())
    }
}

/// Known `METADATA` kinds. The kind is a plain `u8` on the wire so new kinds
/// don't need a protocol version bump; payload formats are defined per kind
/// by the feature that uses it.
pub mod metadata_kind {
    pub const GPS: u8 = 1;
    pub const SPEED: u8 = 2;
    pub const BATTERY: u8 = 3;
    pub const HEART_RATE: u8 = 4;
}

/// `METADATA` body: `feed_id u8 | capture_ts u64 | kind u8 | payload`.
/// Timed data (GPS, speed, battery, heart rate) on the shared clock.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Metadata<'a> {
    pub feed_id: u8,
    /// Capture time in microseconds on the shared server clock.
    pub capture_ts: u64,
    /// See [`metadata_kind`].
    pub kind: u8,
    pub payload: &'a [u8],
}

impl Metadata<'_> {
    const FIXED_LEN: usize = 10;
}

/// `CONTROL` body: `command u16 | payload`. Commands are defined by the
/// features that use them (§7.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Control<'a> {
    pub command: u16,
    pub payload: &'a [u8],
}

impl Control<'_> {
    const FIXED_LEN: usize = 2;
}

/// Phone to ingest: the streamer pressed stop, end the session now (§4.4).
/// Empty payload. The phone sends a few copies; the ingest acts on the
/// first authentic one and spends the session id.
pub const CMD_SESSION_END: u16 = 0x0001;

/// Phone to ingest: NACKed seqs the phone will not resend (SWIRL-284):
/// video of a chain it knows is broken, and packets it dropped un-ACKed.
/// The ingest gives them up instead of NACKing them until their deadline.
/// A seq an earlier NACK already queued for resend may still arrive once
/// (late, harmless). Payload: a `NACK` body ([`Nack::gone_payload`]). Malformed: ignored.
pub const CMD_GONE: u16 = 0x0002;

/// Phone to ingest: the streamer pressed "Back to normal delay" (auto-grow,
/// §4.5): set the start delay budget again. Payload: `latency_ms u16`, the
/// `FEEDBACK` `latency_ms` the phone last got (the delay the button acted
/// on); the phone sends nothing before it got one. The phone sends a few
/// copies; the ingest resets only while its budget is at least that value,
/// so a late copy never undoes a newer grow (a reset at the start budget
/// is a no-op). Another payload length: ignored.
pub const CMD_LATENCY_RESET: u16 = 0x0003;

/// A decoded body. Payload slices borrow from the input buffer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Body<'a> {
    LinkHello(LinkHello),
    Data(MediaPacket<'a>),
    Ack(Ack),
    Nack(Nack),
    Probe(Probe),
    Feedback(Feedback),
    Metadata(Metadata<'a>),
    Control(Control<'a>),
    ReturnData(MediaPacket<'a>),
    FecRepair(FecRepair<'a>),
}

impl<'a> Body<'a> {
    pub fn packet_type(&self) -> PacketType {
        match self {
            Body::LinkHello(_) => PacketType::LinkHello,
            Body::Data(_) => PacketType::Data,
            Body::Ack(_) => PacketType::Ack,
            Body::Nack(_) => PacketType::Nack,
            Body::Probe(_) => PacketType::Probe,
            Body::Feedback(_) => PacketType::Feedback,
            Body::Metadata(_) => PacketType::Metadata,
            Body::Control(_) => PacketType::Control,
            Body::ReturnData(_) => PacketType::ReturnData,
            Body::FecRepair(_) => PacketType::FecRepair,
        }
    }

    /// Encoded body length in bytes.
    pub fn encoded_len(&self) -> usize {
        match self {
            Body::LinkHello(_) => LinkHello::LEN,
            Body::Data(m) | Body::ReturnData(m) => m.encoded_len(),
            Body::Ack(a) => 5 + a.ranges.len() * SeqRange::LEN,
            Body::Nack(n) => 1 + n.ranges.len() * SeqRange::LEN,
            Body::Probe(_) => Probe::LEN,
            Body::Feedback(f) => {
                Feedback::FIXED_LEN
                    + f.links.len() * LinkStats::LEN
                    + usize::from(f.fec_parity_pct.is_some())
                    + 2 * usize::from(f.latency_ms.is_some())
            }
            Body::Metadata(m) => Metadata::FIXED_LEN + m.payload.len(),
            Body::Control(c) => Control::FIXED_LEN + c.payload.len(),
            Body::FecRepair(f) => f.encoded_len(),
        }
    }

    /// Checks every invariant the decoder checks.
    pub fn validate(&self) -> Result<(), Invalid> {
        match self {
            Body::Data(m) | Body::ReturnData(m) => m.validate()?,
            Body::Ack(a) => a.validate()?,
            Body::Nack(n) => n.validate()?,
            Body::Feedback(f) => f.validate()?,
            Body::FecRepair(f) => f.validate()?,
            Body::LinkHello(_) | Body::Probe(_) | Body::Metadata(_) | Body::Control(_) => {}
        }
        let len = self.encoded_len();
        if len > MAX_BODY_LEN {
            return Err(Invalid::BodyTooLarge {
                len,
                max: MAX_BODY_LEN,
            });
        }
        Ok(())
    }

    /// Writes the plaintext body to the start of `buf` and returns its
    /// length. Validates first; never writes an invalid body.
    pub fn encode(&self, buf: &mut [u8]) -> Result<usize, EncodeError> {
        self.validate()?;
        let len = self.encoded_len();
        if buf.len() < len {
            return Err(EncodeError::BufferTooSmall {
                needed: len,
                available: buf.len(),
            });
        }
        let mut w = Writer::new(&mut buf[..len]);
        self.write(&mut w);
        debug_assert_eq!(w.position(), len);
        Ok(len)
    }

    fn write(&self, w: &mut Writer<'_>) {
        match self {
            Body::LinkHello(h) => {
                w.u8(h.link_kind as u8);
                w.u16(h.client_version.major);
                w.u16(h.client_version.minor);
                w.u16(h.client_version.patch);
                w.u64(h.send_ts);
                w.u32(h.first_seq);
            }
            Body::Data(m) | Body::ReturnData(m) => m.write(w),
            Body::Ack(a) => {
                w.u32(a.next_expected);
                // validate() bounds the count well below u8::MAX
                w.u8(a.ranges.len() as u8);
                a.ranges.iter().for_each(|r| r.write(w));
            }
            Body::Nack(n) => {
                w.u8(n.ranges.len() as u8);
                n.ranges.iter().for_each(|r| r.write(w));
            }
            Body::Probe(p) => {
                w.u32(p.probe_id);
                w.bool(p.is_reply);
                w.u64(p.send_ts);
                w.u64(p.echo_ts);
            }
            Body::Feedback(f) => {
                w.u32(f.target_bitrate_kbps);
                let mut flags = 0;
                if f.keyframe_request {
                    flags |= Feedback::FLAG_KEYFRAME;
                }
                if f.fec_parity_pct.is_some() {
                    flags |= Feedback::FLAG_FEC;
                }
                if f.latency_ms.is_some() {
                    flags |= Feedback::FLAG_LATENCY;
                }
                w.u8(flags);
                w.u8(f.links.len() as u8);
                for l in &f.links {
                    w.u8(l.link_id);
                    w.u32(l.rtt_us);
                    w.u16(l.loss_permyriad);
                    w.u32(l.recv_rate_kbps);
                }
                if let Some(pct) = f.fec_parity_pct {
                    w.u8(pct);
                }
                if let Some(ms) = f.latency_ms {
                    w.u16(ms);
                }
            }
            Body::Metadata(m) => {
                w.u8(m.feed_id);
                w.u64(m.capture_ts);
                w.u8(m.kind);
                w.put(m.payload);
            }
            Body::Control(c) => {
                w.u16(c.command);
                w.put(c.payload);
            }
            Body::FecRepair(f) => f.write(w),
        }
    }

    /// Decodes a plaintext body of the given type. The whole slice must be
    /// the body: trailing bytes are an error.
    pub fn decode(packet_type: PacketType, body: &'a [u8]) -> Result<Self, DecodeError> {
        if body.len() > MAX_BODY_LEN {
            return Err(Invalid::BodyTooLarge {
                len: body.len(),
                max: MAX_BODY_LEN,
            }
            .into());
        }
        let mut r = Reader::new(body);
        let out = match packet_type {
            PacketType::LinkHello => Body::LinkHello(LinkHello {
                link_kind: LinkKind::try_from(r.u8()?)?,
                client_version: ClientVersion {
                    major: r.u16()?,
                    minor: r.u16()?,
                    patch: r.u16()?,
                },
                send_ts: r.u64()?,
                first_seq: r.u32()?,
            }),
            PacketType::Data => Body::Data(MediaPacket::read(&mut r)?),
            PacketType::ReturnData => Body::ReturnData(MediaPacket::read(&mut r)?),
            PacketType::Ack => {
                let next_expected = r.u32()?;
                let ranges = read_ranges(&mut r, MAX_ACK_RANGES)?;
                let ack = Ack {
                    next_expected,
                    ranges,
                };
                ack.validate()?;
                Body::Ack(ack)
            }
            PacketType::Nack => {
                let nack = Nack {
                    ranges: read_ranges(&mut r, MAX_NACK_RANGES)?,
                };
                nack.validate()?;
                Body::Nack(nack)
            }
            PacketType::Probe => Body::Probe(Probe {
                probe_id: r.u32()?,
                is_reply: r.bool()?,
                send_ts: r.u64()?,
                echo_ts: r.u64()?,
            }),
            PacketType::Feedback => {
                let target_bitrate_kbps = r.u32()?;
                let flags = r.u8()?;
                let count = usize::from(r.u8()?);
                if count > MAX_FEEDBACK_LINKS {
                    return Err(Invalid::TooManyLinks {
                        count,
                        max: MAX_FEEDBACK_LINKS,
                    }
                    .into());
                }
                let mut links = Vec::with_capacity(count);
                for _ in 0..count {
                    links.push(LinkStats {
                        link_id: r.u8()?,
                        rtt_us: r.u32()?,
                        loss_permyriad: r.u16()?,
                        recv_rate_kbps: r.u32()?,
                    });
                }
                let fec_parity_pct = if flags & Feedback::FLAG_FEC != 0 {
                    Some(r.u8()?)
                } else {
                    None
                };
                let latency_ms = if flags & Feedback::FLAG_LATENCY != 0 {
                    Some(r.u16()?)
                } else {
                    None
                };
                let fb = Feedback {
                    target_bitrate_kbps,
                    keyframe_request: flags & Feedback::FLAG_KEYFRAME != 0,
                    links,
                    fec_parity_pct,
                    latency_ms,
                };
                fb.validate()?;
                Body::Feedback(fb)
            }
            PacketType::Metadata => Body::Metadata(Metadata {
                feed_id: r.u8()?,
                capture_ts: r.u64()?,
                kind: r.u8()?,
                payload: r.rest(),
            }),
            PacketType::Control => Body::Control(Control {
                command: r.u16()?,
                payload: r.rest(),
            }),
            PacketType::FecRepair => Body::FecRepair(FecRepair::read(&mut r)?),
        };
        r.finish()?;
        Ok(out)
    }
}

fn read_ranges(r: &mut Reader<'_>, max: usize) -> Result<Vec<SeqRange>, DecodeError> {
    let count = usize::from(r.u8()?);
    if count > max {
        return Err(Invalid::TooManyRanges { count, max }.into());
    }
    // Check the length up front so a bogus count can't over-allocate.
    if r.remaining() < count * SeqRange::LEN {
        return Err(DecodeError::Truncated {
            needed: count * SeqRange::LEN,
            available: r.remaining(),
        });
    }
    (0..count).map(|_| SeqRange::read(r)).collect()
}

#[cfg(test)]
mod tests;
