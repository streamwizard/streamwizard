//! SRTLA message parsing and building (SWIRL-467).
//!
//! Layouts from research note `srtla-wire-notes` (B1 to B3). Every
//! SRTLA message is an SRT control packet with a type of `0x1000` and up.
//! Each message has an exact length; a packet of the wrong length is not
//! that message and is ignored.

use std::fmt;

use crate::srt;

pub const TYPE_KEEPALIVE: u16 = 0x1000;
pub const TYPE_ACK: u16 = 0x1100;
pub const TYPE_REG1: u16 = 0x1200;
pub const TYPE_REG2: u16 = 0x1201;
pub const TYPE_REG3: u16 = 0x1202;
pub const TYPE_REG_ERR: u16 = 0x1210;
pub const TYPE_REG_NGP: u16 = 0x1211;
pub const TYPE_REG_NAK: u16 = 0x1212;

/// Length of the group id in REG1 and REG2.
pub const ID_LEN: usize = 256;
/// The sender's half of the id; the receiver fills the rest (B1).
pub const HALF_ID_LEN: usize = 128;
/// REG1 and REG2: type + id.
pub const REG_LEN: usize = 2 + ID_LEN;
/// SRTLA ACK: type, 2 zero bytes, 10 sequence numbers (B3).
pub const ACK_LEN: usize = 44;
/// Sequence numbers in one SRTLA ACK.
pub const ACK_SEQS: usize = 10;
/// Largest datagram the receiver accepts (design §4.7 rule 9).
pub const MAX_DATAGRAM: usize = 1500;

/// SRTLA types start here; SRT's own control types are 0 to 8 and 0x7FFF.
const SRTLA_TYPE_MIN: u16 = 0x1000;
const SRT_USER_TYPE: u16 = 0x7FFF;

/// The 256-byte group id. It is secret and never logged: its
/// `Debug` never shows the bytes (design §4.8).
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct GroupId(pub [u8; ID_LEN]);

impl fmt::Debug for GroupId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("GroupId(..)")
    }
}

/// One SRTLA message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Message {
    /// Type and any payload; the receiver echoes the whole packet (B2).
    /// Encodes as the 2-byte type only.
    Keepalive,
    Ack([u32; ACK_SEQS]),
    Reg1(GroupId),
    Reg2(GroupId),
    Reg3,
    RegErr,
    RegNgp,
    RegNak,
}

/// What a datagram on the public port is.
#[derive(Debug, Clone, PartialEq, Eq)]
// Lives on the stack for one packet; boxing the id would allocate per REG.
#[allow(clippy::large_enum_variant)]
pub enum Datagram {
    Srtla(Message),
    SrtData,
    SrtControl,
    /// Too short, too long, an SRTLA type with the wrong length, or an
    /// unknown type in the SRTLA range.
    Garbage,
}

impl Message {
    /// Parses an SRTLA message; `None` for anything else, including an
    /// SRTLA type with the wrong length.
    pub fn parse(buf: &[u8]) -> Option<Message> {
        let t = srt::control_type(buf)?;
        let len = buf.len();
        Some(match t {
            TYPE_KEEPALIVE => Message::Keepalive,
            TYPE_ACK if len == ACK_LEN => {
                let mut seqs = [0; ACK_SEQS];
                for (i, s) in seqs.iter_mut().enumerate() {
                    let b = &buf[4 + i * 4..8 + i * 4];
                    *s = u32::from_be_bytes([b[0], b[1], b[2], b[3]]);
                }
                Message::Ack(seqs)
            }
            TYPE_REG1 | TYPE_REG2 if len == REG_LEN => {
                let mut id = [0; ID_LEN];
                id.copy_from_slice(&buf[2..]);
                if t == TYPE_REG1 {
                    Message::Reg1(GroupId(id))
                } else {
                    Message::Reg2(GroupId(id))
                }
            }
            TYPE_REG3 if len == 2 => Message::Reg3,
            TYPE_REG_ERR if len == 2 => Message::RegErr,
            TYPE_REG_NGP if len == 2 => Message::RegNgp,
            TYPE_REG_NAK if len == 2 => Message::RegNak,
            _ => return None,
        })
    }

    fn type_bytes(&self) -> [u8; 2] {
        let t = match self {
            Message::Keepalive => TYPE_KEEPALIVE,
            Message::Ack(_) => TYPE_ACK,
            Message::Reg1(_) => TYPE_REG1,
            Message::Reg2(_) => TYPE_REG2,
            Message::Reg3 => TYPE_REG3,
            Message::RegErr => TYPE_REG_ERR,
            Message::RegNgp => TYPE_REG_NGP,
            Message::RegNak => TYPE_REG_NAK,
        };
        (t | 0x8000).to_be_bytes()
    }

    /// The bytes on the wire.
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Message::Ack(seqs) => encode_ack(seqs).to_vec(),
            Message::Reg1(id) | Message::Reg2(id) => {
                let mut v = Vec::with_capacity(REG_LEN);
                v.extend(self.type_bytes());
                v.extend(id.0);
                v
            }
            _ => self.type_bytes().to_vec(),
        }
    }
}

/// The 44-byte SRTLA ACK for 10 sequence numbers (B3).
pub fn encode_ack(seqs: &[u32; ACK_SEQS]) -> [u8; ACK_LEN] {
    let mut out = [0; ACK_LEN];
    out[..2].copy_from_slice(&(TYPE_ACK | 0x8000).to_be_bytes());
    for (i, s) in seqs.iter().enumerate() {
        out[4 + i * 4..8 + i * 4].copy_from_slice(&s.to_be_bytes());
    }
    out
}

/// Sorts any datagram into SRTLA message, SRT data, SRT control or garbage.
pub fn classify(buf: &[u8]) -> Datagram {
    if buf.len() > MAX_DATAGRAM {
        return Datagram::Garbage;
    }
    if let Some(m) = Message::parse(buf) {
        return Datagram::Srtla(m);
    }
    match srt::control_type(buf) {
        Some(t) if t >= SRTLA_TYPE_MIN && t != SRT_USER_TYPE => Datagram::Garbage,
        _ if buf.len() < srt::HEADER_LEN => Datagram::Garbage,
        Some(_) => Datagram::SrtControl,
        None => Datagram::SrtData,
    }
}

#[cfg(test)]
mod tests;
