// SPDX-License-Identifier: MIT
//! Region ping echo (SWIRL-314, §4.4): the one unauthenticated datagram
//! the live UDP port answers. The app sends it to each region's ping
//! target and picks the region with the lowest round trip.
//!
//! ```text
//! request: | ECHO_REQUEST_MAGIC (8 B) | nonce (8 B) |
//! reply:   | ECHO_REPLY_MAGIC (8 B)   | nonce (8 B) |
//! ```
//!
//! Both start with [`ECHO_FIRST_BYTE`], which is never a protocol version,
//! so a session decoder rejects them and an echo is never a session
//! packet. A reply is not a request, so two echo servers cannot be made to
//! answer each other forever. The reply is exactly as long as the request
//! (no amplification).

/// Length of an echo request and of its reply.
pub const ECHO_LEN: usize = 16;

/// First byte of every echo datagram: reserved, never a
/// [`PROTOCOL_VERSION`](crate::PROTOCOL_VERSION).
pub const ECHO_FIRST_BYTE: u8 = 0xFF;

/// Start of an echo request.
pub const ECHO_REQUEST_MAGIC: [u8; 8] = *b"\xFFSWLPING";

/// Start of an echo reply.
pub const ECHO_REPLY_MAGIC: [u8; 8] = *b"\xFFSWLPONG";

/// The nonce of an echo request, or `None` when `datagram` is not exactly
/// one (any other length or magic).
pub fn echo_request(datagram: &[u8]) -> Option<[u8; 8]> {
    if datagram.len() != ECHO_LEN || datagram[..8] != ECHO_REQUEST_MAGIC {
        return None;
    }
    datagram[8..].try_into().ok()
}

/// The reply to a request that carried `nonce`.
pub fn echo_reply(nonce: [u8; 8]) -> [u8; ECHO_LEN] {
    let mut out = [0; ECHO_LEN];
    out[..8].copy_from_slice(&ECHO_REPLY_MAGIC);
    out[8..].copy_from_slice(&nonce);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_and_reply() {
        let mut req = ECHO_REQUEST_MAGIC.to_vec();
        req.extend_from_slice(&[1, 2, 3, 4, 5, 6, 7, 8]);
        let nonce = echo_request(&req).unwrap();
        let reply = echo_reply(nonce);
        assert_eq!(reply.len(), req.len());
        assert_eq!(&reply[..8], &ECHO_REPLY_MAGIC);
        assert_eq!(&reply[8..], &req[8..]);
        assert_eq!(echo_request(&reply), None);
        assert_eq!(echo_request(&req[..15]), None);
        req.push(0);
        assert_eq!(echo_request(&req), None);
        assert_eq!(echo_request(&[]), None);
        assert_eq!(ECHO_REQUEST_MAGIC[0], ECHO_FIRST_BYTE);
        assert_eq!(ECHO_REPLY_MAGIC[0], ECHO_FIRST_BYTE);
        assert_ne!(ECHO_FIRST_BYTE, crate::PROTOCOL_VERSION);
    }
}
