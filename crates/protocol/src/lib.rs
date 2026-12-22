// SPDX-License-Identifier: MIT
//! StreamWizard Live wire protocol: packet format, encode/decode,
//! fragmentation and reassembly, AEAD and replay protection, and
//! reliability (retransmits and playout within the latency budget).
//!
//! See `docs/live/architecture/04-protocol-core.md` §4.3 (crypto) and §4.4 (wire
//! layout), and `docs/live/architecture/04-reliability.md` §4.5. In
//! short, every datagram is:
//!
//! ```text
//! | clear header (20 B, AAD) | body (encrypted) | tag (16 B) |
//! ```
//!
//! [`SessionKeys::derive`] turns the session secret into a [`Sealer`] and
//! an [`Opener`]. [`Sealer::seal`] encodes a [`Packet`] with the next
//! transmit counter, encrypts the body in place and appends the tag.
//! [`Opener::open`] checks the clear header, session and replay window,
//! verifies and decrypts in place and decodes the body.
//!
//! [`Sender`] and [`Receiver`] (module [`reliability`]) add NACK
//! retransmits, cumulative ACKs, a jitter buffer and RTT probes on top,
//! sans-IO: the caller passes in time and does the I/O.
//!
//! Module [`plugin`] has the `CONTROL` commands of a plugin connection
//! (feed subscriptions, feed state, keyframe requests and clock mappings,
//! §4.4, §11.2);
//! plugin connections derive their keys with [`Role::PluginClient`] /
//! [`Role::PluginServer`].
//!
//! [`Packet::encode`] and [`Packet::decode`] are the plaintext codec
//! underneath; on the wire every packet goes through the sealer and opener.
//!
//! All integers are big-endian. Decoding never panics: unknown versions,
//! unknown types and truncated, oversized or inconsistent fields return a
//! [`DecodeError`].

mod body;
mod crypto;
mod echo;
mod error;
mod fec;
mod frag;
mod header;
mod media;
mod packet;
pub mod plugin;
pub mod reliability;
mod replay;
mod wire;

pub use body::{
    Ack, Body, CMD_GONE, CMD_LATENCY_RESET, CMD_PRIVACY, CMD_SESSION_END, ClientVersion, Control,
    Feedback, LinkHello, LinkKind, LinkStats, Metadata, Nack, PrivacyCmd, Probe, SeqRange,
    metadata_kind,
};
pub use crypto::{Opener, Role, SESSION_SECRET_LEN, Sealed, Sealer, SessionKeys};
pub use echo::{
    ECHO_FIRST_BYTE, ECHO_LEN, ECHO_REPLY_MAGIC, ECHO_REQUEST_MAGIC, echo_reply, echo_request,
};
pub use error::{
    ConfigError, DecodeError, EncodeError, FragmentError, Invalid, OpenError, SealError,
};
pub use fec::{
    FEC_FALLBACK_PCT, FEC_FRAGMENT_PAYLOAD, FEC_MAX_PROTECTED_BODY, FEC_REPAIR_HEADER_LEN,
    FecBlock, FecRepair, MAX_FEC_BLOCK, MAX_FEC_PARITY, fec_effective_pct, fec_encode,
    fec_encode_frame, fec_fragment_size, fec_parity_count,
};
pub use frag::{
    DropReason, EvictedFrame, Fragments, Frame, FrameInfo, PushOutcome, Reassembler,
    ReassemblerConfig, ReassemblerStats, fragment, fragment_with_size,
};
pub use header::{ClearHeader, PacketType};
pub use media::{
    FrameType, MAX_PTS_OFFSET_US, MediaHeader, MediaPacket, PTS_OFFSET_FLAG, PTS_OFFSET_LEN,
};
pub use packet::{Encoded, Packet};
pub use plugin::{
    Assembled, CAP_PTS_OFFSET, CMD_CLOCK_MAP, CMD_FEED_STATE, CMD_KEYFRAME_REQUEST,
    CMD_SUBSCRIBE_SET, ClockMap, ClockMapEntry, FeedState, HEARTBEAT_PROBE_BIT, KeyframeRequest,
    MAX_CLOCK_MAP_ENTRIES, MAX_CONTROL_PAYLOAD, MAX_OUTPUT_KEY_LEN, MAX_SUBSCRIBE_PARTS,
    MAX_SUBSCRIPTIONS, OutputKey, SlotState, SlotStatus, SubscribeAssembler, SubscribePart,
    SubscribeSet, Subscription,
};
pub use reliability::{
    ClockEstimate, ClockHealth, ClockQueueing, ClockSync, ClockSyncStats, FecRxStats, ProbeSample,
    Receiver, ReceiverEvent, ReceiverStats, ReliabilityConfig, Sender, SenderStats,
};
pub use replay::REPLAY_WINDOW;

/// Wire protocol version, the first byte of every session datagram (never
/// [`ECHO_FIRST_BYTE`], which starts the region ping echo).
pub const PROTOCOL_VERSION: u8 = 1;

/// Maximum UDP payload per datagram, including clear header and AEAD tag.
///
/// Starting value (§4.4); the final value comes from measurements on real
/// carrier networks (SWIRL-24).
pub const MAX_DATAGRAM: usize = 1200;

/// Length of the clear header in bytes.
pub const CLEAR_HEADER_LEN: usize = 20;

/// Length of the AEAD tag appended after the body (ChaCha20-Poly1305).
pub const TAG_LEN: usize = 16;

/// Maximum body length (plaintext), so that header + body + tag fit in
/// [`MAX_DATAGRAM`].
pub const MAX_BODY_LEN: usize = MAX_DATAGRAM - CLEAR_HEADER_LEN - TAG_LEN;

/// Length of the inner media header of `DATA` and `RETURN_DATA` (without
/// the optional `pts_offset`, [`PTS_OFFSET_LEN`] more).
pub const MEDIA_HEADER_LEN: usize = 23;

/// Maximum media bytes per fragment (one `DATA` / `RETURN_DATA` datagram).
/// A fragment with a `pts_offset` carries [`PTS_OFFSET_LEN`] bytes less.
pub const MAX_FRAGMENT_PAYLOAD: usize = MAX_BODY_LEN - MEDIA_HEADER_LEN;

/// Maximum size of one encoded frame (sum of its fragments).
pub const MAX_FRAME_SIZE: usize = 4 * 1024 * 1024;

/// Maximum `frag_count`: enough fragments for a [`MAX_FRAME_SIZE`] frame at
/// [`MAX_FRAGMENT_PAYLOAD`] bytes per fragment.
pub const MAX_FRAG_COUNT: u16 = MAX_FRAME_SIZE.div_ceil(MAX_FRAGMENT_PAYLOAD) as u16;

/// Maximum SACK ranges in one `ACK`.
pub const MAX_ACK_RANGES: usize = 32;

/// Maximum ranges in one `NACK`.
pub const MAX_NACK_RANGES: usize = 64;

/// Maximum per-link stats entries in one `FEEDBACK`.
pub const MAX_FEEDBACK_LINKS: usize = 16;

const _: () = assert!(MAX_FRAME_SIZE.div_ceil(MAX_FRAGMENT_PAYLOAD) <= u16::MAX as usize);
const _: () = assert!(MAX_BODY_LEN > MEDIA_HEADER_LEN);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_version_is_one() {
        assert_eq!(PROTOCOL_VERSION, 1);
    }

    #[test]
    fn datagram_budget() {
        assert_eq!(MAX_BODY_LEN, 1164);
        assert_eq!(MAX_FRAGMENT_PAYLOAD, 1141);
        assert_eq!(MAX_FRAG_COUNT, 3676);
        assert_eq!(CLEAR_HEADER_LEN + MAX_BODY_LEN + TAG_LEN, MAX_DATAGRAM);
    }
}
