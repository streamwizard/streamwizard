use super::*;

impl Path {
    pub(super) fn new(rates: Vec<(u64, f64)>, max_sojourn_us: Option<u64>) -> Self {
        Self {
            rates,
            delay_us: one_way_us(),
            max_sojourn_us,
            dead: Vec::new(),
            busy_until: 0.0,
            peak_sojourn_us: 0,
            dropped: 0,
            accepted_bytes: 0,
            delays: Vec::new(),
            jitter: Vec::new(),
            steps: Vec::new(),
            gaps: Vec::new(),
            loss: Vec::new(),
            rng: SplitMix(0),
            last_arrival: 0,
        }
    }

    /// A path of a [`LinkSetup`] run, `seed` for its random numbers.
    pub(super) fn from_spec(spec: &PathSpec, seed: u64, duration_us: u64) -> Self {
        let rates = if spec.rates.is_empty() {
            vec![(0, LINK_BPS)]
        } else {
            spec.rates.clone()
        };
        let mut p = Self::new(rates, spec.max_sojourn_us);
        p.delays = spec.delays.clone();
        p.jitter = spec.jitter.clone();
        p.loss = spec.loss.clone();
        p.rng = SplitMix(seed);
        if let Some((lo, hi, max)) = spec.steps {
            let mut steps_rng = SplitMix(seed ^ 0x57E9_5000);
            let mut t = 0;
            while t <= duration_us + LATENCY_US {
                let off = (steps_rng.unit() * max as f64) as u64;
                p.steps.push((t, off));
                t += lo + (steps_rng.unit() * (hi - lo) as f64) as u64;
            }
        }
        if let Some((per_s, lo, hi)) = spec.gaps {
            let mut gaps_rng = SplitMix(seed ^ 0x6A95_0000);
            let mut t = 0u64;
            loop {
                // Exponential spacing with mean 1 / per_s.
                let u = gaps_rng.unit().max(1e-9);
                t += (-u.ln() / per_s * 1e6) as u64;
                if t > duration_us + LATENCY_US {
                    break;
                }
                let len = lo + (gaps_rng.unit() * (hi - lo) as f64) as u64;
                p.gaps.push((t, t + len));
                t += len;
            }
        }
        p
    }

    /// When `bits` starting service at `start` are through.
    pub(super) fn finish(&self, start: f64, mut bits: f64) -> f64 {
        let mut t = start;
        for (i, &(from, bps)) in self.rates.iter().enumerate() {
            let end = self.rates.get(i + 1).map_or(f64::INFINITY, |r| r.0 as f64);
            if end <= t {
                continue;
            }
            let t0 = t.max(from as f64);
            if bps <= 0.0 {
                t = end;
                continue;
            }
            let cap = (end - t0) * bps / 1e6;
            if bits <= cap {
                return t0 + bits / bps * 1e6;
            }
            bits -= cap;
            t = end;
        }
        t
    }

    /// A datagram enters at `now`: its arrival time, or `None` if lost.
    pub(super) fn send(&mut self, now: u64, bytes: usize) -> Option<u64> {
        if self.dead.iter().any(|&(a, b)| now >= a && now < b) {
            self.dropped += 1;
            return None;
        }
        let start = self.busy_until.max(now as f64);
        let done = self.finish(start, bytes as f64 * 8.0);
        let sojourn = (done - now as f64).ceil() as u64;
        if self.max_sojourn_us.is_some_and(|m| sojourn > m) {
            self.dropped += 1;
            return None;
        }
        self.busy_until = done;
        self.peak_sojourn_us = self.peak_sojourn_us.max(sojourn);
        self.accepted_bytes += bytes as u64;
        if let Some(l) = at(&self.loss, now)
            && self.rng.unit() < l
        {
            self.dropped += 1;
            return None;
        }
        let mut delay = at(&self.delays, now).unwrap_or(self.delay_us);
        delay += at(&self.steps, now).unwrap_or(0);
        if let Some(j) = at(&self.jitter, now) {
            delay += (self.rng.unit() * j as f64) as u64;
        }
        let mut arrival = (done.ceil() as u64 + delay).max(self.last_arrival);
        let i = self.gaps.partition_point(|&(from, _)| from <= arrival);
        if let Some(&(_, to)) = i.checked_sub(1).and_then(|i| self.gaps.get(i))
            && arrival < to
        {
            arrival = to;
        }
        self.last_arrival = arrival;
        Some(arrival)
    }
}
