// SPDX-License-Identifier: MIT
//! `CONTROL` commands of a plugin connection (§4.4, §11.2): feed
//! subscriptions and keyframe requests from the OBS plugin, feed state
//! and clock mappings from the ingest.
//!
//! Subscriptions and feed state are **state, not events**: every message
//! carries the whole set, so a lost or repeated message changes nothing.
//! A keyframe request is idempotent and repeated until answered.
//!
//! - `SUBSCRIBE_SET` ([`CMD_SUBSCRIBE_SET`], plugin → server): the full set
//!   of `(slot, output key)` subscriptions the plugin wants, with a
//!   version. A full set of [`MAX_SUBSCRIPTIONS`] keys of
//!   [`MAX_OUTPUT_KEY_LEN`] bytes does not fit one datagram, so a set goes
//!   out in 1 to [`MAX_SUBSCRIBE_PARTS`] parts ([`SubscribeSet::encode_parts`],
//!   one `CONTROL` each). The server applies a version once all its parts
//!   are in ([`SubscribeAssembler`]).
//! - `FEED_STATE` ([`CMD_FEED_STATE`], server → plugin): the state of every
//!   subscribed slot and the `SUBSCRIBE_SET` version the server has
//!   applied. The plugin resends all parts of its newest version until a
//!   `FEED_STATE` echoes it.
//! - `KEYFRAME_REQUEST` ([`CMD_KEYFRAME_REQUEST`], plugin → server): the
//!   slots whose decoder needs a keyframe now (after a lost video frame or
//!   a decode error). The server asks each live slot's phone for one. The
//!   plugin repeats it (at most once per second per slot) until a keyframe
//!   arrives, so a lost request repairs itself.
//! - `CLOCK_MAP` ([`CMD_CLOCK_MAP`], server → plugin): per slot, how to get
//!   from the re-stamped `capture_ts` of the connection back to the
//!   phone's original `capture_ts` and to the phone's clock
//!   ([`ClockMapEntry`]), for the end-to-end latency (§11.3, SWIRL-101).
//!   A partial update: each message carries any subset of the slots.
//!
//! Output keys are credentials: [`OutputKey`] has no `Display`, its `Debug`
//! shows at most a 4-character prefix, and errors carry no key bytes.

use std::fmt;

use crate::MAX_BODY_LEN;
use crate::body::Control;
use crate::error::{DecodeError, EncodeError, Invalid};
use crate::wire::{Reader, Writer};

mod clock_map;
mod subscribe;

pub use clock_map::{ClockMap, ClockMapEntry};
pub use subscribe::{Assembled, SubscribeAssembler, SubscribePart, SubscribeSet, Subscription};

/// `CONTROL` command: subscription set (plugin → server).
pub const CMD_SUBSCRIBE_SET: u16 = 0x0101;
/// `CONTROL` command: feed state (server → plugin).
pub const CMD_FEED_STATE: u16 = 0x0102;
/// `CONTROL` command: keyframe request for some slots (plugin → server).
pub const CMD_KEYFRAME_REQUEST: u16 = 0x0103;
/// `CONTROL` command: per-slot clock mapping (server → plugin).
pub const CMD_CLOCK_MAP: u16 = 0x0104;

/// `SUBSCRIBE_SET` caps bit 0 (SWIRL-174): the plugin takes `DATA` with a
/// `pts_offset` (video in decode order with its presentation time). The
/// ingest sends one only to a connection whose applied set has this bit.
pub const CAP_PTS_OFFSET: u8 = 0x01;

/// Maximum subscriptions (slots) per plugin connection.
pub const MAX_SUBSCRIPTIONS: usize = 64;
/// Maximum output key length in bytes.
pub const MAX_OUTPUT_KEY_LEN: usize = 128;
/// Maximum parts of one `SUBSCRIBE_SET` version.
pub const MAX_SUBSCRIBE_PARTS: u8 = 8;
/// Largest `CONTROL` payload: the body minus the command.
pub const MAX_CONTROL_PAYLOAD: usize = MAX_BODY_LEN - 2;
/// The plugin's heartbeat `PROBE`s carry this bit in `probe_id`. The ingest
/// answers only those with a `FEED_STATE`; the reliability layer's own RTT
/// probes (while media flows) count up from 0 and never reach it.
pub const HEARTBEAT_PROBE_BIT: u32 = 0x8000_0000;
/// Maximum entries in one `CLOCK_MAP`. 1 + 40 × 26 = 1041 B, within
/// [`MAX_CONTROL_PAYLOAD`] (1162 B, room for 44); a mapping for all
/// [`MAX_SUBSCRIPTIONS`] slots takes two messages.
pub const MAX_CLOCK_MAP_ENTRIES: usize = 40;

/// `version u32 | part u8 | part_count u8 | count u8`.
const PART_HEADER_LEN: usize = 7;
/// `version u32 | count u8`.
const FEED_STATE_HEADER_LEN: usize = 5;
/// `slot u8 | key_len u8 | key`.
const MAX_ENTRY_LEN: usize = 2 + MAX_OUTPUT_KEY_LEN;
/// `caps u8`, after the entries when not 0.
const PART_CAPS_LEN: usize = 1;
/// Entry bytes per part.
const PART_CAPACITY: usize = MAX_CONTROL_PAYLOAD - PART_HEADER_LEN - PART_CAPS_LEN;
/// `count u8`.
const CLOCK_MAP_HEADER_LEN: usize = 1;
/// `slot u8 | flags u8 | valid_from u64 | ts_offset i64 | clock_offset i64`.
const CLOCK_MAP_ENTRY_LEN: usize = 26;
/// `CLOCK_MAP` flag bit 0: `clock_offset` is valid.
const CLOCK_SYNCED: u8 = 0x01;

// Greedy packing closes a part only when the next entry does not fit, so
// every part but the last holds at least PART_CAPACITY / MAX_ENTRY_LEN
// entries.
const _: () = assert!(
    MAX_SUBSCRIPTIONS.div_ceil(PART_CAPACITY / MAX_ENTRY_LEN) <= MAX_SUBSCRIBE_PARTS as usize
);
const _: () = assert!(FEED_STATE_HEADER_LEN + 2 * MAX_SUBSCRIPTIONS <= MAX_CONTROL_PAYLOAD);
// `count u8` + one byte per slot.
const _: () = assert!(MAX_SUBSCRIPTIONS < MAX_CONTROL_PAYLOAD);
const _: () = assert!(MAX_SUBSCRIPTIONS <= u8::MAX as usize + 1);
const _: () = assert!(
    CLOCK_MAP_HEADER_LEN + MAX_CLOCK_MAP_ENTRIES * CLOCK_MAP_ENTRY_LEN <= MAX_CONTROL_PAYLOAD
);
const _: () = assert!(MAX_CLOCK_MAP_ENTRIES <= u8::MAX as usize);

// ---------- output key ----------

/// An output key: 1 to [`MAX_OUTPUT_KEY_LEN`] bytes of printable ASCII
/// without spaces (`0x21..=0x7E`). Today's keys are 64 hex characters.
///
/// A credential: no `Display`, and `Debug` shows at most a 4-character
/// prefix (none for keys under 16 characters), like the SRT output's logs.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct OutputKey(String);

impl OutputKey {
    pub fn new(key: impl Into<String>) -> Result<Self, Invalid> {
        let key = key.into();
        validate_key(key.as_bytes())?;
        Ok(Self(key))
    }

    fn from_bytes(bytes: &[u8]) -> Result<Self, Invalid> {
        validate_key(bytes)?;
        // Printable ASCII is valid UTF-8.
        Ok(Self(bytes.iter().map(|&b| char::from(b)).collect()))
    }

    /// The key itself. Never log it; use [`OutputKey::hint`].
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// For logs: the first 4 characters and `…` for keys of 16 characters
    /// or more, only `…` otherwise. Anything but ASCII letters, digits, `-`
    /// and `_` shows as `?`.
    pub fn hint(&self) -> String {
        if self.0.len() < 16 {
            return "…".to_owned();
        }
        let mut hint: String = self
            .0
            .chars()
            .take(4)
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '?'
                }
            })
            .collect();
        hint.push('…');
        hint
    }
}

impl fmt::Debug for OutputKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "OutputKey({:?})", self.hint())
    }
}

fn validate_key(bytes: &[u8]) -> Result<(), Invalid> {
    if !(1..=MAX_OUTPUT_KEY_LEN).contains(&bytes.len()) {
        return Err(Invalid::OutputKeyLength(bytes.len()));
    }
    if !bytes.iter().all(u8::is_ascii_graphic) {
        return Err(Invalid::OutputKeyCharset);
    }
    Ok(())
}

// ---------- FEED_STATE ----------

/// State of one subscribed slot.
///
/// Compat (SWIRL-40): a plugin from before 4..=6 rejects a whole
/// `FEED_STATE` that carries one of them, so the ingest sends them as
/// `Live` to a plugin whose build predates them (SWIRL-327).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum SlotState {
    /// A session with this output key is live; media follows.
    Live = 1,
    /// The key is known but no session carries it right now.
    Offline = 2,
    /// No such key (or a key outside the connection's
    /// account: reported the same way).
    UnknownKey = 3,
    /// A session carries the key but its video stopped for a moment
    /// (SWIRL-40, the ingest's outage machine, architecture §6).
    Degraded = 4,
    /// A session carries the key but its phone sends no video (outage).
    Down = 5,
    /// Video is back after [`SlotState::Down`], not yet steady.
    Recovering = 6,
}

impl SlotState {
    pub const ALL: [SlotState; 6] = [
        SlotState::Live,
        SlotState::Offline,
        SlotState::UnknownKey,
        SlotState::Degraded,
        SlotState::Down,
        SlotState::Recovering,
    ];

    /// A session carries the key (live, degraded, down or recovering):
    /// its clock mapping and keyframe requests stay.
    pub fn has_session(self) -> bool {
        !matches!(self, SlotState::Offline | SlotState::UnknownKey)
    }
}

impl TryFrom<u8> for SlotState {
    type Error = DecodeError;

    fn try_from(v: u8) -> Result<Self, DecodeError> {
        Ok(match v {
            1 => SlotState::Live,
            2 => SlotState::Offline,
            3 => SlotState::UnknownKey,
            4 => SlotState::Degraded,
            5 => SlotState::Down,
            6 => SlotState::Recovering,
            _ => return Err(DecodeError::UnknownSlotState(v)),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SlotStatus {
    pub slot: u8,
    pub state: SlotState,
}

/// `FEED_STATE` payload: `version u32 | count u8 | count × (slot u8 |
/// state u8)`.
///
/// `version` is the `SUBSCRIBE_SET` version the server has applied (0:
/// none yet), `slots` the state of each slot of that set. Rules: at most
/// [`MAX_SUBSCRIPTIONS`] slots, strictly ascending; state 1..=6 (0 is
/// reserved, unknown values are errors); no trailing bytes.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct FeedState {
    pub version: u32,
    pub slots: Vec<SlotStatus>,
}

impl FeedState {
    pub fn validate(&self) -> Result<(), Invalid> {
        if self.slots.len() > MAX_SUBSCRIPTIONS {
            return Err(Invalid::TooManySubscriptions {
                count: self.slots.len(),
                max: MAX_SUBSCRIPTIONS,
            });
        }
        if !self.slots.windows(2).all(|w| w[0].slot < w[1].slot) {
            return Err(Invalid::SlotOrder);
        }
        Ok(())
    }

    pub fn encoded_len(&self) -> usize {
        FEED_STATE_HEADER_LEN + 2 * self.slots.len()
    }

    /// Writes the payload to the start of `buf` and returns its length.
    /// Send it as `Control { command: CMD_FEED_STATE, payload }`.
    pub fn encode(&self, buf: &mut [u8]) -> Result<usize, EncodeError> {
        self.validate()?;
        let len = self.encoded_len();
        let mut w = writer(buf, len)?;
        w.u32(self.version);
        w.u8(self.slots.len() as u8);
        for s in &self.slots {
            w.u8(s.slot);
            w.u8(s.state as u8);
        }
        debug_assert_eq!(w.position(), len);
        Ok(len)
    }

    /// Decodes a `FEED_STATE` control. Never panics.
    pub fn decode(control: &Control<'_>) -> Result<Self, DecodeError> {
        if control.command != CMD_FEED_STATE {
            return Err(DecodeError::UnexpectedCommand(control.command));
        }
        check_payload_len(control.payload)?;
        let mut r = Reader::new(control.payload);
        let version = r.u32()?;
        let count = usize::from(r.u8()?);
        if count > MAX_SUBSCRIPTIONS {
            return Err(Invalid::TooManySubscriptions {
                count,
                max: MAX_SUBSCRIPTIONS,
            }
            .into());
        }
        let mut slots = Vec::with_capacity(count);
        for _ in 0..count {
            slots.push(SlotStatus {
                slot: r.u8()?,
                state: SlotState::try_from(r.u8()?)?,
            });
        }
        r.finish()?;
        let out = Self { version, slots };
        out.validate()?;
        Ok(out)
    }
}

// ---------- KEYFRAME_REQUEST ----------

/// `KEYFRAME_REQUEST` payload: `count u8 | count × slot u8`.
///
/// The slots of the plugin's subscription set whose decoder needs a
/// keyframe now. Rules: 1 to [`MAX_SUBSCRIPTIONS`] slots, strictly
/// ascending; no trailing bytes. The server ignores slots that are not
/// subscribed or not live.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct KeyframeRequest {
    pub slots: Vec<u8>,
}

impl KeyframeRequest {
    pub fn validate(&self) -> Result<(), Invalid> {
        if self.slots.is_empty() {
            return Err(Invalid::NoSlots);
        }
        if self.slots.len() > MAX_SUBSCRIPTIONS {
            return Err(Invalid::TooManySubscriptions {
                count: self.slots.len(),
                max: MAX_SUBSCRIPTIONS,
            });
        }
        if !self.slots.windows(2).all(|w| w[0] < w[1]) {
            return Err(Invalid::SlotOrder);
        }
        Ok(())
    }

    pub fn encoded_len(&self) -> usize {
        1 + self.slots.len()
    }

    /// Writes the payload to the start of `buf` and returns its length.
    /// Send it as `Control { command: CMD_KEYFRAME_REQUEST, payload }`.
    pub fn encode(&self, buf: &mut [u8]) -> Result<usize, EncodeError> {
        self.validate()?;
        let len = self.encoded_len();
        let mut w = writer(buf, len)?;
        w.u8(self.slots.len() as u8);
        w.put(&self.slots);
        debug_assert_eq!(w.position(), len);
        Ok(len)
    }

    /// Decodes a `KEYFRAME_REQUEST` control. Never panics.
    pub fn decode(control: &Control<'_>) -> Result<Self, DecodeError> {
        if control.command != CMD_KEYFRAME_REQUEST {
            return Err(DecodeError::UnexpectedCommand(control.command));
        }
        check_payload_len(control.payload)?;
        let mut r = Reader::new(control.payload);
        let count = usize::from(r.u8()?);
        if count > MAX_SUBSCRIPTIONS {
            return Err(Invalid::TooManySubscriptions {
                count,
                max: MAX_SUBSCRIPTIONS,
            }
            .into());
        }
        let slots = r.take(count)?.to_vec();
        r.finish()?;
        let out = Self { slots };
        out.validate()?;
        Ok(out)
    }
}

// ---------- helpers ----------

fn check_payload_len(payload: &[u8]) -> Result<(), DecodeError> {
    if payload.len() > MAX_CONTROL_PAYLOAD {
        return Err(Invalid::BodyTooLarge {
            len: payload.len() + 2,
            max: MAX_BODY_LEN,
        }
        .into());
    }
    Ok(())
}

fn writer(buf: &mut [u8], len: usize) -> Result<Writer<'_>, EncodeError> {
    if buf.len() < len {
        return Err(EncodeError::BufferTooSmall {
            needed: len,
            available: buf.len(),
        });
    }
    Ok(Writer::new(&mut buf[..len]))
}

#[cfg(test)]
mod tests;
