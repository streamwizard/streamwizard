// SPDX-License-Identifier: MIT
//! Property tests of the region ping echo classifier (SWIRL-314, §4.4):
//! no datagram is both an echo request and a session packet, only an exact
//! request is one, and a reply is never longer than its request nor itself
//! a request.

use proptest::collection::vec;
use proptest::prelude::*;
use protocol::*;

fn request(nonce: [u8; 8]) -> Vec<u8> {
    let mut r = ECHO_REQUEST_MAGIC.to_vec();
    r.extend_from_slice(&nonce);
    r
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(20_000))]

    #[test]
    fn arbitrary_bytes_are_never_both(data in vec(any::<u8>(), 0..=MAX_DATAGRAM + 8)) {
        let echo = echo_request(&data);
        if echo.is_some() {
            prop_assert_eq!(data.len(), ECHO_LEN);
            prop_assert!(ClearHeader::decode(&data).is_err());
            prop_assert!(Packet::decode(&data).is_err());
        }
        if ClearHeader::decode(&data).is_ok() {
            prop_assert!(echo.is_none());
        }
    }

    // Starts with the magic so the length and nonce paths are reached.
    #[test]
    fn magic_prefixed_bytes(tail in vec(any::<u8>(), 0..64), cut in 0usize..ECHO_LEN) {
        let mut data = ECHO_REQUEST_MAGIC.to_vec();
        data.extend_from_slice(&tail);
        let echo = echo_request(&data);
        prop_assert_eq!(echo.is_some(), data.len() == ECHO_LEN);
        prop_assert!(echo_request(&data[..cut.min(data.len())]).is_none());
        if let Some(nonce) = echo {
            prop_assert_eq!(&nonce[..], &data[8..]);
        }
    }

    #[test]
    fn reply_is_no_larger_and_no_request(nonce in any::<[u8; 8]>(), flip in 0usize..8, bit in 0u8..8) {
        let req = request(nonce);
        let reply = echo_reply(echo_request(&req).unwrap());
        prop_assert!(reply.len() <= req.len());
        prop_assert_eq!(&reply[8..], &nonce[..]);
        prop_assert!(echo_request(&reply).is_none());
        prop_assert!(ClearHeader::decode(&reply).is_err());
        // Any change to the magic makes it no request.
        let mut bad = req.clone();
        bad[flip] ^= 1 << bit;
        prop_assert!(echo_request(&bad).is_none());
    }

    // A real session packet's header is never an echo request.
    #[test]
    fn session_packets_are_never_echoes(id in 1u64.., tx in any::<u64>(), len in CLEAR_HEADER_LEN..=MAX_DATAGRAM) {
        let mut data = vec![0u8; len];
        data[0] = PROTOCOL_VERSION;
        data[1] = 2; // DATA
        data[4..12].copy_from_slice(&id.to_be_bytes());
        data[12..20].copy_from_slice(&tx.to_be_bytes());
        prop_assert!(ClearHeader::decode(&data).is_ok());
        prop_assert!(echo_request(&data).is_none());
    }
}
