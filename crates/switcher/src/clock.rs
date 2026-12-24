//! The engine's one clock: monotonic milliseconds since the service
//! started (tokio's `Instant`, so paused test time drives it too).
//!
//! Wall times (a hold's `expires_at`, the status's epoch fields) are
//! converted through "now" on both clocks at the moment of use. A change
//! of the system clock therefore never moves the engine's own timers; it
//! moves a hold's expiry only at the next config load (a push, or the
//! 5-minute reload), by the size of the jump, and the epoch fields of the
//! next status.

use std::time::{SystemTime, UNIX_EPOCH};

use tokio::time::Instant;

#[derive(Debug, Clone, Copy)]
pub struct Clock {
    start: Instant,
}

impl Default for Clock {
    fn default() -> Self {
        Self {
            start: Instant::now(),
        }
    }
}

impl Clock {
    /// Monotonic ms, the engine's `now`.
    pub fn now(&self) -> u64 {
        self.start.elapsed().as_millis() as u64
    }

    /// The `Instant` of a monotonic time (for timers).
    pub fn instant(&self, mono: u64) -> Instant {
        self.start + std::time::Duration::from_millis(mono)
    }

    /// Epoch ms of the system clock.
    pub fn wall() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as i64)
    }

    /// A wall time on the monotonic clock; a time before the start is 0.
    pub fn to_mono(&self, wall: i64) -> u64 {
        self.to_mono_signed(wall).max(0) as u64
    }

    /// As [`Self::to_mono`]; a time before the start is negative.
    pub fn to_mono_signed(&self, wall: i64) -> i64 {
        self.now() as i64 + (wall - Self::wall())
    }

    /// A monotonic time as epoch ms.
    pub fn to_wall(&self, mono: u64) -> i64 {
        self.signed_to_wall(mono as i64)
    }

    /// As [`Self::to_wall`], also for a time before the start.
    pub fn signed_to_wall(&self, mono: i64) -> i64 {
        Self::wall() + (mono - self.now() as i64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn wall_and_mono_convert_both_ways() {
        let c = Clock::default();
        tokio::time::advance(std::time::Duration::from_secs(5)).await;
        let w = Clock::wall();
        let m = c.to_mono(w + 60_000);
        assert!((65_000..65_100).contains(&m), "{m}");
        assert!((c.to_wall(m) - (w + 60_000)).abs() < 100);
        assert_eq!(c.to_mono(w - 3_600_000), 0, "long past: 0");
        let past = c.to_mono_signed(w - 3_600_000);
        assert!((-3_595_000..-3_594_900).contains(&past), "{past}");
        assert!((c.signed_to_wall(past) - (w - 3_600_000)).abs() < 100);
    }
}
