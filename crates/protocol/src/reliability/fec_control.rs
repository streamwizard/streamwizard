//! Server-driven FEC parity (architecture §4.5, SWIRL-45 §6 item 5,
//! SWIRL-281). Sans-IO, µs on the session clock. The ingest runs it per
//! session; the protocol simulation runs the same rule.
//!
//! FEC goes on only when NACK alone has too little room: fewer than
//! [`NACK_ROUNDS`] repair rounds fit in the budget,
//! `budget − 2 × window − RTT/2 < 4 × (1.25 × RTT + window)`, **and** the
//! loss is surely at least [`MIN_LOSS`] (SWIRL-321/322): on the last
//! [`SHORT_WINDOW_US`] or on [`LOSS_WINDOW_US`], at least [`MIN_LOST`] seqs
//! lost and the lower bound `p − Z·√(p(1−p)/n)` ([`Z`], `p` = lost / `n`
//! expected) at least [`MIN_LOSS`]. For this bound one seq gap counts at
//! most [`BURST_CAP`] lost: a burst is one episode, not independent losses.
//! Both windows keep running totals. The short window turns FEC on about
//! 0.45–0.7 s after a 5 % onset (with the link-drop hold below); the bound keeps one early loss or 0.3–0.4 %
//! background loss from turning it on. Once on, it stays on while the
//! plain 5 s loss is at least [`MIN_LOSS`] (hysteresis: a lower bar than
//! the on-bar) and goes off only after [`OFF_HOLD_US`] below that.
//!
//! The parity is `6 × loss` (chosen from the
//! simulation: 4 × lost 7/min at U5), clamped to [`MIN_PCT`]..=[`MAX_PCT`]
//! and rounded to [`PCT_STEP`]. `loss` is the larger point estimate of the
//! windows whose bound passes, else (staying on) the 5 s one.
//!
//! Loss is counted before repair: originals missing at first sight (a
//! `seq` gap), minus the ones that arrive later as reordered originals (a
//! lower `tx_counter` than the newest seq's). Retransmits and seqs FEC
//! rebuilt never arrive as originals, so they stay lost. Not counted: a
//! seq gap that ends an arrival gap of [`ARRIVAL_GAP_US`] or more on all
//! links, and anything while the bitrate controller is congested (its loss
//! is the controller's to fix).
//!
//! Link drops (SWIRL-323): on a bond the other links keep delivering while
//! one drops, so its seqs show up as gaps. A seq gap is held
//! [`GAP_HOLD_US`] plus the delay spread of the links (the RTT difference
//! of the slowest and fastest, set by the caller, at most
//! [`MAX_SPREAD_US`]: a slow link's last packets arrive after the fast link
//! shows the gap) before it counts; late originals in that time take their
//! seq out of it. Its missing seqs do not count at all (its delivered ones
//! do) when a steady link is silent around it: a silence of at least
//! [`ARRIVAL_GAP_US`], ongoing at the end of the hold or ended at most
//! [`ARRIVAL_GAP_US`] before the gap, on a link that delivered without a
//! gap of [`STEADY_GAP_US`] for at least [`STEADY_US`] before it. An
//! ongoing silence hides gaps seen up to `max(DROP_LOOKBACK_US, 300 ms +
//! 2 × RTT + 100 ms)` after the link's last arrival (SWIRL-328): the
//! sender stops using a link 300 ms after its last probe reply, so a
//! dropped link's last seqs show as gaps up to about 300 ms + 2 × RTT
//! after it (each a 1-seq gap, so a few leaked would turn FEC on). The RTT
//! is the one [`FecControl::update`] gets. So a sparse or
//! bursty link (pauses of 100 ms or more in every 200 ms) does not hide
//! loss with its pauses. Copies count for a link's arrivals
//! ([`FecControl::on_link_arrival`]), so a link that carries only copies is
//! steady too. FEC cannot help a link drop. Cost: real loss counts the
//! hold later, so FEC turns on that much later. Known limits: a steady
//! link that is parked or dropped hides real loss on the other links for
//! up to that lookback (1 s at 300 ms RTT, at most [`LOSS_WINDOW_US`],
//! after which a silent link is forgotten); a link that drops again within
//! [`STEADY_US`] of coming back is not steady yet, so that drop counts as
//! loss.

use std::collections::{HashMap, VecDeque};

pub const NACK_ROUNDS: u64 = 4;
/// Parity per loss: `6 × loss`.
pub const PARITY_FACTOR: f64 = 6.0;
/// Loss window.
pub const LOSS_WINDOW_US: u64 = 5_000_000;
/// Short loss window, for a fast turn-on.
pub const SHORT_WINDOW_US: u64 = 1_000_000;
/// Lost seqs a window needs to turn FEC on.
pub const MIN_LOST: i64 = 8;
/// Lost seqs one seq gap counts for the turn-on, at most: a burst is one
/// episode (a short stall FEC cannot rebuild), not independent losses.
pub const BURST_CAP: u32 = 4;
/// Standard deviations below the loss estimate the turn-on bound sits.
pub const Z: f64 = 3.0;
/// A seq gap after this much silence is a link drop, not loss.
pub const ARRIVAL_GAP_US: u64 = 100_000;
/// FEC stays on this long after the on-conditions stopped holding.
pub const OFF_HOLD_US: u64 = 5_000_000;
/// Loss that turns FEC on (lower bound) and keeps it on (5 s estimate).
pub const MIN_LOSS: f64 = 0.005;
pub const MIN_PCT: u8 = 10;
pub const MAX_PCT: u8 = 40;
/// Parity steps, so small loss changes do not send a `FEEDBACK` each.
pub const PCT_STEP: u8 = 5;
/// A seq gap waits this long before it counts (see the module docs).
pub const GAP_HOLD_US: u64 = 130_000;
/// Delay spread added to the hold, at most.
pub const MAX_SPREAD_US: u64 = 300_000;
/// A gap this long ends a link's steady run.
pub const STEADY_GAP_US: u64 = ARRIVAL_GAP_US;
/// A link silence is a drop only after a steady run this long.
pub const STEADY_US: u64 = 200_000;
/// A silent link hides gaps seen up to this long after its last arrival,
/// at least (more at a high RTT: [`FecControl::lookback_us`]).
pub const DROP_LOOKBACK_US: u64 = 1_000_000;
/// The sender's link timeout (`sender::links::DEFAULT_LINK_TIMEOUT_US`).
const SENDER_LINK_TIMEOUT_US: u64 = 300_000;
/// Seqs counted lost remembered for reordering, at most.
const MAX_MISSING: usize = 8192;

/// A seq gap or a late original.
#[derive(Debug, Clone, Copy)]
struct Event {
    t: u64,
    expected: u64,
    /// Late originals give -1.
    lost: i64,
    /// `lost` with at most [`BURST_CAP`] per gap.
    capped: i64,
}

/// A seq gap in its hold; `event.t` is when it was seen.
#[derive(Debug, Clone, Copy)]
struct Held {
    event: Event,
    /// When the hold ends (never before an earlier gap's: first in, first
    /// out).
    end: u64,
    /// First missing seq; `event.lost` of `event.expected - 1` still missing.
    first: u32,
}

/// The `DATA` arrivals of one link.
#[derive(Debug, Clone, Copy)]
struct Link {
    last_us: u64,
    /// Start of the run without a [`STEADY_GAP_US`] gap.
    steady_since_us: u64,
    /// The last silence that was a drop (see [`Link::steady`]):
    /// `(start, end)`.
    silence: Option<(u64, u64)>,
}

impl Link {
    /// The link was steady up to its last arrival: a silence from there is
    /// a drop.
    fn steady(&self) -> bool {
        self.last_us - self.steady_since_us >= STEADY_US
    }
}

/// Running totals of a window.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Sums {
    expected: u64,
    lost: i64,
    capped: i64,
}

impl Sums {
    fn add(&mut self, e: Event) {
        self.expected += e.expected;
        self.lost += e.lost;
        self.capped += e.capped;
    }

    fn sub(&mut self, e: Event) {
        self.expected -= e.expected;
        self.lost -= e.lost;
        self.capped -= e.capped;
    }
}

/// See the module docs.
#[derive(Debug, Clone, Default)]
pub struct FecControl {
    events: VecDeque<Event>,
    /// Totals over `events` ([`LOSS_WINDOW_US`]) and over
    /// `events[short_start..]` ([`SHORT_WINDOW_US`]).
    long: Sums,
    short: Sums,
    short_start: usize,
    /// Seqs counted lost: when, and whether in the capped count.
    missing: HashMap<u32, (u64, bool)>,
    newest: Option<(u32, u64)>,
    last_arrival_us: Option<u64>,
    held: VecDeque<Held>,
    /// Added to [`GAP_HOLD_US`] (see [`FecControl::set_delay_spread_us`]).
    spread_us: u64,
    /// The last [`FecControl::update`]'s RTT, for the drop lookback.
    rtt_us: u64,
    /// Per link id; pruned after [`LOSS_WINDOW_US`] of silence (at most
    /// 256 by the `u8` id anyway).
    links: HashMap<u8, Link>,
    pct: u8,
    below_since_us: Option<u64>,
    /// FEC was on at some point in this session.
    was_on: bool,
}

impl FecControl {
    /// The parity the `FEEDBACK` carries, % (0: off).
    pub fn pct(&self) -> u8 {
        self.pct
    }

    /// The `fec_parity_pct` a `FEEDBACK` carries: none until FEC was on
    /// once in this session (so a session without FEC sends the `FEEDBACK`
    /// of a phone that predates the field), then the parity, 0 included.
    pub fn feedback_field(&self) -> Option<u8> {
        self.was_on.then_some(self.pct)
    }

    /// Loss over the 5 s window, 0..=1 (point estimate).
    pub fn loss(&self) -> f64 {
        point(self.long.expected, self.long.lost)
    }

    fn push(&mut self, e: Event) {
        self.events.push_back(e);
        self.long.add(e);
        self.short.add(e);
    }

    /// The delay spread of the alive links (slowest − fastest RTT), µs;
    /// capped at [`MAX_SPREAD_US`]. 0 on a single link.
    pub fn set_delay_spread_us(&mut self, spread_us: u64) {
        self.spread_us = spread_us.min(MAX_SPREAD_US);
    }

    /// Any `DATA` on link `link`, copies included: the link's liveness.
    /// [`FecControl::on_data`] calls it itself.
    pub fn on_link_arrival(&mut self, arrival_us: u64, link: u8) {
        let l = self.links.entry(link).or_insert(Link {
            last_us: arrival_us,
            steady_since_us: arrival_us,
            silence: None,
        });
        let Some(gap) = arrival_us.checked_sub(l.last_us).filter(|&g| g > 0) else {
            return;
        };
        if gap >= ARRIVAL_GAP_US && l.steady() {
            l.silence = Some((l.last_us, arrival_us));
        }
        if gap >= STEADY_GAP_US {
            l.steady_since_us = arrival_us;
        }
        l.last_us = arrival_us;
    }

    /// One original or retransmit `DATA` (not a copy from another link),
    /// on link `link`.
    pub fn on_data(
        &mut self,
        arrival_us: u64,
        link: u8,
        seq: u32,
        tx_counter: u64,
        congested: bool,
    ) {
        let gap = self
            .last_arrival_us
            .map_or(0, |t| arrival_us.saturating_sub(t));
        self.last_arrival_us = Some(arrival_us);
        self.on_link_arrival(arrival_us, link);
        self.flush(arrival_us);
        let Some((newest, counter)) = self.newest else {
            self.newest = Some((seq, tx_counter));
            return;
        };
        let d = seq.wrapping_sub(newest) as i32;
        if d > 0 {
            self.newest = Some((seq, tx_counter));
            if gap >= ARRIVAL_GAP_US || congested {
                return;
            }
            let d = d as u32;
            if d as usize > MAX_MISSING {
                // A seq jump (like the gap tracker's reset): not loss.
                self.missing.clear();
                return;
            }
            let end = (arrival_us + GAP_HOLD_US + self.spread_us)
                .max(self.held.back().map_or(0, |h| h.end));
            self.held.push_back(Held {
                end,
                event: Event {
                    t: arrival_us,
                    expected: u64::from(d),
                    lost: i64::from(d) - 1,
                    capped: i64::from((d - 1).min(BURST_CAP)),
                },
                first: newest.wrapping_add(1),
            });
            if self.missing.len() + d as usize > MAX_MISSING {
                self.missing.clear();
            }
            for i in 1..d {
                let capped = i <= BURST_CAP;
                self.missing
                    .insert(newest.wrapping_add(i), (arrival_us, capped));
            }
        } else if d < 0
            && tx_counter < counter
            && let Some((_, capped)) = self.missing.remove(&seq)
        {
            // An original that was only late: out of its held gap, or
            // counted back.
            if let Some(h) = self
                .held
                .iter_mut()
                .find(|h| (seq.wrapping_sub(h.first) as u64) < h.event.expected - 1)
            {
                h.event.lost -= 1;
                h.event.capped -= i64::from(capped);
                return;
            }
            self.push(Event {
                t: arrival_us,
                expected: 0,
                lost: -1,
                capped: -i64::from(capped),
            });
        }
    }

    /// How long after a silent link's last arrival its silence hides gaps:
    /// the sender gives up on it [`SENDER_LINK_TIMEOUT_US`] after its last
    /// probe reply, so its last seqs show as gaps up to about that + 2 ×
    /// RTT (+ 100 ms jitter); at least [`DROP_LOOKBACK_US`].
    fn lookback_us(&self) -> u64 {
        (SENDER_LINK_TIMEOUT_US + 2 * self.rtt_us + 100_000).max(DROP_LOOKBACK_US)
    }

    /// Counts the seq gaps whose hold ended by `now_us`, except link drops.
    fn flush(&mut self, now_us: u64) {
        let lookback = self.lookback_us();
        while let Some(h) = self.held.pop_front_if(|h| h.end <= now_us) {
            let (seen, end) = (h.event.t, h.end);
            let drop = self.links.values().any(|l| {
                let ongoing = end.saturating_sub(l.last_us) >= ARRIVAL_GAP_US
                    && l.steady()
                    && l.last_us + lookback >= seen;
                ongoing || l.silence.is_some_and(|(_, e)| e + ARRIVAL_GAP_US >= seen)
            });
            if drop {
                for i in 0..h.event.expected as u32 - 1 {
                    self.missing.remove(&h.first.wrapping_add(i));
                }
                // The seqs that did arrive still count as expected.
                self.push(Event {
                    t: end,
                    expected: h.event.expected - h.event.lost as u64,
                    lost: 0,
                    capped: 0,
                });
            } else {
                self.push(Event { t: end, ..h.event });
            }
        }
    }

    /// Runs the rule; `Some(pct)` when the parity changed. `rtt_us`: the
    /// lowest-RTT alive link's; `window_us`: the reorder window.
    pub fn update(
        &mut self,
        now_us: u64,
        budget_us: u64,
        rtt_us: u64,
        window_us: u64,
    ) -> Option<u8> {
        self.rtt_us = rtt_us;
        self.links
            .retain(|_, l| l.last_us + LOSS_WINDOW_US >= now_us);
        self.flush(now_us);
        let short_cut = now_us.saturating_sub(SHORT_WINDOW_US);
        while let Some(&e) = self
            .events
            .get(self.short_start)
            .filter(|e| e.t < short_cut)
        {
            self.short.sub(e);
            self.short_start += 1;
        }
        let cutoff = now_us.saturating_sub(LOSS_WINDOW_US);
        while let Some(e) = self.events.pop_front_if(|e| e.t < cutoff) {
            self.long.sub(e);
            // Normally already out of the short window (its cut is later).
            if self.short_start == 0 {
                self.short.sub(e);
            } else {
                self.short_start -= 1;
            }
        }
        self.missing.retain(|_, (t, _)| *t >= cutoff);
        let sure = [self.short, self.long]
            .into_iter()
            .filter(|w| sure_loss(w.expected, w.capped))
            .map(|w| point(w.expected, w.lost))
            .reduce(f64::max);
        let long = self.loss();
        let stay = (self.pct > 0 && long >= MIN_LOSS).then_some(long);
        let loss = sure
            .or(stay)
            .filter(|_| few_rounds(budget_us, rtt_us, window_us));
        let want = if let Some(loss) = loss {
            self.below_since_us = None;
            // A step only when the loss moved a whole step: the estimate
            // near a rounding edge would flip the parity every few updates.
            let raw = PARITY_FACTOR * loss * 100.0;
            if self.pct > 0 && (raw - f64::from(self.pct)).abs() < f64::from(PCT_STEP) {
                self.pct
            } else {
                parity_pct(loss)
            }
        } else if self.pct > 0 {
            let since = *self.below_since_us.get_or_insert(now_us);
            if now_us.saturating_sub(since) >= OFF_HOLD_US {
                0
            } else {
                self.pct
            }
        } else {
            0
        };
        if want == self.pct {
            return None;
        }
        self.pct = want;
        self.was_on |= want > 0;
        if want == 0 {
            self.below_since_us = None;
        }
        Some(want)
    }
}

/// Point estimate of `lost` of `e` expected, 0..=1.
fn point(e: u64, l: i64) -> f64 {
    if e == 0 {
        0.0
    } else {
        (l.max(0) as f64 / e as f64).min(1.0)
    }
}

/// The window's loss is surely at least [`MIN_LOSS`]: [`MIN_LOST`] lost
/// and the lower bound `p − Z·√(p(1−p)/n)` at least [`MIN_LOSS`] (`l`:
/// the capped count).
fn sure_loss(e: u64, l: i64) -> bool {
    let p = point(e, l);
    l >= MIN_LOST && p - Z * (p * (1.0 - p) / e as f64).sqrt() >= MIN_LOSS
}

/// Fewer than [`NACK_ROUNDS`] NACK rounds fit in the budget.
pub fn few_rounds(budget_us: u64, rtt_us: u64, window_us: u64) -> bool {
    let room = budget_us.saturating_sub(2 * window_us + rtt_us / 2);
    room < NACK_ROUNDS * (rtt_us + rtt_us / 4 + window_us)
}

/// [`PARITY_FACTOR`] × loss in %, clamped and rounded to [`PCT_STEP`].
pub fn parity_pct(loss: f64) -> u8 {
    let pct = (PARITY_FACTOR * loss * 100.0 / f64::from(PCT_STEP)).round() * f64::from(PCT_STEP);
    (pct as u8).clamp(MIN_PCT, MAX_PCT)
}

#[cfg(test)]
impl FecControl {
    /// `(long, short)` counted afresh, as of the last `update(now_us)`.
    fn recount(&self, now_us: u64) -> (Sums, Sums) {
        let short_cut = now_us.saturating_sub(SHORT_WINDOW_US);
        let mut sums = (Sums::default(), Sums::default());
        for &e in &self.events {
            sums.0.add(e);
            if e.t >= short_cut {
                sums.1.add(e);
            }
        }
        sums
    }
}

#[cfg(test)]
mod tests;
