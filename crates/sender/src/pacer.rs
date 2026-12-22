//! Send pacing for `DATA` (architecture §4.5 "Pacing", SWIRL-135): a token
//! bucket in packets, so a frame's fragments do not leave in one burst that
//! overflows a cellular modem queue.
//!
//! Sans-IO, like the rest of [`crate::uplink`]: every call takes `now_us`
//! (the sender clock) and nothing here sleeps or reads a clock. The
//! [`Uplink`](crate::Uplink) owns one [`Pacer`] and asks it before each
//! `DATA` datagram (new media and retransmits alike); `LINK_HELLO` and
//! `PROBE` never ask.
//!
//! **Rule.** The bucket holds at most [`PacingConfig::burst_packets`] tokens
//! (4) and refills at the current speed. A send takes one token. The speed
//! is set whenever new work arrives (a frame queued, retransmits queued):
//!
//! ```text
//! speed = min(max(waiting / drain_target, floor_percent × measured), top)
//! ```
//!
//! - `waiting / drain_target`: everything waiting drains in 8 ms;
//! - `measured`: `DATA` datagrams sent in the last ~1 s ([`RateMeter`]), so
//!   the speed never falls below 1.5 × what the stream needs;
//! - `top`: [`PacingConfig::max_packets_per_ms`] (4 per ms), or the rate
//!   from [`Pacer::set_rate_kbps`] when one is set.
//!
//! **Repair back-off (SWIRL-285).** While no rate is set, a retransmit
//! that the ingest NACKs again was lost on the way when it went more than
//! `1.5 × RTT + 2 ms` ago, on a link that heard from the ingest since then
//! (`RTT`: the largest SRTT of the links it went on), as part of a burst
//! larger than the bucket (more than [`PacingConfig::burst_packets`]
//! retransmits waiting when it went; a lone retransmit lost again is a frame
//! the network keeps eating, not a flood). Then the retransmits' top speed
//! `rtx` halves, but never below `(floor_percent − 100) ×` the measured
//! rate of originals (0.5 ×; at least 0.1 ×). It is a second bucket of the
//! same depth that only retransmits take from, on top of the shared one
//! (SWIRL-337), and while backed off the shared speed is at most
//!
//! ```text
//! rtx + max(media waiting / drain_target, floor_percent × originals)
//! ```
//!
//! so retransmits add at most `rtx` to what media needs alone: with no
//! media backlog the total stays at `rtx + 1.5 ×` the stream (2 × at the
//! floor), and a media backlog (a keyframe) drains as it would without a
//! repair (SWIRL-319). Media never waits for the back-off. (A cap on the
//! shared bucket while retransmits waited, SWIRL-319, let retransmits
//! NACKed again and again hold new media back until it went stale; one at
//! `rtx + 1.5 ×` the stream, without the backlog term, still did after a
//! CPU stall, which earns no credit.) At most one halving per RTT: only a
//! retransmit sent at least one RTT after the last change counts (the ones
//! sent just after it still sit behind the flood). When no lost retransmit
//! changed it for [`BACKOFF_HOLD_US`], the top speed doubles, up to
//! automatic, also while retransmits wait (late ones behind media in a
//! full queue would otherwise ratchet it to the floor).
//!
//! Credit accrues with time but is capped at the bucket depth, also after a
//! late wake-up. So in any 1 ms there are at most `burst + top × 1 ms`
//! sends: 8 with the defaults ([`PacingConfig::max_packets_in_1ms`]).
//! Speeds in kbit/s count every datagram as a full [`PACKET_BYTES`].

use std::collections::BTreeMap;

use protocol::MAX_DATAGRAM;

/// Bucket depth in packets.
pub const DEFAULT_BURST_PACKETS: u32 = 4;
/// Top speed in packets per millisecond (4 × 1200 B per ms ≈ 38 Mbit/s).
pub const DEFAULT_MAX_PACKETS_PER_MS: u32 = 4;
/// Waiting packets should drain within this time.
pub const DEFAULT_DRAIN_TARGET_US: u64 = 8_000;
/// The speed never falls below this percentage of the measured send rate.
pub const DEFAULT_FLOOR_PERCENT: u32 = 150;
/// A waiting (not started) frame older than `min(latency / 4, this)` is
/// dropped.
pub const DEFAULT_MAX_WAIT_US: u64 = 500_000;
/// What one datagram counts for when a speed is given in kbit/s: a full
/// datagram, so the real wire rate stays at or below the stated one.
pub const PACKET_BYTES: u64 = MAX_DATAGRAM as u64;

/// The repair back-off doubles once no lost retransmit changed it for this
/// long.
pub const BACKOFF_HOLD_US: u64 = 1_000_000;
/// Wake coalescing (SWIRL-373): the sender thread may wake up to this long
/// after the next token, so it sends a few datagrams per wake instead of
/// one. 2 ms: a quarter of the drain target and a tenth of an audio frame,
/// well inside the ingest's jitter buffer; ~3 tokens accrue in it at the
/// usual 1–3 packets/ms.
pub const WAKE_QUANTUM_US: u64 = 2_000;
/// How late a coalesced wake may come without losing credit: the bucket
/// keeps room for this much refill ([`Pacer::batch_send_us`]). 500 µs
/// covers the timer slack seen with a wake per token (up to three tokens
/// at the top speed).
pub const LATE_WAKE_US: u64 = 500;
/// Retransmit send times kept for the lost-retransmit check.
const RTX_SENT_MAX: usize = 8192;

/// Window of the send-rate meter.
const METER_WINDOW_US: u64 = 1_000_000;
/// Slots of the meter (10 ms each).
const METER_SLOTS: usize = 100;
const METER_SLOT_US: u64 = METER_WINDOW_US / METER_SLOTS as u64;
/// One packet in bucket units. With this unit, the refill per microsecond
/// is the speed in packets per second, so integer arithmetic is exact.
const TOKEN: u64 = 1_000_000;

/// Pacing settings, part of [`SenderConfig`](crate::SenderConfig).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PacingConfig {
    /// `false`: every `DATA` datagram goes out as soon as it exists, as
    /// before SWIRL-135 (for comparison in tests). Frames are still queued
    /// and started in order, so seqs and counters behave the same.
    pub enabled: bool,
    /// Bucket depth: packets that may go back to back after a pause.
    pub burst_packets: u32,
    /// Top speed in packets per ms while no rate is set
    /// ([`Pacer::set_rate_kbps`] 0).
    pub max_packets_per_ms: u32,
    /// Waiting packets drain within this time if the top speed allows.
    pub drain_target_us: u64,
    /// The speed is at least this percentage of the measured send rate of
    /// the last second.
    pub floor_percent: u32,
    /// Upper bound of the age limit for waiting frames; the limit is
    /// `min(latency / 4, max_wait_us)`.
    pub max_wait_us: u64,
}

impl Default for PacingConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            burst_packets: DEFAULT_BURST_PACKETS,
            max_packets_per_ms: DEFAULT_MAX_PACKETS_PER_MS,
            drain_target_us: DEFAULT_DRAIN_TARGET_US,
            floor_percent: DEFAULT_FLOOR_PERCENT,
            max_wait_us: DEFAULT_MAX_WAIT_US,
        }
    }
}

impl PacingConfig {
    /// Pacing off: the old behaviour (everything at once).
    pub fn off() -> Self {
        Self {
            enabled: false,
            ..Self::default()
        }
    }

    /// The guarantee while no rate is set: at most this many `DATA`
    /// datagrams (new and retransmits together) in any 1 ms. 8 with the
    /// defaults.
    pub fn max_packets_in_1ms(&self) -> u32 {
        self.burst_packets
            .max(1)
            .saturating_add(self.max_packets_per_ms.max(1))
    }

    /// How long a frame may wait before it starts sending:
    /// `min(latency / 4, max_wait_us)`.
    pub fn max_wait_for(&self, latency_us: u64) -> u64 {
        (latency_us / 4).min(self.max_wait_us)
    }
}

/// `DATA` datagrams sent over the last ~1 s, in 10 ms slots.
#[derive(Debug, Clone)]
pub struct RateMeter {
    slots: [u32; METER_SLOTS],
    /// Slot number (`now / METER_SLOT_US`) of the newest slot.
    head: u64,
    total: u64,
}

impl Default for RateMeter {
    fn default() -> Self {
        Self {
            slots: [0; METER_SLOTS],
            head: 0,
            total: 0,
        }
    }
}

impl RateMeter {
    fn advance(&mut self, now_us: u64) {
        let slot = now_us / METER_SLOT_US;
        if slot <= self.head {
            return;
        }
        let steps = (slot - self.head).min(METER_SLOTS as u64);
        for i in 1..=steps {
            let k = ((self.head + i) % METER_SLOTS as u64) as usize;
            self.total -= u64::from(self.slots[k]);
            self.slots[k] = 0;
        }
        self.head = slot;
    }

    /// Counts one datagram sent at `now_us`.
    pub fn add(&mut self, now_us: u64) {
        self.advance(now_us);
        let k = (self.head % METER_SLOTS as u64) as usize;
        self.slots[k] = self.slots[k].saturating_add(1);
        self.total += 1;
    }

    /// Datagrams per second over the window ending at `now_us`.
    pub fn rate_pps(&mut self, now_us: u64) -> u64 {
        self.advance(now_us);
        self.total * 1_000_000 / METER_WINDOW_US
    }
}

/// The token bucket. See the module docs.
#[derive(Debug, Clone)]
pub struct Pacer {
    config: PacingConfig,
    /// Top speed from the config, packets per second.
    default_cap_pps: u64,
    /// Current top speed (config or [`Self::set_rate_kbps`]).
    cap_pps: u64,
    /// Rate set by [`Self::set_rate_kbps`], 0 = automatic.
    rate_kbps: u32,
    /// Current speed, packets per second (refill per microsecond).
    speed_pps: u64,
    /// In [`TOKEN`] units, at most `burst × TOKEN`.
    tokens: u64,
    depth: u64,
    /// Time of the last refill.
    last_us: Option<u64>,
    meter: RateMeter,
    /// Originals only: the stream's own rate, the back-off floor.
    stream_meter: RateMeter,
    /// Retransmits' top speed from the repair back-off, packets per second.
    backoff_pps: Option<u64>,
    /// Time of the last change of the back-off.
    backoff_at_us: u64,
    /// The retransmits' own bucket ([`TOKEN`] units, at most `depth`),
    /// asked only under the back-off, refilled at `rtx_pps`.
    rtx_tokens: u64,
    rtx_pps: u64,
    /// Extended seq → time its last retransmit went, its link slots
    /// (bits), and whether it went in a burst.
    rtx_sent: BTreeMap<u64, (u64, u8, bool)>,
    /// The newest extended seq retransmitted, the reference for extending.
    rtx_high: Option<u64>,
    /// [`WAKE_QUANTUM_US`] unless a power test sets another
    /// ([`crate::PowerConfig::wake_quantum_us`]).
    wake_quantum_us: u64,
}

impl Pacer {
    /// Starts with a full bucket at the top speed (no slow start: the
    /// drain target needs no history).
    pub fn new(config: PacingConfig) -> Self {
        let default_cap_pps = u64::from(config.max_packets_per_ms.max(1)) * 1000;
        let depth = u64::from(config.burst_packets.max(1)) * TOKEN;
        Self {
            config,
            default_cap_pps,
            cap_pps: default_cap_pps,
            rate_kbps: 0,
            speed_pps: default_cap_pps,
            tokens: depth,
            depth,
            last_us: None,
            meter: RateMeter::default(),
            stream_meter: RateMeter::default(),
            backoff_pps: None,
            backoff_at_us: 0,
            rtx_tokens: depth,
            rtx_pps: default_cap_pps,
            rtx_sent: BTreeMap::new(),
            rtx_high: None,
            wake_quantum_us: WAKE_QUANTUM_US,
        }
    }

    pub fn wake_quantum_us(&self) -> u64 {
        self.wake_quantum_us
    }

    /// See [`crate::PowerConfig::wake_quantum_us`].
    pub fn set_wake_quantum_us(&mut self, us: u64) {
        self.wake_quantum_us = us;
    }

    pub fn config(&self) -> &PacingConfig {
        &self.config
    }

    pub fn enabled(&self) -> bool {
        self.config.enabled
    }

    /// The top wire speed: 0 = automatic (the config's
    /// [`PacingConfig::max_packets_per_ms`]); otherwise the pacer never sends
    /// faster than `kbps` (every datagram counted as [`PACKET_BYTES`]), and
    /// this replaces the default top speed, also when it is higher. The
    /// caller includes its headroom.
    pub fn set_rate_kbps(&mut self, kbps: u32) {
        self.rate_kbps = kbps;
        self.backoff_pps = None;
        self.cap_pps = if kbps == 0 {
            self.default_cap_pps
        } else {
            // kbit/s → packets/s: kbps × 1000 / (8 × PACKET_BYTES).
            (u64::from(kbps) * 1000 / (8 * PACKET_BYTES)).max(1)
        };
        self.speed_pps = self.speed_pps.min(self.cap_pps).max(1);
        self.rtx_pps = self.cap_pps;
    }

    /// The rate from [`Self::set_rate_kbps`], 0 = automatic.
    pub fn rate_kbps(&self) -> u32 {
        self.rate_kbps
    }

    /// Current top speed, packets per second.
    pub fn cap_pps(&self) -> u64 {
        self.cap_pps
    }

    /// Retransmits' top speed from the repair back-off (packets per
    /// second), `None` while automatic or a rate is set.
    pub fn backoff_pps(&self) -> Option<u64> {
        self.backoff_pps
    }

    /// Current speed, packets per second.
    pub fn speed_pps(&self) -> u64 {
        self.speed_pps
    }

    /// Current speed in kbit/s (full datagrams); 0 when pacing is off.
    pub fn speed_kbps(&self) -> u64 {
        if !self.config.enabled {
            return 0;
        }
        self.speed_pps * PACKET_BYTES * 8 / 1000
    }

    /// At most this many `DATA` datagrams in any 1 ms at the current top
    /// speed (8 with the defaults and no rate set).
    pub fn max_packets_in_1ms(&self) -> u64 {
        (self.depth + self.cap_pps * 1000) / TOKEN
    }

    /// Measured send rate (datagrams per second over the last ~1 s).
    pub fn measured_pps(&mut self, now_us: u64) -> u64 {
        self.meter.rate_pps(now_us)
    }

    fn refill(&mut self, now_us: u64) {
        match self.last_us {
            None => self.last_us = Some(now_us),
            Some(last) if now_us > last => {
                let dt = now_us - last;
                let add = dt.saturating_mul(self.speed_pps);
                self.tokens = self.tokens.saturating_add(add).min(self.depth);
                let add = dt.saturating_mul(self.rtx_pps);
                self.rtx_tokens = self.rtx_tokens.saturating_add(add).min(self.depth);
                self.last_us = Some(now_us);
            }
            Some(_) => {}
        }
    }

    /// New work arrived: `media` and `retransmits` `DATA` packets wait.
    /// Sets the speed (see the module docs); between two calls it stays, so
    /// the backlog drains in a straight line.
    pub fn on_backlog(&mut self, media: u64, retransmits: u64, now_us: u64) {
        // Credit up to now accrues at the old speed.
        self.refill(now_us);
        self.lift(now_us);
        let target = self.config.drain_target_us.max(1);
        let drain = |n: u64| n.saturating_mul(1_000_000) / target;
        let floor = self
            .meter
            .rate_pps(now_us)
            .saturating_mul(u64::from(self.config.floor_percent))
            / 100;
        let mut speed = drain(media + retransmits).max(floor).min(self.cap_pps);
        self.rtx_pps = self.repair_cap(now_us);
        if self.backoff_pps.is_some() {
            // Retransmits add at most their own speed to what media needs
            // alone: its backlog in the drain target, at least
            // `floor_percent ×` its rate. Without the backlog term a stall
            // (no credit while stalled) starves media again (SWIRL-337).
            let media = drain(media).max(self.stream_floor(now_us));
            speed = speed.min(self.rtx_pps + media);
        }
        self.speed_pps = speed.max(1);
    }

    /// `floor_percent ×` the originals' rate.
    fn stream_floor(&mut self, now_us: u64) -> u64 {
        self.stream_meter.rate_pps(now_us) * u64::from(self.config.floor_percent) / 100
    }

    /// The retransmits' top speed now: the back-off (not below the repair
    /// floor) or `cap_pps`.
    fn repair_cap(&mut self, now_us: u64) -> u64 {
        match self.backoff_pps {
            Some(b) => b.max(self.repair_floor(now_us)).min(self.cap_pps),
            None => self.cap_pps,
        }
    }

    /// `(floor_percent − 100) ×` the originals' rate, at least 10 % of it
    /// (a floor percentage of 100 or less never stops retransmits).
    fn repair_floor(&mut self, now_us: u64) -> u64 {
        let pct = u64::from(self.config.floor_percent.saturating_sub(100).max(10));
        (self.stream_meter.rate_pps(now_us) * pct / 100).max(1)
    }

    /// A `NACK` arrived: `(start, count)` ranges. A lost retransmit in it
    /// halves the top speed (module docs). `link_rtt(links, t)`: the
    /// largest SRTT of the link slots (bits) a retransmit went on at `t`,
    /// `None` when none of them heard from the ingest since `t` (a
    /// retransmit lost on a silent, dying link says nothing about the
    /// speed).
    pub fn on_nack(
        &mut self,
        ranges: impl IntoIterator<Item = (u32, u16)>,
        link_rtt: impl Fn(u8, u64) -> Option<u64>,
        now_us: u64,
    ) {
        if self.rate_kbps != 0 || !self.config.enabled {
            return;
        }
        let since = self.backoff_pps.map(|_| self.backoff_at_us);
        let lost = ranges.into_iter().any(|(start, count)| {
            let Some(start) = self.extend(start) else {
                return false;
            };
            self.rtx_sent
                .range(start..start + u64::from(count))
                .any(|(_, &(t, links, burst))| {
                    burst
                        && link_rtt(links, t).is_some_and(|rtt| {
                            t + rtt * 3 / 2 + 2_000 <= now_us && since.is_none_or(|h| t >= h + rtt)
                        })
                })
        });
        if lost {
            let cap = self.repair_cap(now_us);
            let floor = self.repair_floor(now_us);
            self.set_backoff(Some((cap / 2).max(floor)), now_us);
        }
    }

    /// The retransmit queue was found empty: see [`Self::lift`].
    pub fn on_repair_idle(&mut self, now_us: u64) {
        self.lift(now_us);
    }

    /// The back-off top speed doubles once no lost retransmit changed it
    /// for [`BACKOFF_HOLD_US`] (cleared once it reaches the automatic top),
    /// also while retransmits wait: late retransmits behind media in a
    /// full queue must not ratchet it down for good.
    fn lift(&mut self, now_us: u64) {
        if let Some(b) = self.backoff_pps
            && now_us >= self.backoff_at_us + BACKOFF_HOLD_US
        {
            // Doubles back step by step: a tight link gets one more halving,
            // not a full flood.
            self.set_backoff((b * 2 < self.cap_pps).then_some(b * 2), now_us);
        }
    }

    fn set_backoff(&mut self, pps: Option<u64>, now_us: u64) {
        // Retransmit credit up to now accrues at the old speed.
        self.refill(now_us);
        self.backoff_pps = pps;
        self.backoff_at_us = now_us;
        self.rtx_pps = self.repair_cap(now_us);
    }

    /// Whether one `DATA` datagram may go now (always with pacing off).
    pub fn ready(&mut self, now_us: u64) -> bool {
        if !self.config.enabled {
            return true;
        }
        self.refill(now_us);
        self.tokens >= TOKEN
    }

    /// Whether a retransmit may go now: [`Self::ready`] and, under the
    /// repair back-off, a token in the retransmits' own bucket.
    pub fn retransmit_ready(&mut self, now_us: u64) -> bool {
        self.ready(now_us) && (self.backoff_pps.is_none() || self.rtx_tokens >= TOKEN)
    }

    /// One original `DATA` datagram goes out now: takes a token (after
    /// [`Self::ready`] said yes) and counts it in the meters.
    pub fn on_sent(&mut self, now_us: u64) {
        self.stream_meter.add(now_us);
        self.take(now_us);
    }

    /// The retransmit of `seq` goes out now on the link slots `links`
    /// (bits), with `waiting` retransmits queued (this one included): like
    /// [`Self::on_sent`], and remembered for the lost-retransmit check of
    /// [`Self::on_nack`]. Only one sent in a burst larger than the bucket
    /// can be lost to a flood the pacer could slow; a lone one lost again
    /// (a frame the network keeps eating) never halves (SWIRL-319).
    pub fn on_retransmit_sent(&mut self, seq: u32, links: u8, waiting: u64, now_us: u64) {
        self.take(now_us);
        self.rtx_tokens = self.rtx_tokens.saturating_sub(TOKEN);
        // The first one starts at 2^32, so extending never goes below 0.
        let ext = self.extend(seq).unwrap_or((1 << 32) + u64::from(seq));
        self.rtx_high = Some(self.rtx_high.map_or(ext, |h| h.max(ext)));
        let burst = waiting > u64::from(self.config.burst_packets);
        self.rtx_sent.insert(ext, (now_us, links, burst));
        if self.rtx_sent.len() > RTX_SENT_MAX {
            self.rtx_sent.pop_first();
        }
    }

    /// `seq` as the extended seq nearest the newest retransmitted one;
    /// `None` before the first retransmit.
    fn extend(&self, seq: u32) -> Option<u64> {
        let h = self.rtx_high?;
        let diff = seq.wrapping_sub(h as u32) as i32;
        Some(h.wrapping_add_signed(i64::from(diff)))
    }

    /// Link slot `slot` now carries another link: retransmits sent on the
    /// old one no longer count as sent on it.
    pub fn forget_slot(&mut self, slot: u8) {
        let bit = 1u8 << slot;
        for (_, links, _) in self.rtx_sent.values_mut() {
            *links &= !bit;
        }
    }

    fn take(&mut self, now_us: u64) {
        self.meter.add(now_us);
        if self.config.enabled {
            self.refill(now_us);
            self.tokens = self.tokens.saturating_sub(TOKEN);
        }
    }

    /// When the next token is there (sender clock). With pacing off, or a
    /// token already there, the time of the last refill (never later than
    /// now).
    pub fn next_send_us(&self) -> u64 {
        let last = self.last_us.unwrap_or(0);
        if !self.config.enabled || self.tokens >= TOKEN {
            return last;
        }
        last + (TOKEN - self.tokens).div_ceil(self.speed_pps.max(1))
    }

    /// When the sender thread should wake to send `waiting` packets
    /// (SWIRL-373): once the bucket holds tokens for all of them, but with
    /// room left for [`LATE_WAKE_US`] of refill (at least one token), and at
    /// most the wake quantum ([`WAKE_QUANTUM_US`]) after [`Self::next_send_us`]. A wake-up up
    /// to that late loses no credit, so the average rate holds; a wake sends
    /// at most the bucket depth, as after any pause, so bursts stay within
    /// [`PacingConfig::burst_packets`]. An undercount only wakes it earlier.
    pub fn batch_send_us(&self, waiting: u64) -> u64 {
        let next = self.next_send_us();
        if !self.config.enabled || self.tokens >= TOKEN {
            return next;
        }
        // Refill per µs is `speed_pps` token units.
        let spare = LATE_WAKE_US.saturating_mul(self.speed_pps).max(TOKEN);
        let fill = self
            .depth
            .saturating_sub(spare)
            .min(waiting.saturating_mul(TOKEN))
            .max(TOKEN);
        if fill <= self.tokens {
            return next;
        }
        let last = self.last_us.unwrap_or(0);
        let filled = last + (fill - self.tokens).div_ceil(self.speed_pps.max(1));
        filled.min(next + self.wake_quantum_us)
    }

    /// When the next retransmit may go: [`Self::next_send_us`], under the
    /// back-off also when the retransmits' own bucket has a token.
    pub fn next_retransmit_us(&self) -> u64 {
        let next = self.next_send_us();
        if self.backoff_pps.is_none() || self.rtx_tokens >= TOKEN {
            return next;
        }
        let last = self.last_us.unwrap_or(0);
        next.max(last + (TOKEN - self.rtx_tokens).div_ceil(self.rtx_pps.max(1)))
    }
}

#[cfg(test)]
mod tests;
