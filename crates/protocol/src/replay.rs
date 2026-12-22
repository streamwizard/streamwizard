// SPDX-License-Identifier: MIT
//! Sliding replay window over the receive direction's `tx_counter`.
//!
//! The window remembers the highest accepted counter and a bitmap of the
//! [`REPLAY_WINDOW`] counters ending at it (`highest - 16383 ..= highest`).
//! Anything newer than `highest` is accepted, anything inside the window
//! is accepted once, anything below it is too old.
//!
//! Checking and committing are separate steps: the opener checks before
//! decrypting (cheap reject of old and repeated counters) and commits only
//! after the AEAD tag verified, so forged packets never move or fill the
//! window.

use std::fmt;

/// Number of counters the replay window covers. 16384 counters is about
/// 12 s of history at 1360 datagrams per second (8 Mbit/s video, audio and
/// 60 % FEC), beyond the largest latency budget (10 s, §4.5, SWIRL-374), so
/// reordering across links is never mistaken for replay. 2 KiB of bitmap.
pub const REPLAY_WINDOW: u64 = 16384;

const WORDS: usize = (REPLAY_WINDOW / 64) as usize;

const _: () = assert!(REPLAY_WINDOW.is_power_of_two() && REPLAY_WINDOW >= 64);

/// Why a counter was rejected.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reject {
    /// Below the window: `highest - counter >= REPLAY_WINDOW`.
    TooOld,
    /// Inside the window and already accepted.
    Replayed,
}

pub(crate) struct ReplayWindow {
    /// Highest committed counter, `None` before the first commit.
    highest: Option<u64>,
    /// Bit `c % REPLAY_WINDOW` is set if counter `c` (inside the window)
    /// was committed.
    bits: [u64; WORDS],
}

impl ReplayWindow {
    pub(crate) fn new() -> Self {
        Self {
            highest: None,
            bits: [0; WORDS],
        }
    }

    /// Highest committed counter.
    pub(crate) fn highest(&self) -> Option<u64> {
        self.highest
    }

    /// Whether `counter` would be accepted. Does not change state.
    pub(crate) fn check(&self, counter: u64) -> Result<(), Reject> {
        let Some(highest) = self.highest else {
            return Ok(());
        };
        if counter > highest {
            return Ok(());
        }
        if highest - counter >= REPLAY_WINDOW {
            return Err(Reject::TooOld);
        }
        if self.is_set(counter) {
            return Err(Reject::Replayed);
        }
        Ok(())
    }

    /// Records `counter` as accepted. The caller must have called
    /// [`check`](Self::check) first and got `Ok`; committing a counter that
    /// fails the check is a no-op for old counters and idempotent for
    /// repeated ones.
    pub(crate) fn commit(&mut self, counter: u64) {
        match self.highest {
            None => {
                self.bits = [0; WORDS];
                self.highest = Some(counter);
            }
            Some(highest) if counter > highest => {
                let ahead = counter - highest;
                if ahead >= REPLAY_WINDOW {
                    // Every slot now belongs to a counter in the new
                    // window that has not been seen.
                    self.bits = [0; WORDS];
                } else {
                    // Counters highest+1 ..= counter enter the window and
                    // reuse the slots of the counters that fall out.
                    for c in highest + 1..=counter {
                        self.clear(c);
                    }
                }
                self.highest = Some(counter);
            }
            Some(highest) if highest - counter >= REPLAY_WINDOW => return,
            Some(_) => {}
        }
        self.set(counter);
    }

    fn slot(counter: u64) -> (usize, u64) {
        let bit = counter % REPLAY_WINDOW;
        ((bit / 64) as usize, 1 << (bit % 64))
    }

    fn is_set(&self, counter: u64) -> bool {
        let (word, mask) = Self::slot(counter);
        self.bits[word] & mask != 0
    }

    fn set(&mut self, counter: u64) {
        let (word, mask) = Self::slot(counter);
        self.bits[word] |= mask;
    }

    fn clear(&mut self, counter: u64) {
        let (word, mask) = Self::slot(counter);
        self.bits[word] &= !mask;
    }
}

impl fmt::Debug for ReplayWindow {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ReplayWindow")
            .field("highest", &self.highest)
            .finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// check, then commit if accepted: what the opener does with a valid tag.
    fn accept(w: &mut ReplayWindow, c: u64) -> Result<(), Reject> {
        w.check(c)?;
        w.commit(c);
        Ok(())
    }

    #[test]
    fn first_packet_with_any_counter() {
        for first in [0, 1, 7, REPLAY_WINDOW, u64::MAX / 2, u64::MAX - 1, u64::MAX] {
            let mut w = ReplayWindow::new();
            assert_eq!(w.check(first), Ok(()), "first {first}");
            w.commit(first);
            assert_eq!(w.highest(), Some(first));
            assert_eq!(w.check(first), Err(Reject::Replayed), "first {first}");
        }
    }

    #[test]
    fn duplicate_is_replayed() {
        let mut w = ReplayWindow::new();
        for c in 0..100 {
            assert_eq!(accept(&mut w, c), Ok(()));
        }
        for c in 0..100 {
            assert_eq!(accept(&mut w, c), Err(Reject::Replayed), "counter {c}");
        }
    }

    #[test]
    fn out_of_order_inside_window() {
        let mut w = ReplayWindow::new();
        assert_eq!(accept(&mut w, 1000), Ok(()));
        for c in [999, 1, 500, 998, 1001, 3] {
            assert_eq!(accept(&mut w, c), Ok(()), "counter {c}");
        }
        // Every counter accepted above is now a replay.
        for c in [1000, 999, 1, 500, 998, 1001, 3] {
            assert_eq!(w.check(c), Err(Reject::Replayed), "counter {c}");
        }
        // Gaps inside the window are still open.
        for c in [2, 4, 997, 1002] {
            assert_eq!(w.check(c), Ok(()), "counter {c}");
        }
    }

    #[test]
    fn exact_window_boundary() {
        let highest = 100_000;
        let mut w = ReplayWindow::new();
        w.commit(highest);
        let oldest = highest - (REPLAY_WINDOW - 1);
        assert_eq!(w.check(oldest), Ok(()));
        assert_eq!(w.check(oldest - 1), Err(Reject::TooOld));
        assert_eq!(w.check(0), Err(Reject::TooOld));
        assert_eq!(accept(&mut w, oldest), Ok(()));
        assert_eq!(w.check(oldest), Err(Reject::Replayed));
        // One step forward pushes the oldest counter out of the window.
        assert_eq!(accept(&mut w, highest + 1), Ok(()));
        assert_eq!(w.check(oldest), Err(Reject::TooOld));
        assert_eq!(w.check(oldest + 1), Ok(()));
    }

    #[test]
    fn small_counters_near_zero() {
        // highest < REPLAY_WINDOW: nothing is too old, 0 is inside.
        let mut w = ReplayWindow::new();
        assert_eq!(accept(&mut w, 5), Ok(()));
        assert_eq!(accept(&mut w, 0), Ok(()));
        assert_eq!(w.check(0), Err(Reject::Replayed));
        w.commit(REPLAY_WINDOW - 1);
        assert_eq!(w.check(0), Err(Reject::Replayed));
        assert_eq!(w.check(1), Ok(()));
        w.commit(REPLAY_WINDOW);
        assert_eq!(w.check(0), Err(Reject::TooOld));
        assert_eq!(w.check(1), Ok(()));
    }

    #[test]
    fn slot_reuse_after_advance_does_not_inherit_old_bits() {
        // Counter c and c + REPLAY_WINDOW share a slot. After moving the
        // window so that c + REPLAY_WINDOW is inside, it must be accepted.
        for step in [1, 2, 63, 64, 65, 1000, REPLAY_WINDOW - 1] {
            let mut w2 = ReplayWindow::new();
            for c in 0..REPLAY_WINDOW {
                w2.commit(c);
            }
            let new_highest = REPLAY_WINDOW - 1 + step;
            assert_eq!(accept(&mut w2, new_highest), Ok(()), "step {step}");
            // Counters between the old and new highest are new.
            for c in REPLAY_WINDOW..new_highest {
                assert_eq!(w2.check(c), Ok(()), "step {step} counter {c}");
            }
            // Old counters still inside the window keep their bits.
            for c in new_highest - (REPLAY_WINDOW - 1)..REPLAY_WINDOW {
                assert_eq!(
                    w2.check(c),
                    Err(Reject::Replayed),
                    "step {step} counter {c}"
                );
            }
            // Counters that fell out are too old.
            if new_highest >= REPLAY_WINDOW {
                let gone = new_highest - REPLAY_WINDOW;
                assert_eq!(w2.check(gone), Err(Reject::TooOld), "step {step}");
            }
        }
    }

    #[test]
    fn huge_jump_clears_window() {
        for jump in [REPLAY_WINDOW, REPLAY_WINDOW + 1, 1 << 40] {
            let mut w2 = ReplayWindow::new();
            for c in 0..200 {
                w2.commit(c);
            }
            let high = 199 + jump;
            assert_eq!(accept(&mut w2, high), Ok(()));
            // Everything in the new window except `high` is unseen, even
            // the counters whose slots held bits before.
            for c in high - (REPLAY_WINDOW - 1)..high {
                assert_eq!(w2.check(c), Ok(()), "jump {jump} counter {c}");
            }
            assert_eq!(w2.check(high), Err(Reject::Replayed));
            assert_eq!(w2.check(199), Err(Reject::TooOld));
        }
    }

    #[test]
    fn extremes_do_not_overflow() {
        let mut w = ReplayWindow::new();
        assert_eq!(accept(&mut w, 0), Ok(()));
        assert_eq!(accept(&mut w, u64::MAX), Ok(()));
        assert_eq!(w.check(0), Err(Reject::TooOld));
        assert_eq!(w.check(u64::MAX), Err(Reject::Replayed));
        assert_eq!(w.check(u64::MAX - 1), Ok(()));
        assert_eq!(w.check(u64::MAX - (REPLAY_WINDOW - 1)), Ok(()));
        assert_eq!(w.check(u64::MAX - REPLAY_WINDOW), Err(Reject::TooOld));
        assert_eq!(accept(&mut w, u64::MAX - 1), Ok(()));
        assert_eq!(w.check(u64::MAX - 1), Err(Reject::Replayed));

        let mut w = ReplayWindow::new();
        w.commit(u64::MAX - 1);
        assert_eq!(accept(&mut w, u64::MAX), Ok(()));
        assert_eq!(w.check(u64::MAX - 1), Err(Reject::Replayed));
    }

    #[test]
    fn commit_of_rejected_counter_changes_nothing() {
        let mut w = ReplayWindow::new();
        w.commit(50_000);
        w.commit(10); // too old: ignored
        assert_eq!(w.highest(), Some(50_000));
        assert_eq!(w.check(10), Err(Reject::TooOld));
        assert_eq!(w.check(50_000 - 1), Ok(()));
    }

    #[test]
    fn matches_reference_model() {
        // Compare against a set-based model over a pseudo-random walk.
        use std::collections::BTreeSet;
        let mut w = ReplayWindow::new();
        let mut seen = BTreeSet::new();
        let mut highest: Option<u64> = None;
        let mut s: u64 = 0x9E37_79B9_7F4A_7C15;
        let mut base: u64 = 1 << 20;
        for _ in 0..50_000 {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            let c = match s % 10 {
                0 => base + s % (3 * REPLAY_WINDOW),
                1 => base.saturating_sub(s % (2 * REPLAY_WINDOW)),
                _ => base.saturating_sub(s % 64) + s % 4,
            };
            base += s % 3;
            let expected = match highest {
                Some(h) if c <= h && h - c >= REPLAY_WINDOW => Err(Reject::TooOld),
                _ if seen.contains(&c) => Err(Reject::Replayed),
                _ => Ok(()),
            };
            assert_eq!(accept(&mut w, c), expected, "counter {c}");
            if expected.is_ok() {
                seen.insert(c);
                highest = Some(highest.map_or(c, |h| h.max(c)));
            }
        }
    }

    #[test]
    fn debug_shows_only_highest() {
        let mut w = ReplayWindow::new();
        w.commit(42);
        assert_eq!(format!("{w:?}"), "ReplayWindow { highest: Some(42), .. }");
    }
}
