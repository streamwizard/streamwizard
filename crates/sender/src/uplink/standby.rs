//! Silent standby (SWIRL-477 spike, [`PowerConfig::standby_silent`]): the
//! cellular links other than the primary send nothing while a non-cellular
//! primary is healthy, so the modem can sleep.
//!
//! - **Awake** (the start, and the switch off): today's behaviour, except
//!   that a standby link probes every [`MIN_LINK_PROBE_INTERVAL_US`].
//! - **Dormant**: entered when the primary is not cellular, another link
//!   is, no manual shares or link limits under 100 % are set, and the
//!   primary was healthy for the healthy time in a row
//!   ([`STANDBY_DORMANT_AFTER_US`], backed off below) while carrying at
//!   least [`STANDBY_MIN_VIDEO_PERMILLE`] of the video originals (so the
//!   stream did not need the other links). Everything goes on the primary
//!   (media, copies, retransmits, FEC, control); the cellular standby links
//!   send no probe, no probe reply and no `CMD_GONE`, and the driver sends
//!   them no `LINK_HELLO` or `CMD_LATENCY_RESET`
//!   ([`Uplink::link_dormant`]). Other non-cellular links keep probing.
//! - **Wake** when a check (every [`STANDBY_CHECK_US`]) finds the primary
//!   unhealthy: no round trip for the link timeout, loss at or above
//!   [`STANDBY_WAKE_LOSS_PERMILLE`], or the RTT now above
//!   [`STANDBY_WAKE_RTT_FACTOR`] × SRTT + [`STANDBY_WAKE_RTT_MARGIN_US`]
//!   for [`STANDBY_WAKE_RTT_CHECKS`] checks in a row. The woken links probe
//!   at once (their probe time passed while they were silent).
//! - **Back-off**: a wake within [`STANDBY_QUICK_WAKE_US`] of going dormant
//!   doubles the healthy time (up to [`STANDBY_DORMANT_AFTER_MAX_US`]); a
//!   dormant phase of at least [`STANDBY_BACKOFF_RESET_US`] resets it.
//! - **Optimistic failover**: a silent link has no recent round trip, so it
//!   would only be alive one probe RTT after the wake. When the primary has
//!   no round trip for the link timeout within [`STANDBY_TRUST_US`] of a
//!   wake, each woken link that is not alive yet but had a round trip
//!   before it went silent counts as just proven: the scheduler moves the
//!   media there at that check, and its own probes decide from then on.
//!   Remaining risk (spike): that old round trip says nothing about now (a
//!   lost signal, an expired NAT mapping), so the media may go to a dead
//!   link for up to one link timeout; the primary was dead anyway.

use super::*;
use crate::power::MIN_LINK_PROBE_INTERVAL_US;

/// How often the primary's health is checked.
pub const STANDBY_CHECK_US: u64 = 100_000;
/// Primary loss (0.1 %) that wakes the standby links.
pub const STANDBY_WAKE_LOSS_PERMILLE: u32 = 50;
/// The RTT now wakes them above `factor × SRTT + margin` ...
pub const STANDBY_WAKE_RTT_FACTOR: u64 = 2;
pub const STANDBY_WAKE_RTT_MARGIN_US: u64 = 150_000;
/// ... in this many checks in a row.
pub const STANDBY_WAKE_RTT_CHECKS: u8 = 3;
/// Healthy this long in a row: dormant (the start of the back-off).
pub const STANDBY_DORMANT_AFTER_US: u64 = 10_000_000;
/// The most the back-off raises the healthy time to.
pub const STANDBY_DORMANT_AFTER_MAX_US: u64 = 160_000_000;
/// A wake this soon after going dormant doubles the healthy time.
pub const STANDBY_QUICK_WAKE_US: u64 = 30_000_000;
/// A dormant phase this long resets the healthy time.
pub const STANDBY_BACKOFF_RESET_US: u64 = 60_000_000;
/// The primary's least share of the video originals (0.1 %) over the
/// healthy time.
pub const STANDBY_MIN_VIDEO_PERMILLE: u64 = 950;
/// How long after a wake a primary death trusts the woken links.
pub const STANDBY_TRUST_US: u64 = 1_000_000;

#[derive(Debug)]
pub(super) struct Standby {
    /// Dormant: the primary slot, the only one that sends.
    dormant: Option<u8>,
    dormant_since_us: u64,
    /// Healthy since then, with the primary it was measured on and
    /// `(primary's video originals, all video originals)` at that time.
    healthy_since: Option<(u64, u8, u64, u64)>,
    /// The healthy time needed now (back-off).
    healthy_us: u64,
    rtt_strikes: u8,
    next_check_us: u64,
    /// The slots silenced until the last wake, and until when a primary
    /// death trusts them.
    trust: LinkSet,
    trust_until_us: u64,
    /// Manual link shares are on ([`Uplink::set_link_shares`]).
    pub(super) manual_shares: bool,
    wakes: u64,
    /// Links the optimistic failover trusted.
    pub(super) trusted: u64,
}

impl Default for Standby {
    fn default() -> Self {
        Self {
            dormant: None,
            dormant_since_us: 0,
            healthy_since: None,
            healthy_us: STANDBY_DORMANT_AFTER_US,
            rtt_strikes: 0,
            next_check_us: 0,
            trust: LinkSet::default(),
            trust_until_us: 0,
            manual_shares: false,
            wakes: 0,
            trusted: 0,
        }
    }
}

impl Uplink {
    fn is_cellular(&self, slot: u8) -> bool {
        self.link(slot)
            .is_some_and(|l| l.kind == LinkKind::Cellular)
    }

    /// Whether `slot` is a silent standby link now (only cellular ones).
    pub(super) fn muted(&self, slot: u8) -> bool {
        self.standby.dormant.is_some_and(|p| p != slot) && self.is_cellular(slot)
    }

    /// The dormant primary, if it still exists.
    pub(super) fn dormant_primary(&self) -> Option<u8> {
        self.standby.dormant.filter(|&p| self.link(p).is_some())
    }

    /// Whether `link_id` is a silent standby link now: it sends nothing,
    /// and is not dead for the `LINK_HELLO` rules.
    pub fn link_dormant(&self, link_id: u8) -> bool {
        self.slot_of(link_id).is_some_and(|s| self.muted(s))
    }

    /// Whether the standby links are silent now.
    pub fn standby_dormant(&self) -> bool {
        self.standby.dormant.is_some()
    }

    /// Dormant to awake changes since the start.
    pub fn standby_wakes(&self) -> u64 {
        self.standby.wakes
    }

    /// The next health check (switch on, two or more links).
    pub(super) fn standby_next_us(&self) -> Option<u64> {
        (self.power.standby_silent && self.link_count() >= 2).then_some(self.standby.next_check_us)
    }

    /// The probe interval of `slot` when `primary` is the primary (only
    /// given with the switch on).
    pub(super) fn probe_interval_us(&self, slot: u8, primary: Option<u8>) -> u64 {
        match primary {
            Some(p) if p != slot => MIN_LINK_PROBE_INTERVAL_US,
            _ => self.power.link_probe_interval_us,
        }
    }

    /// A link is removed: a dormant primary that goes wakes the rest (no
    /// clock here, so no optimistic trust and no back-off; the others
    /// probe at once).
    pub(super) fn standby_on_remove(&mut self, slot: u8) {
        if self.standby.dormant == Some(slot) {
            self.standby_wake(slot, 0);
        }
    }

    /// Whether the primary `p` may go dormant (see the module docs).
    fn may_go_dormant(&self, p: u8) -> bool {
        !self.is_cellular(p)
            && (0..MAX_LINKS as u8).any(|s| s != p && self.is_cellular(s))
            && !self.standby.manual_shares
            && self.limits.iter().all(|&(_, pct)| pct >= 100)
    }

    /// The health check, at most every [`STANDBY_CHECK_US`].
    pub(super) fn standby_check(&mut self, now_us: u64) {
        if !self.power.standby_silent {
            return;
        }
        if self.link_count() < 2 {
            self.standby.dormant = None;
            self.standby.healthy_since = None;
            return;
        }
        if now_us < self.standby.next_check_us {
            return;
        }
        self.standby.next_check_us = now_us + STANDBY_CHECK_US;
        let p = self.primary_slot(now_us);
        let Some(l) = self.link(p) else { return };
        let stale = self
            .proof(l)
            .is_none_or(|t| now_us.saturating_sub(t) >= self.link_timeout_us);
        let rtt_high = l.rtt.samples() > 0
            && l.rtt_now_us(now_us).is_some_and(|r| {
                r > STANDBY_WAKE_RTT_FACTOR * l.rtt.srtt_us() + STANDBY_WAKE_RTT_MARGIN_US
            });
        let lossy = l.loss_permille() >= STANDBY_WAKE_LOSS_PERMILLE;
        let p_video = l.stats.video_sent;
        let all_video = self.video_originals;
        let may = self.may_go_dormant(p);
        let s = &mut self.standby;
        // A new primary starts its measures afresh.
        if s.healthy_since.is_some_and(|(_, hp, ..)| hp != p) {
            s.healthy_since = None;
            s.rtt_strikes = 0;
        }
        s.rtt_strikes = if rtt_high {
            s.rtt_strikes.saturating_add(1)
        } else {
            0
        };
        if !(stale || lossy || s.rtt_strikes >= STANDBY_WAKE_RTT_CHECKS) {
            if s.dormant.is_none() {
                let (since, _, v0, all0) = *s
                    .healthy_since
                    .get_or_insert((now_us, p, p_video, all_video));
                if !may {
                    s.healthy_since = None;
                } else if now_us - since >= s.healthy_us {
                    let all = all_video.saturating_sub(all0);
                    if all == 0
                        || p_video.saturating_sub(v0) * 1000 >= STANDBY_MIN_VIDEO_PERMILLE * all
                    {
                        s.dormant = Some(p);
                        s.dormant_since_us = now_us;
                    } else {
                        // The stream needed the other links: measure again.
                        s.healthy_since = Some((now_us, p, p_video, all_video));
                    }
                }
            }
            return;
        }
        s.healthy_since = None;
        if s.dormant.is_some() {
            let dormant_us = now_us.saturating_sub(s.dormant_since_us);
            if dormant_us < STANDBY_QUICK_WAKE_US {
                s.healthy_us = (s.healthy_us * 2).min(STANDBY_DORMANT_AFTER_MAX_US);
            } else if dormant_us >= STANDBY_BACKOFF_RESET_US {
                s.healthy_us = STANDBY_DORMANT_AFTER_US;
            }
            self.standby_wake(p, now_us);
        }
        if stale && now_us < self.standby.trust_until_us {
            self.trust_woken(now_us);
        }
    }

    fn standby_wake(&mut self, primary: u8, now_us: u64) {
        // The slots that were silent.
        let mut trust = LinkSet::default();
        for slot in 0..MAX_LINKS as u8 {
            if slot != primary && self.muted(slot) {
                trust.insert(slot);
            }
        }
        let s = &mut self.standby;
        s.dormant = None;
        s.healthy_since = None;
        s.rtt_strikes = 0;
        s.wakes += 1;
        s.trust_until_us = now_us + STANDBY_TRUST_US;
        s.trust = trust;
    }

    /// Optimistic failover: the woken links not alive yet that had a round
    /// trip before they went silent count as proven now (once per wake).
    fn trust_woken(&mut self, now_us: u64) {
        let latest = self.latest_slot();
        let trust = std::mem::take(&mut self.standby.trust);
        for slot in trust.iter() {
            if self.alive_slot(slot, latest, now_us) {
                continue;
            }
            if let Some(l) = self.link_mut(slot).filter(|l| l.last_rt_us.is_some()) {
                l.last_rt_us = Some(now_us);
                self.standby.trusted += 1;
            }
        }
    }
}
