// SPDX-License-Identifier: MIT
//! Settings shared by [`Sender`](super::Sender) and
//! [`Receiver`](super::Receiver).

use crate::error::ConfigError;

/// Smallest latency budget a session may use (§4.5).
pub const MIN_LATENCY_US: u64 = 800_000;
/// Largest latency budget a session may use (§4.5): 10 s (SWIRL-374).
pub const MAX_LATENCY_US: u64 = 10_000_000;
/// Default latency budget (§4.5, starting value).
pub const DEFAULT_LATENCY_US: u64 = 2_000_000;

/// Smallest latency budget of a plugin connection (ingest → OBS, §11.2).
pub const PLUGIN_MIN_LATENCY_US: u64 = 100_000;
/// Largest latency budget of a plugin connection.
pub const PLUGIN_MAX_LATENCY_US: u64 = 2_000_000;
/// Default latency budget of a plugin connection, like the SRT output's
/// `SWL_SRT_EGRESS_LATENCY_MS`.
pub const PLUGIN_DEFAULT_LATENCY_US: u64 = 300_000;

/// What a config is for. Picks the allowed latency range.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Profile {
    /// Phone → ingest: `MIN_LATENCY_US..=MAX_LATENCY_US`.
    Phone,
    /// Ingest → OBS plugin (one path, one hop):
    /// `PLUGIN_MIN_LATENCY_US..=PLUGIN_MAX_LATENCY_US`.
    Plugin,
}

impl Profile {
    /// Allowed `latency_us` as `(min, max)`.
    pub fn latency_range_us(self) -> (u64, u64) {
        match self {
            Profile::Phone => (MIN_LATENCY_US, MAX_LATENCY_US),
            Profile::Plugin => (PLUGIN_MIN_LATENCY_US, PLUGIN_MAX_LATENCY_US),
        }
    }
}

/// Reliability settings. All times are microseconds.
///
/// Both ends of a session must use the same `latency_us`. The other values
/// are local tuning.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ReliabilityConfig {
    /// Which latency range applies. Default [`Profile::Phone`].
    pub profile: Profile,
    /// Fixed latency budget: a frame is released at
    /// `capture_ts + latency_us` (mapped to the receiver clock).
    /// Phone: `MIN_LATENCY_US..=MAX_LATENCY_US`, default 2 s. Plugin:
    /// `PLUGIN_MIN_LATENCY_US..=PLUGIN_MAX_LATENCY_US`, default 300 ms.
    pub latency_us: u64,
    /// Receiver: smallest reorder window, the wait after a gap is seen
    /// before its first NACK. The window adapts to the reordering measured
    /// on the path (§4.5) and never goes below this or below a quarter of
    /// the minimum RTT. Default 10 ms.
    pub min_reorder_window_us: u64,
    /// Receiver: largest reorder window. The window used is also at most
    /// `latency_us / 8`, so enough NACK rounds fit in the budget. Default
    /// 250 ms.
    pub max_reorder_window_us: u64,
    /// Receiver: the reorder window shrinks at most by half per hold
    /// period, and only to what the reordering of the last one or two
    /// periods needs. Default 5 s.
    pub reorder_window_hold_us: u64,
    /// Lower bound of the NACK retry interval (`RTO + reorder window`).
    /// Default 5 ms.
    pub min_nack_retry_us: u64,
    /// Sender: bytes of sent packets kept for retransmission (payload plus
    /// a fixed per-packet overhead). The oldest go first. Default 16 MiB:
    /// about 15 s of un-ACKed 8 Mbit/s media, so an outage up to the 10 s
    /// budget (SWIRL-374) can still be resent. Used only while un-ACKed.
    pub retransmit_buffer_bytes: usize,
    /// Receiver: ACK interval while packets keep arriving. Default 100 ms.
    pub ack_interval_us: u64,
    /// Interval between RTT probes, on both ends. Default 250 ms.
    pub probe_interval_us: u64,
    /// `None` (default): RTT probes go out all the time. `Some(t)`: only
    /// while media flows, that is within `t` after the last `DATA` sent
    /// (`Sender`) or received (`Receiver`), so an idle connection sends no
    /// probes of its own (plugin connections: the plugin's heartbeat is the
    /// only idle traffic). Probe requests are always answered.
    pub probe_active_window_us: Option<u64>,
    /// RTT assumed before the first probe reply. Default 100 ms.
    pub initial_rtt_us: u64,
    /// Probes awaiting a reply; older ones are forgotten. Default 16.
    pub max_outstanding_probes: usize,
    /// Receiver: seqs tracked between the oldest missing one and the
    /// newest received one. A packet further ahead than this resets the
    /// gap tracker (everything missing is given up). Default 32768, at
    /// most 2^30.
    pub max_tracked_seqs: u32,
    /// Receiver: complete frames held per feed before release. Default
    /// 4096 (about 38 s of 60 fps video plus audio).
    pub max_held_frames: usize,
    /// Receiver: payload bytes of complete frames held for release, over
    /// all feeds of the session (SWIRL-454). Default 96 MiB: a 10 s budget
    /// plus the 5 s too-early slack (15 s) at 50 Mbit/s, the ingest's
    /// highest bitrate ceiling (~89 MiB); the phone's highest step
    /// (8 Mbit/s) needs ~15 MB.
    pub max_held_bytes: usize,
    /// Receiver: feeds (`feed_id`s) a session may use; frames of further
    /// feeds are dropped (SWIRL-454). Default 4 (the phone sends feed 0);
    /// [`Self::plugin`]: 256 (one feed per slot).
    pub max_feeds: usize,
    /// Receiver: window of the minimum-delay estimate the playout clock
    /// follows after warm-up. Default 10 s.
    pub clock_window_us: u64,
    /// Receiver: for this long after the first packet the playout clock
    /// takes every new minimum at once. Default 1 s.
    pub clock_warmup_us: u64,
    /// Receiver: after warm-up the playout clock moves at most this many
    /// microseconds per second toward the window minimum (parts per
    /// million). Covers clock drift between phone and server. Default 500.
    pub clock_max_slew_ppm: u32,
    /// Receiver: a 1 s minimum more than this above the playout clock's
    /// drift-projected baseline is queueing on the path, not clock drift:
    /// it is not followed (SWIRL-189). Default 25 ms.
    pub clock_queue_threshold_us: u64,
    /// Receiver: how long the baseline of the playout clock (the accepted
    /// 1 s minima its drift and floor come from) reaches back. A path that
    /// stays slower by more than `clock_queue_threshold_us` for this long is
    /// taken as the new baseline. Default 10 min.
    pub clock_baseline_us: u64,
}

impl Default for ReliabilityConfig {
    fn default() -> Self {
        Self {
            profile: Profile::Phone,
            latency_us: DEFAULT_LATENCY_US,
            min_reorder_window_us: 10_000,
            max_reorder_window_us: 250_000,
            reorder_window_hold_us: 5_000_000,
            min_nack_retry_us: 5_000,
            retransmit_buffer_bytes: 16 * 1024 * 1024,
            ack_interval_us: 100_000,
            probe_interval_us: 250_000,
            probe_active_window_us: None,
            initial_rtt_us: 100_000,
            max_outstanding_probes: 16,
            max_tracked_seqs: 32_768,
            max_held_frames: 4096,
            max_held_bytes: 96 * 1024 * 1024,
            max_feeds: 4,
            clock_window_us: 10_000_000,
            clock_warmup_us: 1_000_000,
            clock_max_slew_ppm: 500,
            clock_queue_threshold_us: 25_000,
            clock_baseline_us: 600_000_000,
        }
    }
}

impl ReliabilityConfig {
    /// Default settings with another latency budget.
    pub fn with_latency(latency_us: u64) -> Self {
        Self {
            latency_us,
            ..Self::default()
        }
    }

    /// Plugin connection defaults (ingest → OBS, §5.3): 300 ms budget,
    /// reorder window at most 50 ms (one path; the budget caps it at
    /// `latency / 8` anyway, 37.5 ms at 300 ms), RTT probes only while
    /// media flows (within 1 s of the last `DATA`).
    pub fn plugin() -> Self {
        Self::plugin_with_latency(PLUGIN_DEFAULT_LATENCY_US)
    }

    /// [`Self::plugin`] with another latency budget.
    pub fn plugin_with_latency(latency_us: u64) -> Self {
        Self {
            profile: Profile::Plugin,
            latency_us,
            max_reorder_window_us: 50_000,
            probe_active_window_us: Some(1_000_000),
            max_feeds: 256,
            ..Self::default()
        }
    }

    /// Checks every field. [`Sender::new`](super::Sender::new) and
    /// [`Receiver::new`](super::Receiver::new) call this.
    pub fn validate(&self) -> Result<(), ConfigError> {
        let (min_us, max_us) = self.profile.latency_range_us();
        if !(min_us..=max_us).contains(&self.latency_us) {
            return Err(ConfigError::LatencyOutOfRange {
                latency_us: self.latency_us,
                min_us,
                max_us,
            });
        }
        let checks: [(bool, &'static str); 18] = [
            (
                self.min_reorder_window_us > 0,
                "min_reorder_window_us must be > 0",
            ),
            (
                self.min_reorder_window_us <= self.max_reorder_window_us,
                "min_reorder_window_us must be at most max_reorder_window_us",
            ),
            (
                self.max_reorder_window_us < self.latency_us,
                "max_reorder_window_us must be below latency_us",
            ),
            (
                self.reorder_window_hold_us > 0,
                "reorder_window_hold_us must be > 0",
            ),
            (self.min_nack_retry_us > 0, "min_nack_retry_us must be > 0"),
            (
                self.retransmit_buffer_bytes > 0,
                "retransmit_buffer_bytes must be > 0",
            ),
            (self.ack_interval_us > 0, "ack_interval_us must be > 0"),
            (self.probe_interval_us > 0, "probe_interval_us must be > 0"),
            (
                self.probe_active_window_us != Some(0),
                "probe_active_window_us must be > 0",
            ),
            (self.initial_rtt_us > 0, "initial_rtt_us must be > 0"),
            (
                self.max_outstanding_probes > 0,
                "max_outstanding_probes must be > 0",
            ),
            (
                self.max_tracked_seqs > 0 && self.max_tracked_seqs <= 1 << 30,
                "max_tracked_seqs must be in 1..=2^30",
            ),
            (self.max_held_frames > 0, "max_held_frames must be > 0"),
            (self.max_held_bytes > 0, "max_held_bytes must be > 0"),
            (self.max_feeds > 0, "max_feeds must be > 0"),
            (self.clock_window_us > 0, "clock_window_us must be > 0"),
            (
                self.clock_queue_threshold_us > 0,
                "clock_queue_threshold_us must be > 0",
            ),
            (
                self.clock_baseline_us >= self.clock_window_us,
                "clock_baseline_us must be at least clock_window_us",
            ),
        ];
        for (ok, msg) in checks {
            if !ok {
                return Err(ConfigError::Invalid(msg));
            }
        }
        Ok(())
    }

    /// Largest reorder window for this budget:
    /// `min(max_reorder_window_us, latency_us / 8)`, at least
    /// `min_reorder_window_us`.
    pub(crate) fn reorder_window_cap_us(&self) -> u64 {
        self.max_reorder_window_us
            .min(self.latency_us / 8)
            .max(self.min_reorder_window_us)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_valid() {
        let c = ReliabilityConfig::default();
        assert_eq!(c.validate(), Ok(()));
        assert_eq!(c.latency_us, 2_000_000);
        assert_eq!(c.min_reorder_window_us, 10_000);
        assert_eq!(c.max_reorder_window_us, 250_000);
        assert_eq!(c.reorder_window_hold_us, 5_000_000);
        assert_eq!(c.retransmit_buffer_bytes, 16 * 1024 * 1024);
        assert_eq!(c.ack_interval_us, 100_000);
        assert_eq!(c.probe_interval_us, 250_000);
        assert_eq!(c.profile, Profile::Phone);
        assert_eq!(c.probe_active_window_us, None);
    }

    #[test]
    fn latency_range() {
        assert_eq!(MAX_LATENCY_US, 10_000_000, "SWIRL-374: up to 10 s");
        for ok in [MIN_LATENCY_US, DEFAULT_LATENCY_US, MAX_LATENCY_US] {
            assert_eq!(ReliabilityConfig::with_latency(ok).validate(), Ok(()));
        }
        for bad in [0, MIN_LATENCY_US - 1, MAX_LATENCY_US + 1] {
            assert_eq!(
                ReliabilityConfig::with_latency(bad).validate(),
                Err(ConfigError::LatencyOutOfRange {
                    latency_us: bad,
                    min_us: MIN_LATENCY_US,
                    max_us: MAX_LATENCY_US,
                })
            );
        }
    }

    #[test]
    fn plugin_profile() {
        let c = ReliabilityConfig::plugin();
        assert_eq!(c.validate(), Ok(()));
        assert_eq!(c.profile, Profile::Plugin);
        assert_eq!(c.latency_us, 300_000);
        assert_eq!(c.probe_active_window_us, Some(1_000_000));
        // 300 ms: latency / 8.
        assert_eq!(c.reorder_window_cap_us(), 37_500);
        for ok in [
            PLUGIN_MIN_LATENCY_US,
            PLUGIN_DEFAULT_LATENCY_US,
            PLUGIN_MAX_LATENCY_US,
        ] {
            assert_eq!(
                ReliabilityConfig::plugin_with_latency(ok).validate(),
                Ok(())
            );
        }
        assert_eq!(
            ReliabilityConfig::plugin_with_latency(PLUGIN_MIN_LATENCY_US).reorder_window_cap_us(),
            12_500
        );
        for bad in [0, PLUGIN_MIN_LATENCY_US - 1, PLUGIN_MAX_LATENCY_US + 1] {
            assert_eq!(
                ReliabilityConfig::plugin_with_latency(bad).validate(),
                Err(ConfigError::LatencyOutOfRange {
                    latency_us: bad,
                    min_us: PLUGIN_MIN_LATENCY_US,
                    max_us: PLUGIN_MAX_LATENCY_US,
                })
            );
        }
        // The phone range is unchanged: 300 ms is not a phone budget.
        assert!(ReliabilityConfig::with_latency(300_000).validate().is_err());
        let zero = ReliabilityConfig {
            probe_active_window_us: Some(0),
            ..ReliabilityConfig::plugin()
        };
        assert!(matches!(zero.validate(), Err(ConfigError::Invalid(_))));
    }

    #[test]
    fn other_fields_are_checked() {
        let bad = [
            ReliabilityConfig {
                min_reorder_window_us: 0,
                ..Default::default()
            },
            ReliabilityConfig {
                min_reorder_window_us: 300_000,
                ..Default::default()
            },
            ReliabilityConfig {
                max_reorder_window_us: 2_000_000,
                ..Default::default()
            },
            ReliabilityConfig {
                reorder_window_hold_us: 0,
                ..Default::default()
            },
            ReliabilityConfig {
                max_tracked_seqs: (1 << 30) + 1,
                ..Default::default()
            },
            ReliabilityConfig {
                retransmit_buffer_bytes: 0,
                ..Default::default()
            },
            ReliabilityConfig {
                clock_queue_threshold_us: 0,
                ..Default::default()
            },
            ReliabilityConfig {
                clock_baseline_us: 9_000_000,
                ..Default::default()
            },
        ];
        for c in bad {
            assert!(
                matches!(c.validate(), Err(ConfigError::Invalid(_))),
                "{c:?}"
            );
        }
    }

    #[test]
    fn reorder_window_cap_follows_the_budget() {
        // 2 s: the configured 250 ms. 0.8 s: 100 ms (latency / 8).
        assert_eq!(
            ReliabilityConfig::default().reorder_window_cap_us(),
            250_000
        );
        assert_eq!(
            ReliabilityConfig::with_latency(MIN_LATENCY_US).reorder_window_cap_us(),
            100_000
        );
        // Never below the floor.
        let c = ReliabilityConfig {
            min_reorder_window_us: 150_000,
            ..ReliabilityConfig::with_latency(MIN_LATENCY_US)
        };
        assert_eq!(c.reorder_window_cap_us(), 150_000);
    }
}
