// SPDX-License-Identifier: MIT
//! Clear header: the 20 bytes in front of every datagram.

use crate::error::DecodeError;
use crate::wire::{Reader, Writer};
use crate::{CLEAR_HEADER_LEN, PROTOCOL_VERSION};

/// Packet type, byte 1 of the clear header. 0 is reserved (never valid).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum PacketType {
    LinkHello = 1,
    Data = 2,
    Ack = 3,
    Nack = 4,
    Probe = 5,
    Feedback = 6,
    Metadata = 7,
    Control = 8,
    ReturnData = 9,
    /// FEC repair shard (phone to server, §4.5).
    FecRepair = 10,
}

impl PacketType {
    /// Every packet type, in wire order.
    pub const ALL: [PacketType; 10] = [
        PacketType::LinkHello,
        PacketType::Data,
        PacketType::Ack,
        PacketType::Nack,
        PacketType::Probe,
        PacketType::Feedback,
        PacketType::Metadata,
        PacketType::Control,
        PacketType::ReturnData,
        PacketType::FecRepair,
    ];

    pub fn as_u8(self) -> u8 {
        self as u8
    }
}

impl TryFrom<u8> for PacketType {
    type Error = DecodeError;

    fn try_from(v: u8) -> Result<Self, DecodeError> {
        Ok(match v {
            1 => PacketType::LinkHello,
            2 => PacketType::Data,
            3 => PacketType::Ack,
            4 => PacketType::Nack,
            5 => PacketType::Probe,
            6 => PacketType::Feedback,
            7 => PacketType::Metadata,
            8 => PacketType::Control,
            9 => PacketType::ReturnData,
            10 => PacketType::FecRepair,
            _ => return Err(DecodeError::UnknownPacketType(v)),
        })
    }
}

/// The clear (unencrypted, authenticated) header.
///
/// Layout, big-endian: `version u8 | type u8 | link_id u8 | flags u8 |
/// session_id u64 | tx_counter u64`.
///
/// v1 defines no flag bits. The encoder writes 0; the decoder ignores the
/// flags byte. Because of that, the AEAD layer must use the header bytes
/// exactly as received (`&datagram[..CLEAR_HEADER_LEN]`) as AAD on receive,
/// not [`ClearHeader::to_bytes`] of the decoded header.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ClearHeader {
    pub packet_type: PacketType,
    pub link_id: u8,
    pub session_id: u64,
    /// Per-direction transmit counter; the AEAD nonce. Unique
    /// per transmission, including retransmits and duplicate sends.
    pub tx_counter: u64,
}

impl ClearHeader {
    /// The exact encoded header bytes: the AEAD AAD on send.
    pub fn to_bytes(&self) -> [u8; CLEAR_HEADER_LEN] {
        let mut out = [0u8; CLEAR_HEADER_LEN];
        self.write(&mut Writer::new(&mut out));
        out
    }

    pub(crate) fn write(&self, w: &mut Writer<'_>) {
        w.u8(PROTOCOL_VERSION);
        w.u8(self.packet_type.as_u8());
        w.u8(self.link_id);
        w.u8(0); // flags: none defined in v1
        w.u64(self.session_id);
        w.u64(self.tx_counter);
    }

    /// Decodes the clear header from the first [`CLEAR_HEADER_LEN`] bytes
    /// of `datagram`. Bytes after the header are not inspected.
    ///
    /// The version byte is checked first, so a datagram from a newer
    /// protocol version reports `UnsupportedVersion` even if its header
    /// has a different length.
    pub fn decode(datagram: &[u8]) -> Result<Self, DecodeError> {
        let mut r = Reader::new(datagram);
        let version = r.u8()?;
        if version != PROTOCOL_VERSION {
            return Err(DecodeError::UnsupportedVersion(version));
        }
        if datagram.len() < CLEAR_HEADER_LEN {
            return Err(DecodeError::Truncated {
                needed: CLEAR_HEADER_LEN,
                available: datagram.len(),
            });
        }
        let packet_type = PacketType::try_from(r.u8()?)?;
        let link_id = r.u8()?;
        let _flags = r.u8()?; // ignored in v1
        let session_id = r.u64()?;
        let tx_counter = r.u64()?;
        Ok(Self {
            packet_type,
            link_id,
            session_id,
            tx_counter,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> ClearHeader {
        ClearHeader {
            packet_type: PacketType::Data,
            link_id: 0x07,
            session_id: 0x0102_0304_0506_0708,
            tx_counter: 0x1112_1314_1516_1718,
        }
    }

    #[test]
    fn golden_bytes() {
        let bytes = sample().to_bytes();
        assert_eq!(
            bytes,
            [
                0x01, // version
                0x02, // type DATA
                0x07, // link_id
                0x00, // flags
                0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, // session_id
                0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, // tx_counter
            ]
        );
        assert_eq!(ClearHeader::decode(&bytes), Ok(sample()));
    }

    #[test]
    fn every_type_round_trips() {
        for t in PacketType::ALL {
            let h = ClearHeader {
                packet_type: t,
                ..sample()
            };
            assert_eq!(ClearHeader::decode(&h.to_bytes()), Ok(h));
            assert_eq!(PacketType::try_from(t.as_u8()), Ok(t));
        }
    }

    #[test]
    fn unknown_flag_bits_are_ignored() {
        let mut bytes = sample().to_bytes();
        bytes[3] = 0xFF;
        assert_eq!(ClearHeader::decode(&bytes), Ok(sample()));
    }

    #[test]
    fn rejects_unknown_version_and_type() {
        let mut bytes = sample().to_bytes();
        for v in [0u8, 2, 0xFF] {
            bytes[0] = v;
            assert_eq!(
                ClearHeader::decode(&bytes),
                Err(DecodeError::UnsupportedVersion(v))
            );
        }
        bytes[0] = PROTOCOL_VERSION;
        for t in [0u8, 11, 0xFF] {
            bytes[1] = t;
            assert_eq!(
                ClearHeader::decode(&bytes),
                Err(DecodeError::UnknownPacketType(t))
            );
        }
    }

    #[test]
    fn truncated_at_every_length() {
        let bytes = sample().to_bytes();
        for len in 0..CLEAR_HEADER_LEN {
            assert!(
                matches!(
                    ClearHeader::decode(&bytes[..len]),
                    Err(DecodeError::Truncated { .. })
                ),
                "len {len}"
            );
        }
    }
}
