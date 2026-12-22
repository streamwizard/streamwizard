// SPDX-License-Identifier: MIT
//! Inner media header shared by `DATA` and `RETURN_DATA`.

use crate::error::{DecodeError, Invalid};
use crate::wire::{Reader, Writer};
use crate::{MAX_BODY_LEN, MAX_FRAG_COUNT, MEDIA_HEADER_LEN};

/// Kind of elementary-stream frame. 0 is reserved (never valid).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum FrameType {
    /// Video keyframe (IDR).
    VideoKey = 1,
    /// Video delta frame (P/B).
    VideoDelta = 2,
    /// Video configuration: parameter sets (SPS/PPS/VPS).
    VideoConfig = 3,
    /// Audio frame.
    Audio = 4,
    /// Audio configuration (e.g. AAC AudioSpecificConfig).
    AudioConfig = 5,
}

impl FrameType {
    pub const ALL: [FrameType; 5] = [
        FrameType::VideoKey,
        FrameType::VideoDelta,
        FrameType::VideoConfig,
        FrameType::Audio,
        FrameType::AudioConfig,
    ];

    pub fn as_u8(self) -> u8 {
        self as u8
    }

    /// Video key, delta or config frame.
    pub fn is_video(self) -> bool {
        matches!(
            self,
            FrameType::VideoKey | FrameType::VideoDelta | FrameType::VideoConfig
        )
    }
}

impl TryFrom<u8> for FrameType {
    type Error = DecodeError;

    fn try_from(v: u8) -> Result<Self, DecodeError> {
        Ok(match v {
            1 => FrameType::VideoKey,
            2 => FrameType::VideoDelta,
            3 => FrameType::VideoConfig,
            4 => FrameType::Audio,
            5 => FrameType::AudioConfig,
            _ => return Err(DecodeError::UnknownFrameType(v)),
        })
    }
}

/// Bit 7 of the `frame_type` byte (SWIRL-174): a `pts_offset u32` follows
/// the 23-byte header. A decoder without it sees an unknown frame type and
/// drops the packet, so it never misreads the media bytes.
pub const PTS_OFFSET_FLAG: u8 = 0x80;
/// Bytes the optional `pts_offset` adds to the media header.
pub const PTS_OFFSET_LEN: usize = 4;
/// Largest `pts_offset` (1 s): more than any B-frame setup reorders (x264's
/// 16 B-frames at 30 fps: 0.57 s), and within the plugin's 1.08 s
/// re-anchor window.
pub const MAX_PTS_OFFSET_US: u32 = 1_000_000;

/// Inner media header ([`MEDIA_HEADER_LEN`] = 23 bytes, 27 with a
/// `pts_offset`).
///
/// Layout, big-endian: `seq u32 | feed_id u8 | capture_ts u64 |
/// frame_type u8 | priority u8 | frame_seq u32 | frag_index u16 |
/// frag_count u16 [| pts_offset u32]`. The `pts_offset` is there when the
/// `frame_type` byte has [`PTS_OFFSET_FLAG`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct MediaHeader {
    /// Packet sequence number, per session and per direction, wrapping.
    /// `ACK` and `NACK` refer to it. A retransmit keeps its `seq`.
    pub seq: u32,
    /// Media source within the session.
    pub feed_id: u8,
    /// Capture time in microseconds on the shared server clock (§4.8); the
    /// decode time when `pts_offset` is not 0.
    pub capture_ts: u64,
    pub frame_type: FrameType,
    /// Scheduler hint; higher means more important.
    pub priority: u8,
    /// Frame number, per feed, wrapping.
    pub frame_seq: u32,
    /// Fragment index, `0..frag_count`.
    pub frag_index: u16,
    /// Fragments in this frame, `1..=MAX_FRAG_COUNT`.
    pub frag_count: u16,
    /// Presentation time − `capture_ts` in µs, `0..=MAX_PTS_OFFSET_US`
    /// (SWIRL-174: B-frames, frames in decode order). 0 is not written:
    /// the 23-byte header of v1.
    pub pts_offset: u32,
}

impl MediaHeader {
    pub(crate) fn validate(&self) -> Result<(), Invalid> {
        if self.frag_count == 0 || self.frag_count > MAX_FRAG_COUNT {
            return Err(Invalid::FragmentCount(self.frag_count));
        }
        if self.frag_index >= self.frag_count {
            return Err(Invalid::FragmentIndex {
                index: self.frag_index,
                count: self.frag_count,
            });
        }
        if self.pts_offset > MAX_PTS_OFFSET_US {
            return Err(Invalid::PtsOffset(self.pts_offset));
        }
        Ok(())
    }

    /// [`MEDIA_HEADER_LEN`], plus [`PTS_OFFSET_LEN`] with a `pts_offset`.
    pub fn encoded_len(&self) -> usize {
        MEDIA_HEADER_LEN
            + if self.pts_offset != 0 {
                PTS_OFFSET_LEN
            } else {
                0
            }
    }

    pub(crate) fn write(&self, w: &mut Writer<'_>) {
        let flag = if self.pts_offset != 0 {
            PTS_OFFSET_FLAG
        } else {
            0
        };
        w.u32(self.seq);
        w.u8(self.feed_id);
        w.u64(self.capture_ts);
        w.u8(self.frame_type.as_u8() | flag);
        w.u8(self.priority);
        w.u32(self.frame_seq);
        w.u16(self.frag_index);
        w.u16(self.frag_count);
        if self.pts_offset != 0 {
            w.u32(self.pts_offset);
        }
    }

    pub(crate) fn read(r: &mut Reader<'_>) -> Result<Self, DecodeError> {
        let seq = r.u32()?;
        let feed_id = r.u8()?;
        let capture_ts = r.u64()?;
        let type_byte = r.u8()?;
        let mut h = Self {
            seq,
            feed_id,
            capture_ts,
            frame_type: FrameType::try_from(type_byte & !PTS_OFFSET_FLAG)?,
            priority: r.u8()?,
            frame_seq: r.u32()?,
            frag_index: r.u16()?,
            frag_count: r.u16()?,
            pts_offset: 0,
        };
        if type_byte & PTS_OFFSET_FLAG != 0 {
            h.pts_offset = r.u32()?;
            // One encoding per header: the flag means a non-zero offset.
            if h.pts_offset == 0 {
                return Err(Invalid::PtsOffset(0).into());
            }
        }
        h.validate()?;
        Ok(h)
    }
}

/// One media fragment: header plus a borrowed slice of elementary-stream
/// bytes (NAL units or audio frames).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MediaPacket<'a> {
    pub header: MediaHeader,
    pub payload: &'a [u8],
}

impl<'a> MediaPacket<'a> {
    pub(crate) fn validate(&self) -> Result<(), Invalid> {
        self.header.validate()?;
        if self.payload.is_empty() {
            return Err(Invalid::EmptyPayload);
        }
        if self.encoded_len() > MAX_BODY_LEN {
            return Err(Invalid::BodyTooLarge {
                len: self.encoded_len(),
                max: MAX_BODY_LEN,
            });
        }
        Ok(())
    }

    pub(crate) fn encoded_len(&self) -> usize {
        self.header.encoded_len() + self.payload.len()
    }

    pub(crate) fn write(&self, w: &mut Writer<'_>) {
        self.header.write(w);
        w.put(self.payload);
    }

    pub(crate) fn read(r: &mut Reader<'a>) -> Result<Self, DecodeError> {
        let header = MediaHeader::read(r)?;
        let p = Self {
            header,
            payload: r.rest(),
        };
        p.validate()?;
        Ok(p)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn golden_bytes() {
        let h = MediaHeader {
            seq: 0x0102_0304,
            feed_id: 0x05,
            capture_ts: 0x0607_0809_0A0B_0C0D,
            frame_type: FrameType::VideoKey,
            priority: 0x0E,
            frame_seq: 0x0F10_1112,
            frag_index: 0x0001,
            frag_count: 0x0002,
            pts_offset: 0,
        };
        let mut buf = [0u8; MEDIA_HEADER_LEN];
        h.write(&mut Writer::new(&mut buf));
        assert_eq!(
            buf,
            [
                1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 1, 14, 15, 16, 17, 18, 0, 1, 0, 2
            ]
        );
        assert_eq!(MediaHeader::read(&mut Reader::new(&buf)), Ok(h));
    }

    #[test]
    fn frame_types_round_trip_and_reject_unknown() {
        for t in FrameType::ALL {
            assert_eq!(FrameType::try_from(t.as_u8()), Ok(t));
        }
        for v in [0u8, 6, 0xFF] {
            assert_eq!(
                FrameType::try_from(v),
                Err(DecodeError::UnknownFrameType(v))
            );
        }
    }

    #[test]
    fn fragment_fields_are_checked() {
        let mut h = MediaHeader {
            seq: 0,
            feed_id: 0,
            capture_ts: 0,
            frame_type: FrameType::Audio,
            priority: 0,
            frame_seq: 0,
            frag_index: 0,
            frag_count: 1,
            pts_offset: 0,
        };
        assert!(h.validate().is_ok());
        h.frag_count = 0;
        assert_eq!(h.validate(), Err(Invalid::FragmentCount(0)));
        h.frag_count = MAX_FRAG_COUNT + 1;
        assert_eq!(
            h.validate(),
            Err(Invalid::FragmentCount(MAX_FRAG_COUNT + 1))
        );
        h.frag_count = 3;
        h.frag_index = 3;
        assert_eq!(
            h.validate(),
            Err(Invalid::FragmentIndex { index: 3, count: 3 })
        );
    }

    fn header(pts_offset: u32) -> MediaHeader {
        MediaHeader {
            seq: 0x0102_0304,
            feed_id: 0x05,
            capture_ts: 0x0607_0809_0A0B_0C0D,
            frame_type: FrameType::VideoDelta,
            priority: 0x0E,
            frame_seq: 0x0F10_1112,
            frag_index: 0x0001,
            frag_count: 0x0002,
            pts_offset,
        }
    }

    #[test]
    fn pts_offset_golden_bytes() {
        let h = header(0x0001_0203);
        assert_eq!(h.encoded_len(), MEDIA_HEADER_LEN + PTS_OFFSET_LEN);
        let mut buf = [0u8; MEDIA_HEADER_LEN + PTS_OFFSET_LEN];
        h.write(&mut Writer::new(&mut buf));
        assert_eq!(
            buf,
            [
                1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 0x82, 14, 15, 16, 17, 18, 0, 1, 0, 2, 0,
                1, 2, 3
            ]
        );
        assert_eq!(MediaHeader::read(&mut Reader::new(&buf)), Ok(h));
        // The first 23 bytes are v1's but for the flag, which a decoder
        // without it reads as an unknown frame type.
        let mut v1 = [0u8; MEDIA_HEADER_LEN];
        header(0).write(&mut Writer::new(&mut v1));
        assert_eq!(buf[..13], v1[..13]);
        assert_eq!(buf[14..23], v1[14..]);
        assert_eq!(
            FrameType::try_from(buf[13]),
            Err(DecodeError::UnknownFrameType(0x82))
        );
    }

    #[test]
    fn pts_offset_rules() {
        let mut buf = [0u8; MEDIA_HEADER_LEN + PTS_OFFSET_LEN];
        header(MAX_PTS_OFFSET_US).write(&mut Writer::new(&mut buf));
        assert!(MediaHeader::read(&mut Reader::new(&buf)).is_ok());
        // Over the maximum.
        buf[23..].copy_from_slice(&(MAX_PTS_OFFSET_US + 1).to_be_bytes());
        assert_eq!(
            MediaHeader::read(&mut Reader::new(&buf)),
            Err(Invalid::PtsOffset(MAX_PTS_OFFSET_US + 1).into())
        );
        // The flag with a zero offset: not the encoding of any header.
        buf[23..].copy_from_slice(&[0; 4]);
        assert_eq!(
            MediaHeader::read(&mut Reader::new(&buf)),
            Err(Invalid::PtsOffset(0).into())
        );
        // The flag without the field.
        assert!(MediaHeader::read(&mut Reader::new(&buf[..MEDIA_HEADER_LEN])).is_err());
        // The flag on reserved type 0.
        buf[13] = PTS_OFFSET_FLAG;
        buf[23..].copy_from_slice(&1u32.to_be_bytes());
        assert_eq!(
            MediaHeader::read(&mut Reader::new(&buf)),
            Err(DecodeError::UnknownFrameType(0))
        );
        assert_eq!(
            header(MAX_PTS_OFFSET_US + 1).validate(),
            Err(Invalid::PtsOffset(MAX_PTS_OFFSET_US + 1))
        );
    }

    #[test]
    fn pts_offset_takes_payload_room() {
        let payload = [7u8; crate::MAX_FRAGMENT_PAYLOAD];
        let p = MediaPacket {
            header: header(0),
            payload: &payload,
        };
        assert!(p.validate().is_ok());
        let p = MediaPacket {
            header: header(1),
            payload: &payload,
        };
        assert_eq!(
            p.validate(),
            Err(Invalid::BodyTooLarge {
                len: MAX_BODY_LEN + PTS_OFFSET_LEN,
                max: MAX_BODY_LEN
            })
        );
        let p = MediaPacket {
            header: header(1),
            payload: &payload[PTS_OFFSET_LEN..],
        };
        assert!(p.validate().is_ok());
    }
}
