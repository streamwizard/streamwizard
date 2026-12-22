// SPDX-License-Identifier: MIT
//! A whole datagram: clear header + body.

use std::ops::Range;

use crate::CLEAR_HEADER_LEN;
use crate::body::Body;
use crate::error::{DecodeError, EncodeError};
use crate::header::ClearHeader;
use crate::wire::Writer;

/// A packet. The packet type in the clear header comes from the body, so
/// the two cannot disagree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Packet<'a> {
    pub link_id: u8,
    pub session_id: u64,
    pub tx_counter: u64,
    pub body: Body<'a>,
}

/// Result of [`Packet::encode`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Encoded {
    /// Bytes written (clear header + plaintext body). Excludes the tag.
    pub len: usize,
    /// Where the body is in the buffer: the bytes the sealer encrypts in place.
    /// The clear header (the AAD) is `0..body.start`.
    pub body: Range<usize>,
}

impl<'a> Packet<'a> {
    pub fn header(&self) -> ClearHeader {
        ClearHeader {
            packet_type: self.body.packet_type(),
            link_id: self.link_id,
            session_id: self.session_id,
            tx_counter: self.tx_counter,
        }
    }

    /// Clear header + body length (without the AEAD tag).
    pub fn encoded_len(&self) -> usize {
        CLEAR_HEADER_LEN + self.body.encoded_len()
    }

    /// Writes the clear header and the plaintext body to the start of
    /// `buf`.
    ///
    /// The body is limited to `MAX_BODY_LEN`, so `TAG_LEN` bytes of room
    /// stay within `MAX_DATAGRAM` for the tag. This function does not
    /// require that room in `buf`; [`Sealer::seal`](crate::Sealer::seal) passes a
    /// buffer of at least `encoded_len() + TAG_LEN` bytes.
    pub fn encode(&self, buf: &mut [u8]) -> Result<Encoded, EncodeError> {
        self.body.validate()?;
        let len = self.encoded_len();
        if buf.len() < len {
            return Err(EncodeError::BufferTooSmall {
                needed: len,
                available: buf.len(),
            });
        }
        let (head, rest) = buf.split_at_mut(CLEAR_HEADER_LEN);
        self.header().write(&mut Writer::new(head));
        let body_len = self.body.encode(rest)?;
        Ok(Encoded {
            len,
            body: CLEAR_HEADER_LEN..CLEAR_HEADER_LEN + body_len,
        })
    }

    /// Decodes a plaintext datagram (no tag): clear header, then body.
    ///
    /// On the wire, [`Opener::open`](crate::Opener::open) does this instead:
    /// [`ClearHeader::decode`], open the body in place, then
    /// [`Packet::from_parts`].
    pub fn decode(datagram: &'a [u8]) -> Result<Self, DecodeError> {
        let header = ClearHeader::decode(datagram)?;
        let body = Body::decode(header.packet_type, &datagram[CLEAR_HEADER_LEN..])?;
        Ok(Self::from_parts(header, body))
    }

    /// Builds a packet from a decoded header and body.
    ///
    /// The body must have been decoded with `header.packet_type`, as
    /// [`Body::decode`] does; the header's type is otherwise ignored.
    pub fn from_parts(header: ClearHeader, body: Body<'a>) -> Self {
        debug_assert_eq!(header.packet_type, body.packet_type());
        Self {
            link_id: header.link_id,
            session_id: header.session_id,
            tx_counter: header.tx_counter,
            body,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::body::{Control, Probe};
    use crate::header::PacketType;
    use crate::{Invalid, MAX_BODY_LEN, MAX_DATAGRAM, TAG_LEN};

    #[test]
    fn encode_reports_body_range_and_aad() {
        let p = Packet {
            link_id: 3,
            session_id: 0xDEAD_BEEF,
            tx_counter: 77,
            body: Body::Probe(Probe {
                probe_id: 1,
                is_reply: false,
                send_ts: 2,
                echo_ts: 0,
            }),
        };
        let mut buf = [0u8; MAX_DATAGRAM];
        let enc = p.encode(&mut buf).unwrap();
        assert_eq!(enc.len, CLEAR_HEADER_LEN + 21);
        assert_eq!(enc.body, CLEAR_HEADER_LEN..CLEAR_HEADER_LEN + 21);
        assert_eq!(buf[..enc.body.start], p.header().to_bytes());
        assert_eq!(Packet::decode(&buf[..enc.len]), Ok(p));
    }

    #[test]
    fn largest_packet_leaves_room_for_tag() {
        let payload = vec![0u8; MAX_BODY_LEN - 2];
        let p = Packet {
            link_id: 0,
            session_id: 0,
            tx_counter: 0,
            body: Body::Control(Control {
                command: 0,
                payload: &payload,
            }),
        };
        let mut buf = [0u8; MAX_DATAGRAM];
        let enc = p.encode(&mut buf).unwrap();
        assert_eq!(enc.len + TAG_LEN, MAX_DATAGRAM);
    }

    #[test]
    fn errors() {
        let p = Packet {
            link_id: 0,
            session_id: 0,
            tx_counter: 0,
            body: Body::Control(Control {
                command: 0,
                payload: &[1, 2],
            }),
        };
        let mut small = [0u8; CLEAR_HEADER_LEN + 3];
        assert_eq!(
            p.encode(&mut small),
            Err(EncodeError::BufferTooSmall {
                needed: CLEAR_HEADER_LEN + 4,
                available: CLEAR_HEADER_LEN + 3
            })
        );
        let mut dg = vec![0u8; CLEAR_HEADER_LEN + MAX_BODY_LEN + 1];
        let mut hdr = p.header();
        hdr.packet_type = PacketType::Control;
        dg[..CLEAR_HEADER_LEN].copy_from_slice(&hdr.to_bytes());
        assert!(matches!(
            Packet::decode(&dg),
            Err(DecodeError::Invalid(Invalid::BodyTooLarge { .. }))
        ));
    }
}
