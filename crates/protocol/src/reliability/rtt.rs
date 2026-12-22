// SPDX-License-Identifier: MIT
//! RTT measurement with `PROBE` packets.
//!
//! Each end runs a [`Prober`]: it sends a probe every probe interval and
//! turns the matching reply into an RTT sample. Each end also answers the
//! other end's probes with [`probe_reply`]. Samples feed an
//! [`RttEstimator`] (RFC 6298 smoothing).

use std::collections::VecDeque;

use crate::body::Probe;

/// Clock granularity term of the RTO formula (RFC 6298 `G`), 1 ms.
const RTO_GRANULARITY_US: u64 = 1_000;

/// Smoothed RTT per RFC 6298 §2, in microseconds.
///
/// Before the first sample, `srtt` is the configured initial RTT and
/// `rttvar` half of it. The RTO has no 1 s floor (that floor is for TCP;
/// media needs a quick retry).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RttEstimator {
    srtt: u64,
    rttvar: u64,
    latest: Option<u64>,
    min: Option<u64>,
    samples: u64,
}

impl RttEstimator {
    pub fn new(initial_rtt_us: u64) -> Self {
        Self {
            srtt: initial_rtt_us,
            rttvar: initial_rtt_us / 2,
            latest: None,
            min: None,
            samples: 0,
        }
    }

    /// Adds one RTT sample.
    pub fn on_sample(&mut self, rtt_us: u64) {
        if self.samples == 0 {
            // RFC 6298 (2.2)
            self.srtt = rtt_us;
            self.rttvar = rtt_us / 2;
        } else {
            // RFC 6298 (2.3), alpha = 1/8, beta = 1/4. RTTVAR first, with
            // the old SRTT.
            let err = self.srtt.abs_diff(rtt_us);
            self.rttvar = (3 * self.rttvar + err) / 4;
            self.srtt = (7 * self.srtt + rtt_us) / 8;
        }
        self.latest = Some(rtt_us);
        self.min = Some(self.min.map_or(rtt_us, |m| m.min(rtt_us)));
        self.samples += 1;
    }

    /// Smoothed RTT.
    pub fn srtt_us(&self) -> u64 {
        self.srtt
    }

    /// RTT variation.
    pub fn rttvar_us(&self) -> u64 {
        self.rttvar
    }

    /// `SRTT + max(G, 4 × RTTVAR)` with G = 1 ms.
    pub fn rto_us(&self) -> u64 {
        self.srtt + (4 * self.rttvar).max(RTO_GRANULARITY_US)
    }

    /// Most recent sample.
    pub fn latest_us(&self) -> Option<u64> {
        self.latest
    }

    /// Smallest sample so far.
    pub fn min_us(&self) -> Option<u64> {
        self.min
    }

    /// Number of samples so far.
    pub fn samples(&self) -> u64 {
        self.samples
    }
}

/// Builds the reply to a probe request: same `probe_id`, `is_reply`, the
/// request's `send_ts` in `echo_ts` and the local clock in `send_ts`.
/// Returns `None` for a reply (replies are not answered).
pub fn probe_reply(request: &Probe, now_us: u64) -> Option<Probe> {
    if request.is_reply {
        return None;
    }
    Some(Probe {
        probe_id: request.probe_id,
        is_reply: true,
        send_ts: now_us,
        echo_ts: request.send_ts,
    })
}

/// One matched probe round trip: `t1`, `t3` and `t4` of NTP. The peer
/// stamps its reply when it handles the request and sends it right away,
/// so its receive and send times are the same (`t2 = t3`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProbeSample {
    /// Local clock when the request went out (`t1`).
    pub sent_us: u64,
    /// The peer's clock in the reply's `send_ts` (`t3`).
    pub peer_us: u64,
    /// Local clock when the reply arrived (`t4`).
    pub received_us: u64,
}

impl ProbeSample {
    /// `t4 − t1` (0 if the local clock went back).
    pub fn rtt_us(&self) -> u64 {
        self.received_us.saturating_sub(self.sent_us)
    }

    /// `t3 − (t1 + t4) / 2`: the peer's clock minus the local one, modulo
    /// 2^64 (`peer = local.wrapping_add(offset as u64)`). Off by at most
    /// `rtt / 2`; exactly half the path asymmetry.
    pub fn offset_us(&self) -> i64 {
        let mid = self.sent_us.wrapping_add(self.rtt_us() / 2);
        self.peer_us.wrapping_sub(mid) as i64
    }
}

/// Counters since creation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ProberStats {
    pub sent: u64,
    /// Replies that produced an RTT sample.
    pub replies: u64,
    /// Replies with an unknown or forgotten `probe_id`, a wrong `echo_ts`,
    /// or a duplicate.
    pub stale_replies: u64,
}

/// Whether RTT probes may go out at `now_us` (see
/// [`ReliabilityConfig::probe_active_window_us`]).
pub(crate) fn probing_allowed(window: Option<u64>, last_data_us: Option<u64>, now_us: u64) -> bool {
    match window {
        None => true,
        Some(w) => last_data_us.is_some_and(|t| now_us < t.saturating_add(w)),
    }
}

/// When the prober wants to run next, if probing will still be allowed
/// then.
pub(crate) fn probe_due_us(
    window: Option<u64>,
    last_data_us: Option<u64>,
    next_due_us: u64,
) -> Option<u64> {
    match window {
        None => Some(next_due_us),
        Some(w) => {
            let end = last_data_us?.saturating_add(w);
            (next_due_us < end).then_some(next_due_us)
        }
    }
}

/// Sends probes at a fixed interval and matches the replies.
///
/// Keeps at most `max_outstanding` probes; the oldest one is forgotten
/// when a new one would exceed that, and a late reply to it is ignored.
#[derive(Debug, Clone)]
pub struct Prober {
    interval_us: u64,
    max_outstanding: usize,
    next_id: u32,
    /// `None`: send at the next poll.
    next_due_us: Option<u64>,
    /// `(probe_id, send_ts)`, oldest first.
    outstanding: VecDeque<(u32, u64)>,
    stats: ProberStats,
}

impl Prober {
    pub fn new(interval_us: u64, max_outstanding: usize) -> Self {
        Self {
            interval_us,
            max_outstanding: max_outstanding.max(1),
            next_id: 0,
            next_due_us: None,
            outstanding: VecDeque::new(),
            stats: ProberStats::default(),
        }
    }

    pub fn stats(&self) -> ProberStats {
        self.stats
    }

    /// When the next probe is due (`0` before the first one).
    pub fn next_due_us(&self) -> u64 {
        self.next_due_us.unwrap_or(0)
    }

    /// Returns a probe request to send if one is due.
    pub fn poll(&mut self, now_us: u64) -> Option<Probe> {
        if self.next_due_us.is_some_and(|due| now_us < due) {
            return None;
        }
        let probe_id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        self.next_due_us = Some(now_us.saturating_add(self.interval_us));
        if self.outstanding.len() == self.max_outstanding {
            self.outstanding.pop_front();
        }
        self.outstanding.push_back((probe_id, now_us));
        self.stats.sent += 1;
        Some(Probe {
            probe_id,
            is_reply: false,
            send_ts: now_us,
            echo_ts: 0,
        })
    }

    /// Matches a reply and returns the RTT sample, or `None` for requests,
    /// unknown or forgotten ids, a mismatched `echo_ts`, duplicates and
    /// replies "from the future" (clock went back).
    pub fn on_reply(&mut self, reply: &Probe, now_us: u64) -> Option<u64> {
        self.on_reply_sample(reply, now_us).map(|s| s.rtt_us())
    }

    /// Like [`Self::on_reply`], but returns the whole sample (send time,
    /// the peer's clock in the reply and receive time) for clock sync
    /// ([`ClockSync`](super::ClockSync)).
    pub fn on_reply_sample(&mut self, reply: &Probe, now_us: u64) -> Option<ProbeSample> {
        if !reply.is_reply {
            return None;
        }
        let found = self
            .outstanding
            .iter()
            .position(|&(id, sent)| id == reply.probe_id && sent == reply.echo_ts);
        let Some(i) = found else {
            self.stats.stale_replies += 1;
            return None;
        };
        let (_, sent) = self.outstanding.remove(i)?;
        if now_us < sent {
            self.stats.stale_replies += 1;
            return None;
        }
        self.stats.replies += 1;
        Some(ProbeSample {
            sent_us: sent,
            peer_us: reply.send_ts,
            received_us: now_us,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc6298_first_and_later_samples() {
        let mut e = RttEstimator::new(100_000);
        assert_eq!((e.srtt_us(), e.rttvar_us()), (100_000, 50_000));
        assert_eq!(e.rto_us(), 300_000);
        e.on_sample(40_000);
        assert_eq!((e.srtt_us(), e.rttvar_us()), (40_000, 20_000));
        e.on_sample(80_000);
        // rttvar = 3/4 * 20000 + 1/4 * |40000 - 80000| = 25000
        // srtt   = 7/8 * 40000 + 1/8 * 80000 = 45000
        assert_eq!((e.srtt_us(), e.rttvar_us()), (45_000, 25_000));
        assert_eq!(e.rto_us(), 145_000);
        assert_eq!(e.latest_us(), Some(80_000));
        assert_eq!(e.min_us(), Some(40_000));
        assert_eq!(e.samples(), 2);
    }

    #[test]
    fn rto_granularity_floor() {
        let mut e = RttEstimator::new(100_000);
        for _ in 0..100 {
            e.on_sample(10_000);
        }
        assert_eq!(e.srtt_us(), 10_000);
        assert_eq!(e.rttvar_us(), 0);
        assert_eq!(e.rto_us(), 11_000);
    }

    #[test]
    fn converges_to_constant_rtt() {
        let mut e = RttEstimator::new(100_000);
        for _ in 0..200 {
            e.on_sample(50_000);
        }
        assert!(e.srtt_us().abs_diff(50_000) <= 8);
    }

    #[test]
    fn reply_echoes_request() {
        let req = Probe {
            probe_id: 7,
            is_reply: false,
            send_ts: 1234,
            echo_ts: 0,
        };
        let rep = probe_reply(&req, 9999).unwrap();
        assert_eq!(
            rep,
            Probe {
                probe_id: 7,
                is_reply: true,
                send_ts: 9999,
                echo_ts: 1234
            }
        );
        assert_eq!(probe_reply(&rep, 10_000), None);
    }

    #[test]
    fn prober_interval_and_sample() {
        let mut p = Prober::new(250_000, 4);
        let a = p.poll(1_000).unwrap();
        assert_eq!((a.probe_id, a.send_ts, a.is_reply), (0, 1_000, false));
        assert_eq!(p.poll(250_999), None);
        assert_eq!(p.next_due_us(), 251_000);
        let b = p.poll(251_000).unwrap();
        assert_eq!(b.probe_id, 1);
        // Reply to b first, then a.
        assert_eq!(
            p.on_reply(&probe_reply(&b, 0).unwrap(), 301_000),
            Some(50_000)
        );
        assert_eq!(
            p.on_reply(&probe_reply(&a, 0).unwrap(), 301_000),
            Some(300_000)
        );
        // Duplicate reply.
        assert_eq!(p.on_reply(&probe_reply(&a, 0).unwrap(), 302_000), None);
        assert_eq!(p.stats().replies, 2);
        assert_eq!(p.stats().stale_replies, 1);
    }

    #[test]
    fn prober_ignores_stale_and_forged_ids() {
        let mut p = Prober::new(10, 2);
        let first = p.poll(0).unwrap();
        p.poll(10).unwrap();
        p.poll(20).unwrap(); // forgets `first`
        assert_eq!(p.on_reply(&probe_reply(&first, 0).unwrap(), 30), None);
        // Unknown id.
        let unknown = Probe {
            probe_id: 99,
            is_reply: true,
            send_ts: 0,
            echo_ts: 10,
        };
        assert_eq!(p.on_reply(&unknown, 30), None);
        // Right id, wrong echo.
        let wrong_echo = Probe {
            probe_id: 1,
            is_reply: true,
            send_ts: 0,
            echo_ts: 11,
        };
        assert_eq!(p.on_reply(&wrong_echo, 30), None);
        // A request is not a reply.
        let req = Probe {
            probe_id: 1,
            is_reply: false,
            send_ts: 10,
            echo_ts: 0,
        };
        assert_eq!(p.on_reply(&req, 30), None);
        // The real reply still works.
        let reply = Probe {
            probe_id: 1,
            is_reply: true,
            send_ts: 0,
            echo_ts: 10,
        };
        assert_eq!(p.on_reply(&reply, 30), Some(20));
        assert_eq!(p.stats().stale_replies, 3);
    }

    #[test]
    fn reply_sample_carries_the_peer_clock() {
        let mut p = Prober::new(250_000, 4);
        let req = p.poll(1_000).unwrap();
        let reply = probe_reply(&req, 9_000_000).unwrap();
        assert_eq!(
            p.on_reply_sample(&reply, 21_000),
            Some(ProbeSample {
                sent_us: 1_000,
                peer_us: 9_000_000,
                received_us: 21_000
            })
        );
        // Once only.
        assert_eq!(p.on_reply_sample(&reply, 22_000), None);
        let s = ProbeSample {
            sent_us: 1_000,
            peer_us: 9_000_000,
            received_us: 21_000,
        };
        assert_eq!(s.rtt_us(), 20_000);
        assert_eq!(s.offset_us(), 9_000_000 - 11_000);
    }

    #[test]
    fn prober_id_wraps() {
        let mut p = Prober::new(1, 4);
        p.next_id = u32::MAX;
        assert_eq!(p.poll(0).unwrap().probe_id, u32::MAX);
        assert_eq!(p.poll(1).unwrap().probe_id, 0);
    }
}
