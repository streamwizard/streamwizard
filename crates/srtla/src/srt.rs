//! The few SRT header fields the SRTLA receiver reads.
//!
//! SRT header (16 bytes, big endian), from the SRT draft
//! (draft-sharabayko-srt):
//!
//! ```text
//! data:    |0| seq (31)            | PP(2) O(1) KK(2) R(1) msgno(26) | ts | dst id |
//! control: |1| type (15) | subtype | type-specific                   | ts | dst id |
//! ```

/// Length of every SRT header, data or control.
pub const HEADER_LEN: usize = 16;

/// SRT sequence numbers are 31 bits and wrap.
pub const SEQ_MASK: u32 = 0x7FFF_FFFF;

/// The R flag in the second word of a data packet: set on retransmissions.
const RETRANSMIT_FLAG: u32 = 0x0400_0000;

fn word(buf: &[u8], i: usize) -> Option<u32> {
    let b = buf.get(i * 4..i * 4 + 4)?;
    Some(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
}

/// True for an SRT data packet (first bit 0, full header present).
pub fn is_data(buf: &[u8]) -> bool {
    buf.len() >= HEADER_LEN && buf[0] & 0x80 == 0
}

/// Sequence number of an SRT data packet, `None` for anything else.
pub fn data_seq(buf: &[u8]) -> Option<u32> {
    is_data(buf).then(|| word(buf, 0).map(|w| w & SEQ_MASK))?
}

/// True for a data packet with the retransmission (R) flag set.
pub fn is_retransmit(buf: &[u8]) -> bool {
    is_data(buf) && word(buf, 1).is_some_and(|w| w & RETRANSMIT_FLAG != 0)
}

/// The 15-bit control type of a control packet (SRT or SRTLA), `None` for
/// data. Needs only the first two bytes: some SRTLA messages are 2 bytes.
pub fn control_type(buf: &[u8]) -> Option<u16> {
    let b = buf.get(..2)?;
    (b[0] & 0x80 != 0).then(|| u16::from_be_bytes([b[0], b[1]]) & 0x7FFF)
}

/// Signed distance `b - a` on the 31-bit sequence circle.
pub fn seq_diff(a: u32, b: u32) -> i32 {
    // Shift into the top 31 bits so the i32 wrap matches the 31-bit wrap.
    ((b.wrapping_sub(a) << 1) as i32) >> 1
}

/// `a` comes before `b` on the sequence circle.
pub fn seq_lt(a: u32, b: u32) -> bool {
    seq_diff(a, b) > 0
}

#[cfg(test)]
mod tests;
