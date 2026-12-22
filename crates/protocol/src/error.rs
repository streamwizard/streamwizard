// SPDX-License-Identifier: MIT
//! Error types.

use thiserror::Error;

/// A field value that breaks a protocol invariant. Shared by encode and
/// decode, so the encoder never writes what the decoder would reject.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum Invalid {
    #[error("body of {len} bytes exceeds the maximum of {max}")]
    BodyTooLarge { len: usize, max: usize },
    #[error("fragment count {0} is outside 1..=MAX_FRAG_COUNT")]
    FragmentCount(u16),
    #[error("fragment index {index} is not below fragment count {count}")]
    FragmentIndex { index: u16, count: u16 },
    #[error("media payload is empty")]
    EmptyPayload,
    #[error("pts_offset {0} with its flag is outside 1..=MAX_PTS_OFFSET_US")]
    PtsOffset(u32),
    #[error("{count} ranges exceed the maximum of {max}")]
    TooManyRanges { count: usize, max: usize },
    #[error("NACK without ranges")]
    NoRanges,
    #[error("sequence range with count 0")]
    EmptyRange,
    #[error("ACK ranges must be ascending, separated by gaps and above next_expected")]
    AckRangeOrder,
    #[error("{count} link stats exceed the maximum of {max}")]
    TooManyLinks { count: usize, max: usize },
    #[error("loss {0} exceeds 10000 (100.00 %)")]
    LossOutOfRange(u16),
    #[error("subscription set version 0 is reserved")]
    SubscribeVersionZero,
    #[error("{count} subscriptions exceed the maximum of {max}")]
    TooManySubscriptions { count: usize, max: usize },
    #[error("slots must be strictly ascending")]
    SlotOrder,
    /// Carries the length only, never key bytes.
    #[error("output key of {0} bytes is outside 1..=MAX_OUTPUT_KEY_LEN")]
    OutputKeyLength(usize),
    /// Carries no key bytes.
    #[error("output key must be printable ASCII without spaces")]
    OutputKeyCharset,
    #[error("subscription part count {0} is outside 1..=MAX_SUBSCRIBE_PARTS")]
    SubscribePartCount(u8),
    #[error("subscription part index {index} is not below part count {count}")]
    SubscribePartIndex { index: u8, count: u8 },
    #[error("part of a multi-part subscription set without entries")]
    EmptySubscribePart,
    #[error("subscription parts of one version disagree")]
    SubscribePartMismatch,
    #[error("a SUBSCRIBE_SET caps byte of 0 (none is written as no byte)")]
    SubscribeCapsZero,
    #[error("keyframe request without slots")]
    NoSlots,
    #[error("clock map without entries")]
    EmptyClockMap,
    #[error("{count} clock map entries exceed the maximum of {max}")]
    TooManyClockMapEntries { count: usize, max: usize },
    #[error("FEC block count {0} is outside 1..=MAX_FEC_BLOCK")]
    FecCount(u16),
    #[error("FEC parity count {0} is outside 1..=MAX_FEC_PARITY")]
    FecParityCount(u8),
    #[error("FEC repair index {index} is not below parity count {count}")]
    FecIndex { index: u8, count: u8 },
    #[error("FEC shard length {0} is not even and at least 2")]
    FecShardLen(usize),
    #[error("FEC protected body of {0} bytes is outside 1..=FEC_MAX_PROTECTED_BODY")]
    FecProtectedLen(usize),
    #[error("FEC parity {0} % exceeds 100")]
    FecParityPct(u8),
}

/// Decoding failed. Decoding never panics; every malformed input maps here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum DecodeError {
    #[error("truncated: needed {needed} bytes, {available} available")]
    Truncated { needed: usize, available: usize },
    #[error("unsupported protocol version {0}")]
    UnsupportedVersion(u8),
    #[error("unknown packet type {0}")]
    UnknownPacketType(u8),
    #[error("unknown frame type {0}")]
    UnknownFrameType(u8),
    #[error("unknown link kind {0}")]
    UnknownLinkKind(u8),
    #[error("invalid boolean byte {0}")]
    InvalidBool(u8),
    #[error("{0} trailing bytes after the body")]
    TrailingBytes(usize),
    #[error("unknown slot state {0}")]
    UnknownSlotState(u8),
    /// A `CONTROL` payload was decoded as a command it is not.
    #[error("unexpected control command {0:#06x}")]
    UnexpectedCommand(u16),
    /// A `CLOCK_MAP` entry has flag bits set that are not defined.
    #[error("unknown clock map flags {0:#04x}")]
    UnknownClockMapFlags(u8),
    /// A `CLOCK_MAP` entry has a non-zero `clock_offset` without the
    /// `clock_synced` flag.
    #[error("clock map clock_offset is set without clock_synced")]
    ClockOffsetWithoutSync,
    #[error("unknown FEC scheme {0}")]
    UnknownFecScheme(u8),
    #[error("unknown FEC flags {0:#04x}")]
    UnknownFecFlags(u8),
    #[error(transparent)]
    Invalid(#[from] Invalid),
}

/// Encoding failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum EncodeError {
    #[error("buffer too small: needed {needed} bytes, {available} available")]
    BufferTooSmall { needed: usize, available: usize },
    #[error(transparent)]
    Invalid(#[from] Invalid),
}

/// Splitting a frame into fragments failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum FragmentError {
    #[error("frame is empty")]
    EmptyFrame,
    #[error("frame of {len} bytes exceeds the maximum of {max}")]
    FrameTooLarge { len: usize, max: usize },
    #[error(
        "fragment size {0} is outside 1..=MAX_FRAGMENT_PAYLOAD (less PTS_OFFSET_LEN with a pts_offset)"
    )]
    InvalidFragmentSize(usize),
    #[error("frame needs {0} fragments, more than MAX_FRAG_COUNT")]
    TooManyFragments(usize),
}

/// Sealing a packet failed. Errors carry no key or plaintext material.
///
/// Encoding is checked before a counter is taken, so an `Encode` error
/// never consumes a counter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum SealError {
    /// The transmit counter reached its end. Counters are never reused, so
    /// this direction can send no more packets: start a new session.
    #[error("transmit counter exhausted; a new session is needed")]
    CounterExhausted,
    /// The packet is invalid or the buffer cannot hold header, body and
    /// tag (`BufferTooSmall` reports the full sealed length).
    #[error(transparent)]
    Encode(#[from] EncodeError),
}

/// Opening a datagram failed. Errors carry no key or plaintext material.
///
/// Checks run in this order: `Malformed` (header), `WrongSession`,
/// `Malformed` (length), `TooOld` / `Replayed`, `AuthFailed`, then
/// `Decode`. Everything before `AuthFailed` is decided without crypto on
/// unauthenticated bytes; `Decode` happens only for authentic packets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum OpenError {
    /// The clear header does not decode, or the datagram is too short for
    /// header and tag or too long for the largest body.
    #[error("malformed datagram: {0}")]
    Malformed(DecodeError),
    /// The session_id in the header is not this opener's session.
    #[error("datagram for another session")]
    WrongSession,
    /// The counter is below the replay window.
    #[error("counter older than the replay window")]
    TooOld,
    /// The counter was already accepted.
    #[error("counter already received")]
    Replayed,
    /// The tag does not verify: wrong key, wrong direction, or the header,
    /// body or tag was modified.
    #[error("authentication failed")]
    AuthFailed,
    /// Authentic, but the plaintext body does not decode.
    #[error("body does not decode: {0}")]
    Decode(DecodeError),
}

/// A [`ReliabilityConfig`](crate::ReliabilityConfig) value is out of range.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum ConfigError {
    #[error("latency budget {latency_us} µs is outside {min_us}..={max_us} µs")]
    LatencyOutOfRange {
        latency_us: u64,
        min_us: u64,
        max_us: u64,
    },
    /// Another field is out of range; the name says which.
    #[error("invalid reliability setting: {0}")]
    Invalid(&'static str),
}
