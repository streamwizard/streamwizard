use super::tuning::{HYST_LOOKBACK_US, STANDING_WINDOW_US};
use super::*;

impl Controller {
    pub fn new(tuning: Tuning, limits: Limits) -> Self {
        Self {
            tuning,
            limits,
            wire: wire_bps(limits.start_kbps),
            last_eval: 0,
            hold_until: 0,
            q_at_cut: 0,
            last_cut: None,
            c_last: None,
            data_since: None,
            stall: None,
            link_stall: None,
            last_q: None,
            over_area: None,
            q_hist: VecDeque::new(),
            cuts: 0,
            last_cut_info: None,
            cap: None,
            standing: VecDeque::new(),
            hyst_until: 0,
            hyst_level: 0.0,
        }
    }

    /// Remembers `long` as a standing-queue receive rate at `now` (per
    /// 100 ms bucket, the highest), and forgets those older than 10 s.
    pub(super) fn note_standing(&mut self, now: u64, long: f64) {
        let bucket = now / 100_000 * 100_000;
        match self.standing.back_mut() {
            Some((b, r)) if *b == bucket => *r = r.max(long),
            _ => self.standing.push_back((bucket, long)),
        }
        self.evict_standing(now);
    }

    pub(super) fn evict_standing(&mut self, now: u64) {
        while self
            .standing
            .front()
            .is_some_and(|&(b, _)| b + STANDING_WINDOW_US < now)
        {
            self.standing.pop_front();
        }
    }

    /// At a cut with capacity `cap` (bit/s): the capacity memory and the
    /// hysteresis ([`Tuning::cap_memory_us`], [`Tuning::hyst_band`]).
    pub(super) fn remember_cap(&mut self, now: u64, cap: f64) {
        let c = self.tuning;
        if c.hyst_band > 0.0
            && let Some((at, prev)) = self.cap
        {
            let lookback = if c.cap_memory_us > 0 {
                c.cap_memory_us
            } else {
                HYST_LOOKBACK_US
            };
            if now <= at + lookback && (cap - prev).abs() <= c.hyst_band * cap.max(prev) {
                self.hyst_until = now + c.hyst_hold_us;
                self.hyst_level = (1.0 - c.hyst_band) * cap.min(prev);
            }
        }
        self.cap = Some((now, cap));
    }

    /// The wire rate one growth step of `dt` s at `ramp` reaches from
    /// `base`, with the SWIRL-209 limits (capacity memory, its ceiling,
    /// hysteresis). With them off it is `base × ramp^dt`.
    pub(super) fn grow(&mut self, now: u64, base: f64, ramp: f64, dt: f64) -> f64 {
        let c = self.tuning;
        let mut next = base * ramp.powf(dt);
        if c.cap_memory_us > 0
            && let Some((at, cap)) = self.cap
            && now < at + c.cap_memory_us
        {
            let bound = c.cap_fast_frac * cap;
            let slow = base * c.cap_slow_ramp.powf(dt);
            next = if base >= bound {
                base * ramp.min(c.cap_slow_ramp).powf(dt)
            } else {
                next.min(bound.max(slow))
            };
            if c.cap_ceiling > 0.0 {
                self.evict_standing(now);
                if let Some(top) = self.standing.iter().map(|&(_, r)| r).reduce(f64::max) {
                    next = next.min((c.cap_ceiling * top).max(base));
                }
            }
        }
        if c.hyst_band > 0.0 && now < self.hyst_until {
            next = next.min(self.hyst_level.max(base));
        }
        next
    }

    /// Remembers `q` at `now` for the rise rule and returns the queue at
    /// `now − half window` and `now − window` (`None` while the history
    /// does not reach back that far).
    pub(super) fn rise_history(&mut self, now: u64, q: i64) -> Option<(i64, i64)> {
        let w = self.tuning.q_rise_window_us;
        self.q_hist.push_back((now, q));
        while self.q_hist.len() >= 2 && self.q_hist[1].0 + w <= now {
            self.q_hist.pop_front();
        }
        let at = |t: u64| {
            self.q_hist
                .iter()
                .take_while(|&&(s, _)| s <= t)
                .last()
                .map(|&(_, v)| v)
        };
        let start = now.checked_sub(w)?;
        Some((at(now - w / 2)?, at(start)?))
    }

    /// The newest cut (`None`: none yet).
    pub fn last_cut(&self) -> Option<&Cut> {
        self.last_cut_info.as_ref()
    }

    pub fn tuning(&self) -> &Tuning {
        &self.tuning
    }

    pub fn limits(&self) -> &Limits {
        &self.limits
    }

    /// Cuts so far.
    /// Congested at `now`: in the hold after a cut, or the queue is above
    /// the cut threshold (SWIRL-281: such loss does not turn FEC on).
    pub fn congested(&self, now: u64) -> bool {
        now < self.hold_until || self.last_q.is_some_and(|q| q > self.tuning.q_hi_us)
    }

    pub fn cuts(&self) -> u64 {
        self.cuts
    }

    /// Queue estimate with the keyframe and stall corrections at the last
    /// update, µs.
    pub fn queue_us(&self) -> Option<i64> {
        self.last_q
    }

    /// The current video target, kbps.
    pub fn target_kbps(&self) -> u32 {
        video_kbps(self.wire, self.deep_floor_kbps(), self.limits.ceiling_kbps)
    }

    /// The lowest target: the floor, or [`Tuning::deep_floor_kbps`] below
    /// it. A floor configured above the default stays a hard one.
    fn deep_floor_kbps(&self) -> u32 {
        let floor = self.limits.floor_kbps;
        match self.tuning.deep_floor_kbps {
            d if d > 0 && floor <= DEFAULT_MIN_KBPS => d.min(floor),
            _ => floor,
        }
    }

    /// Continues from `wire` bit/s (clamped to the limits), as if that had
    /// been the target: the phone's own rate when a session takes over a
    /// running stream.
    pub fn set_wire_bps(&mut self, wire: f64) {
        self.wire = wire.clamp(
            wire_bps(self.limits.floor_kbps),
            wire_bps(self.limits.ceiling_kbps),
        );
    }

    /// Queue estimate with the keyframe and stall corrections, µs.
    pub(super) fn queue(&mut self, now: u64, est: &mut Estimator) -> Option<i64> {
        let raw = est.queue_us(now)?;
        let mut q = raw;
        if self.tuning.keyframe_allowance {
            q -= est.keyframe_backlog_us(now);
            if self.tuning.keyframe_floor
                && let Some(floor) = est.keyframe_floor_us(now)
            {
                q = q.max(raw.min(floor));
            }
        }
        if self.tuning.stall_rule {
            if let Some((at, gap)) = est.last_stall
                && self.stall.is_none_or(|(_, seen, _)| seen != at)
                && now < at + self.tuning.stall_hold_us
            {
                // The step the stall put on every packet after it: the
                // queue right after it, at most the gap.
                let step = est.last_excess_us.clamp(0, gap as i64);
                self.stall = Some((at + self.tuning.stall_hold_us, at, step));
            }
            if let Some((at, step)) = est.link_stall
                && self.link_stall.is_none_or(|(_, seen, _)| seen != at)
                && now < at + self.tuning.stall_hold_us
            {
                self.link_stall = Some((at + self.tuning.stall_hold_us, at, step));
            }
            let session = self
                .stall
                .filter(|&(until, _, _)| now < until)
                .map_or(0, |(_, _, step)| step);
            let link = self
                .link_stall
                .filter(|&(until, _, _)| now < until)
                .map_or(0, |(_, _, step)| step);
            q -= session.max(link);
        }
        Some(q.max(0))
    }

    /// Runs the rule at `now` (call it every few ms while data flows; the
    /// spike ran it every 10 ms) and returns the video target, kbps.
    pub fn update(&mut self, now: u64, est: &mut Estimator) -> u32 {
        if est
            .silence_us(now)
            .is_none_or(|s| s > self.tuning.outage_us)
        {
            // Outage (or nothing yet): hold.
            self.data_since = None;
            self.over_area = None;
            self.q_hist.clear();
            return self.target_kbps();
        }
        let since = *self.data_since.get_or_insert(now);
        let dt = now.saturating_sub(self.last_eval).min(100_000) as f64 / 1e6;
        self.last_eval = now;
        let q = self.queue(now, est);
        self.last_q = q;
        let Some(q) = q else {
            self.over_area = None;
            self.q_hist.clear();
            return self.target_kbps();
        };
        let c = self.tuning;
        let resuming = now < since + c.resume_grace_us;
        let loss_congested = est.loss() > c.loss_guard && q > c.q_lo_us;
        self.over_area = (q > c.q_hi_us)
            .then(|| self.over_area.unwrap_or(0.0) + (q - c.q_hi_us) as f64 / 1000.0 * dt);
        let hist = self.rise_history(now, q);
        // A steady rise: at least `q_rise_ms_s` in each half of the window.
        let half_rise = c.q_rise_ms_s * c.q_rise_window_us as f64 / 2e3;
        let rising = !resuming
            && c.q_rise_ms_s > 0.0
            && c.q_rise_window_us > 0
            && q > c.q_hi_us
            && hist.is_some_and(|(mid, start)| {
                (q - mid) as f64 >= half_rise && (mid - start) as f64 >= half_rise
            });
        let area_congested = self.over_area.is_some_and(|a| a >= c.q_area_ms_s);
        let queue_congested = area_congested || rising;
        let over = if resuming {
            q > c.resume_q_us
        } else {
            queue_congested || loss_congested
        };
        // f64 is exact here: queue values are far below 2^53 µs.
        let growing = q as f64
            > (c.recut_factor * self.q_at_cut as f64)
                .max((self.q_at_cut + c.recut_margin_us) as f64);
        if c.cap_ceiling > 0.0 && q > c.q_hi_us {
            let (_, long) = est.anchor_rates_bps(now);
            self.note_standing(now, long);
        }
        let mut cut = None;
        if over && (now >= self.hold_until || growing) {
            let (short, long) = est.anchor_rates_bps(now);
            // SWIRL-209: not below `anchor_floor` × the long-window rate,
            // unless a stall's step is being discounted (its gap is in
            // both windows, and the plain anchor is what the link gave).
            let stalled = self.stall.is_some_and(|(until, _, _)| now < until);
            let mut rate = short.min(long);
            if c.anchor_floor > 0.0 && !stalled {
                rate = rate.max(c.anchor_floor * long);
            }
            let rate = rate.max(200_000.0);
            // The queue the cut has to drain: now, or, on a steady rise,
            // projected ahead at its rise over the window.
            let q_drain = match hist {
                Some((_, start)) if rising && c.cut_lookahead_us > 0 => {
                    q as f64
                        + (q - start) as f64 * c.cut_lookahead_us as f64 / c.q_rise_window_us as f64
                }
                _ => q as f64,
            };
            let factor = (c.cut_factor - q_drain / 1e6 / c.drain_s).max(c.min_cut);
            // Down to the floor; at it, below it (SWIRL-492).
            let floor = if self.target_kbps() <= self.limits.floor_kbps {
                self.deep_floor_kbps()
            } else {
                self.limits.floor_kbps
            };
            let new = (rate * factor).max(wire_bps(floor));
            // A cut lowers the target: a rate a hair under the current
            // one, or under the floor while at it, changes nothing.
            let lower = video_kbps(new, floor, self.limits.ceiling_kbps) < self.target_kbps();
            if new < self.wire && lower {
                cut = Some(Cut {
                    at_us: now,
                    queue_us: q,
                    raw_queue_us: est.queue_us(now).unwrap_or(q),
                    rate_short_bps: short,
                    rate_long_bps: long,
                    anchor_bps: rate,
                    factor,
                    from_kbps: self.target_kbps(),
                    to_kbps: 0,
                    recut: now < self.hold_until,
                    loss: !resuming && !queue_congested,
                    rise: rising,
                });
                self.wire = new;
                self.c_last = Some(rate);
                self.last_cut = Some(now);
                self.cuts += 1;
                if c.cap_memory_us > 0 || c.hyst_band > 0.0 {
                    self.remember_cap(now, long);
                }
            }
            self.q_at_cut = q;
            self.hold_until = now + c.hold_us;
        } else if q < c.q_lo_us && now >= self.hold_until {
            let recv = est.recv_bps(now);
            let disp = est.dispersion_bps(now).map(|d| d.min(3.0 * recv.max(1.0)));
            // Near the rate of the last cut: careful, unless dispersion
            // shows much more capacity now.
            let near = self
                .c_last
                .is_some_and(|cl| self.wire > 0.9 * cl && disp.is_none_or(|d| d < 1.5 * cl))
                && self.last_cut.is_some_and(|t| now < t + c.near_window_us);
            let ramp = if near {
                c.near_ramp
            } else if c.dispersion_ramp && disp.is_some_and(|d| self.wire < 0.7 * d) {
                c.fast_ramp
            } else {
                c.probe_ramp
            };
            let base = self.wire.max(wire_bps(self.deep_floor_kbps()));
            self.wire = self.grow(now, base, ramp, dt);
            self.q_at_cut = 0;
        }
        self.wire = self.wire.clamp(
            wire_bps(self.deep_floor_kbps()),
            wire_bps(self.limits.ceiling_kbps),
        );
        if let Some(mut cut) = cut {
            cut.to_kbps = self.target_kbps();
            self.last_cut_info = Some(cut);
        }
        self.target_kbps()
    }
}
