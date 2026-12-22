// SPDX-License-Identifier: MIT
use super::*;

// ---------- CLOCK_MAP ----------

/// One slot's clock mapping in a `CLOCK_MAP`.
///
/// A plugin connection re-stamps `DATA.capture_ts` to the ingest's
/// release time on the connection clock (µs, §5.3). This entry maps a
/// slot's re-stamped `capture_ts` back:
///
/// - original phone `capture_ts` = re-stamped `capture_ts` + `ts_offset`
///   ([`ClockMapEntry::original_capture_ts`]);
/// - phone clock = connection clock + `clock_offset`, when the ingest has
///   the phone's clock in sync (§4.8). `None` otherwise (`clock_synced`
///   clear on the wire).
///
/// The entry applies to the slot's frames with a re-stamped `capture_ts`
/// ≥ `valid_from`; earlier frames must keep the slot's previous mapping
/// (or none).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ClockMapEntry {
    /// The plugin's subscription slot (any `u8`, as in `SUBSCRIBE_SET`).
    pub slot: u8,
    /// Re-stamped `capture_ts` (connection clock, µs) from which the entry
    /// applies.
    pub valid_from: u64,
    /// µs: original `capture_ts` − re-stamped `capture_ts`.
    pub ts_offset: i64,
    /// µs: phone clock − connection clock, if known.
    pub clock_offset: Option<i64>,
}

impl ClockMapEntry {
    /// The phone's original `capture_ts` of a frame of this slot with
    /// re-stamped `capture_ts` `restamped`. `None` if `restamped` is before
    /// `valid_from` (the entry does not apply) or the result is outside
    /// `u64`.
    pub fn original_capture_ts(&self, restamped: u64) -> Option<u64> {
        if restamped < self.valid_from {
            return None;
        }
        u64::try_from(i128::from(restamped) + i128::from(self.ts_offset)).ok()
    }

    /// A frame's age when the ingest released it, in µs: `clock_offset` −
    /// `ts_offset`. The same for every frame the entry applies to. `None`
    /// without clock sync or on overflow.
    ///
    /// On the connection clock, the release time is the re-stamped
    /// `capture_ts` `R`. The capture time is `R + ts_offset` on the phone
    /// clock, so `R + ts_offset − clock_offset` on the connection clock.
    /// Release − capture = `clock_offset − ts_offset`. The plugin adds its
    /// own time from release to presentation for the end-to-end latency.
    pub fn capture_to_release_us(&self) -> Option<i64> {
        self.clock_offset?.checked_sub(self.ts_offset)
    }

    /// Receiver's reorder rule: whether this entry replaces `current`, the
    /// entry the receiver holds for the slot. True for the same slot with
    /// `valid_from` ≥ `current.valid_from`. A reordered older message
    /// (lower `valid_from`) must not replace a newer entry; an equal
    /// `valid_from` replaces, so a repeated or refined mapping for the
    /// same start (for example once the clock sync arrives) applies.
    pub fn supersedes(&self, current: &ClockMapEntry) -> bool {
        self.slot == current.slot && self.valid_from >= current.valid_from
    }
}

/// `CLOCK_MAP` payload: `count u8 | count × (slot u8 | flags u8 |
/// valid_from u64 | ts_offset i64 | clock_offset i64)`, offsets in µs,
/// two's complement.
///
/// A partial update: any subset of the subscribed slots, sent when a
/// mapping changes. Rules: 1 to [`MAX_CLOCK_MAP_ENTRIES`] entries; slots
/// (any `u8`) strictly ascending; `flags` bit 0 is
/// `clock_synced` and the other bits must be 0; `clock_offset` must be 0
/// when `clock_synced` is clear; no trailing bytes.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ClockMap {
    pub entries: Vec<ClockMapEntry>,
}

impl ClockMap {
    pub fn validate(&self) -> Result<(), Invalid> {
        if self.entries.is_empty() {
            return Err(Invalid::EmptyClockMap);
        }
        if self.entries.len() > MAX_CLOCK_MAP_ENTRIES {
            return Err(Invalid::TooManyClockMapEntries {
                count: self.entries.len(),
                max: MAX_CLOCK_MAP_ENTRIES,
            });
        }
        if !self.entries.windows(2).all(|w| w[0].slot < w[1].slot) {
            return Err(Invalid::SlotOrder);
        }
        Ok(())
    }

    pub fn encoded_len(&self) -> usize {
        CLOCK_MAP_HEADER_LEN + CLOCK_MAP_ENTRY_LEN * self.entries.len()
    }

    /// Writes the payload to the start of `buf` and returns its length.
    /// Send it as `Control { command: CMD_CLOCK_MAP, payload }`.
    pub fn encode(&self, buf: &mut [u8]) -> Result<usize, EncodeError> {
        self.validate()?;
        let len = self.encoded_len();
        let mut w = writer(buf, len)?;
        w.u8(self.entries.len() as u8);
        for e in &self.entries {
            w.u8(e.slot);
            w.u8(if e.clock_offset.is_some() {
                CLOCK_SYNCED
            } else {
                0
            });
            w.u64(e.valid_from);
            w.i64(e.ts_offset);
            w.i64(e.clock_offset.unwrap_or(0));
        }
        debug_assert_eq!(w.position(), len);
        Ok(len)
    }

    /// Decodes a `CLOCK_MAP` control. Never panics.
    pub fn decode(control: &Control<'_>) -> Result<Self, DecodeError> {
        if control.command != CMD_CLOCK_MAP {
            return Err(DecodeError::UnexpectedCommand(control.command));
        }
        check_payload_len(control.payload)?;
        let mut r = Reader::new(control.payload);
        let count = usize::from(r.u8()?);
        if count > MAX_CLOCK_MAP_ENTRIES {
            return Err(Invalid::TooManyClockMapEntries {
                count,
                max: MAX_CLOCK_MAP_ENTRIES,
            }
            .into());
        }
        let mut entries = Vec::with_capacity(count);
        for _ in 0..count {
            let slot = r.u8()?;
            let flags = r.u8()?;
            if flags & !CLOCK_SYNCED != 0 {
                return Err(DecodeError::UnknownClockMapFlags(flags));
            }
            let valid_from = r.u64()?;
            let ts_offset = r.i64()?;
            let clock_offset = r.i64()?;
            let clock_offset = if flags & CLOCK_SYNCED != 0 {
                Some(clock_offset)
            } else if clock_offset == 0 {
                None
            } else {
                return Err(DecodeError::ClockOffsetWithoutSync);
            };
            entries.push(ClockMapEntry {
                slot,
                valid_from,
                ts_offset,
                clock_offset,
            });
        }
        r.finish()?;
        let out = Self { entries };
        out.validate()?;
        Ok(out)
    }
}
