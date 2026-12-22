//! Stalls of the ingest's event loops (SWIRL-268).
//!
//! A loop that waits on a timer and wakes much later than the timer asked
//! did not run in between: the host was overloaded, or something blocked
//! the runtime. Meanwhile the kernel receives into the socket buffer
//! (see [`udp_socket`](crate::udp_socket)). The dispatcher (with a 100 ms
//! heartbeat) and every session loop measure how late they woke, against
//! the later of their timer's deadline and the moment they started
//! waiting, so a deadline that was already due when the wait began and
//! the time spent handling the previous wake do not count. More than
//! [`STALL_THRESHOLD`] late is a stall: one rate-limited log line with the
//! lateness, and counters in [`ServerStats`](crate::ServerStats) and the
//! `session stats` line.

use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Lateness above this is a stall.
pub const STALL_THRESHOLD: Duration = Duration::from_millis(50);

/// The dispatcher's heartbeat: it detects a stall of the dispatcher from
/// `STALL_THRESHOLD` + up to this.
pub const HEARTBEAT: Duration = Duration::from_millis(100);

/// How late a loop woke (`woke`) for a wait that began at `armed` on a
/// timer due at `due`, when that is a stall.
pub fn stall(armed: Instant, due: Instant, woke: Instant) -> Option<Duration> {
    let late = woke.saturating_duration_since(due.max(armed));
    (late > STALL_THRESHOLD).then_some(late)
}

/// At most one log line per `interval`, with the stalls left out since the
/// previous line.
#[derive(Debug)]
pub struct StallLog {
    interval: Duration,
    last: Option<Instant>,
    suppressed: u64,
}

impl StallLog {
    pub const fn new(interval: Duration) -> Self {
        Self {
            interval,
            last: None,
            suppressed: 0,
        }
    }

    /// `Some(stalls not logged since the last line)` when this one may be
    /// logged.
    pub fn allow(&mut self, now: Instant) -> Option<u64> {
        match self.last {
            Some(last) if now.saturating_duration_since(last) < self.interval => {
                self.suppressed += 1;
                None
            }
            _ => {
                self.last = Some(now);
                Some(std::mem::take(&mut self.suppressed))
            }
        }
    }
}

/// Shared by all session loops: a host stall makes every session late at
/// once, and one line per second says enough.
pub(crate) static SESSION_STALL_LOG: Mutex<StallLog> =
    Mutex::new(StallLog::new(Duration::from_secs(1)));

#[cfg(test)]
mod tests {
    use super::*;

    const MS: Duration = Duration::from_millis(1);

    #[test]
    fn lateness_against_the_later_of_deadline_and_wait_start() {
        let t0 = Instant::now();
        // Woke on time, or a little late: no stall.
        assert_eq!(stall(t0, t0 + 100 * MS, t0 + 100 * MS), None);
        assert_eq!(stall(t0, t0 + 100 * MS, t0 + 150 * MS), None);
        // Woke before the deadline (a datagram): no stall.
        assert_eq!(stall(t0, t0 + 100 * MS, t0 + 10 * MS), None);
        // 51 ms late is one.
        assert_eq!(stall(t0, t0 + 100 * MS, t0 + 151 * MS), Some(51 * MS));
        // A 1 s pause.
        assert_eq!(stall(t0, t0 + 100 * MS, t0 + 1100 * MS), Some(1000 * MS));
        // A deadline already due when the wait began counts from the wait.
        assert_eq!(stall(t0 + 500 * MS, t0, t0 + 520 * MS), None);
        assert_eq!(stall(t0 + 500 * MS, t0, t0 + 800 * MS), Some(300 * MS));
    }

    #[test]
    fn log_is_rate_limited_and_counts_the_rest() {
        let t0 = Instant::now();
        let mut log = StallLog::new(Duration::from_secs(1));
        assert_eq!(log.allow(t0), Some(0));
        assert_eq!(log.allow(t0 + 10 * MS), None);
        assert_eq!(log.allow(t0 + 999 * MS), None);
        assert_eq!(log.allow(t0 + 1000 * MS), Some(2));
        assert_eq!(log.allow(t0 + 1500 * MS), None);
        assert_eq!(log.allow(t0 + 5000 * MS), Some(1));
        assert_eq!(log.allow(t0 + 7000 * MS), Some(0));
    }
}
