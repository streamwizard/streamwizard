//! Power test switches (SWIRL-476): three knobs set at sender creation to
//! measure what parts of the live path cost power. The defaults are the
//! sender's normal behaviour; anything else is for measurements only.
//!
//! - [`PowerConfig::link_probe_interval_us`]: per-link `PROBE` interval
//!   (two or more links). The link timeout follows it: a link without a
//!   round trip for [`LINK_TIMEOUT_PROBES`] intervals is dead (at least
//!   [`crate::SenderConfig::link_timeout`]), so a slower probe also means a
//!   slower failover (1 s: 3 s, 2 s: 6 s, instead of 300 ms).
//! - [`PowerConfig::audio_copies`]: off sends each audio frame once: no
//!   copy on a second link and no FEC audio copy 30 ms later. A lost audio
//!   packet is then only repaired by a NACK round.
//! - [`PowerConfig::wake_quantum_us`]: how late the sender thread may wake
//!   after the next pacer token ([`crate::Pacer::batch_send_us`]). The wake
//!   still comes before the bucket is full ([`crate::pacer::LATE_WAKE_US`]
//!   of room), so no credit is lost and bursts stay within the bucket; a
//!   larger quantum only matters at low send rates, where a datagram may
//!   wait up to the quantum longer. 0: a wake per token.
//! - [`PowerConfig::standby_silent`] (SWIRL-477 spike): with two or more
//!   links, the links other than the primary send nothing while the
//!   primary is healthy, so their modem can sleep
//!   ([`crate::uplink`] `standby.rs` has the rules).

use crate::links::LINK_PROBE_INTERVAL_US;
use crate::pacer::WAKE_QUANTUM_US;

/// Range of [`PowerConfig::link_probe_interval_us`].
pub const MIN_LINK_PROBE_INTERVAL_US: u64 = LINK_PROBE_INTERVAL_US;
pub const MAX_LINK_PROBE_INTERVAL_US: u64 = 5_000_000;
/// Most [`PowerConfig::wake_quantum_us`].
pub const MAX_WAKE_QUANTUM_US: u64 = 20_000;
/// A link's timeout is at least this many probe intervals (3 × 100 ms is
/// the default 300 ms).
pub const LINK_TIMEOUT_PROBES: u64 = 3;

/// See the module docs. [`Default`] is today's behaviour.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PowerConfig {
    pub link_probe_interval_us: u64,
    pub audio_copies: bool,
    pub wake_quantum_us: u64,
    pub standby_silent: bool,
}

impl Default for PowerConfig {
    fn default() -> Self {
        Self {
            link_probe_interval_us: LINK_PROBE_INTERVAL_US,
            audio_copies: true,
            wake_quantum_us: WAKE_QUANTUM_US,
            standby_silent: false,
        }
    }
}

impl PowerConfig {
    /// Each value moved into its range.
    pub fn clamped(self) -> Self {
        Self {
            link_probe_interval_us: self
                .link_probe_interval_us
                .clamp(MIN_LINK_PROBE_INTERVAL_US, MAX_LINK_PROBE_INTERVAL_US),
            audio_copies: self.audio_copies,
            wake_quantum_us: self.wake_quantum_us.min(MAX_WAKE_QUANTUM_US),
            standby_silent: self.standby_silent,
        }
    }

    /// The link timeout these probes need: `link_us`, raised to
    /// [`LINK_TIMEOUT_PROBES`] intervals only for a non-default interval.
    pub fn link_timeout_us(&self, link_us: u64) -> u64 {
        if self.link_probe_interval_us == LINK_PROBE_INTERVAL_US {
            return link_us;
        }
        link_us.max(LINK_TIMEOUT_PROBES * self.link_probe_interval_us)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::links::DEFAULT_LINK_TIMEOUT_US;
    use crate::pacer::{Pacer, PacingConfig};

    /// Sends `n` packets with the top speed set to `kbps`, waking at the
    /// batched time with quantum `q` (or per token); returns send times.
    fn drain(q: Option<u64>, kbps: u32, n: usize) -> Vec<u64> {
        let mut p = Pacer::new(PacingConfig::default());
        p.set_wake_quantum_us(q.unwrap_or(0));
        p.set_rate_kbps(kbps);
        p.on_backlog(n as u64, 0, 0);
        let (mut t, mut times) = (0, Vec::new());
        while times.len() < n {
            while times.len() < n && p.ready(t) {
                p.on_sent(t);
                times.push(t);
            }
            let left = (n - times.len()) as u64;
            let next = match q {
                Some(_) => p.batch_send_us(left),
                None => p.next_send_us(),
            };
            t = next.max(t + 1);
        }
        times
    }

    /// A larger quantum still wakes before the bucket is full: the rate
    /// holds (no lost credit) and a wake sends at most the bucket.
    #[test]
    fn larger_wake_quantum_keeps_rate_and_bucket() {
        for kbps in [1_000, 5_000, 30_000] {
            let exact = *drain(None, kbps, 300).last().unwrap();
            for q in [0, 2_000, 20_000] {
                let times = drain(Some(q), kbps, 300);
                let end = *times.last().unwrap();
                assert!(end <= exact + q, "{kbps} kbit/s, q {q}: {end} vs {exact}");
                assert!(times.chunk_by(|a, b| a == b).all(|g| g.len() <= 4));
            }
        }
    }

    #[test]
    fn defaults_are_todays_constants() {
        let d = PowerConfig::default();
        assert_eq!(d.link_probe_interval_us, 100_000);
        assert!(d.audio_copies);
        assert_eq!(d.wake_quantum_us, 2_000);
        assert!(!d.standby_silent);
        assert_eq!(d.clamped(), d);
        // The default timeout is not raised.
        assert_eq!(
            d.link_timeout_us(DEFAULT_LINK_TIMEOUT_US),
            DEFAULT_LINK_TIMEOUT_US
        );
    }

    #[test]
    fn out_of_range_is_clamped() {
        let c = PowerConfig {
            link_probe_interval_us: 1,
            audio_copies: false,
            wake_quantum_us: 1_000_000,
            standby_silent: true,
        }
        .clamped();
        assert!(c.standby_silent);
        assert_eq!(c.link_probe_interval_us, 100_000);
        assert_eq!(c.wake_quantum_us, 20_000);
        assert!(!c.audio_copies);
        let c = PowerConfig {
            link_probe_interval_us: 60_000_000,
            ..PowerConfig::default()
        }
        .clamped();
        assert_eq!(c.link_probe_interval_us, 5_000_000);
        assert_eq!(c.link_timeout_us(DEFAULT_LINK_TIMEOUT_US), 15_000_000);
    }
}
