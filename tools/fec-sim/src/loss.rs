//! Seeded PRNG and time-based loss channels.
//!
//! Loss is a function of the time a packet leaves the bottleneck, not of its
//! index: cellular bursts are fades, handovers and link drops that last a
//! time, so a burst of 20 ms hits ~15 packets at 6 Mbit/s and ~6 at
//! 2.5 Mbit/s. Retransmits and parity sent into the same bad period are lost
//! too (that is what makes bursts hard for both NACK and FEC).

/// xoshiro256** seeded through splitmix64. Not crypto; simulation only.
#[derive(Clone)]
pub struct Rng([u64; 4]);

impl Rng {
    pub fn new(seed: u64) -> Self {
        let mut x = seed;
        let mut next = || {
            x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = x;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z ^ (z >> 31)
        };
        Rng([next(), next(), next(), next()])
    }
    pub fn u64(&mut self) -> u64 {
        let s = &mut self.0;
        let r = s[1].wrapping_mul(5).rotate_left(7).wrapping_mul(9);
        let t = s[1] << 17;
        s[2] ^= s[0];
        s[3] ^= s[1];
        s[1] ^= s[2];
        s[0] ^= s[3];
        s[2] ^= t;
        s[3] = s[3].rotate_left(45);
        r
    }
    /// Uniform in [0, 1).
    pub fn f64(&mut self) -> f64 {
        (self.u64() >> 11) as f64 * (1.0 / (1u64 << 53) as f64)
    }
    pub fn exp(&mut self, mean: f64) -> f64 {
        -mean * (1.0 - self.f64()).ln()
    }
    pub fn chance(&mut self, p: f64) -> bool {
        p > 0.0 && self.f64() < p
    }
}

/// A loss model. Gilbert-Elliott in continuous time: the channel alternates
/// between a good and a bad state with exponentially distributed sojourn
/// times; a packet is lost with `p_good` / `p_bad` depending on the state at
/// its departure. On top of that, optional full link drops (both directions)
/// of `drop_ms`, one every `drop_every_ms` (±20 %).
#[derive(Clone, Debug)]
pub struct LossModel {
    pub name: &'static str,
    pub mean_good_ms: f64,
    pub mean_bad_ms: f64,
    pub p_good: f64,
    pub p_bad: f64,
    pub drop_ms: f64,
    pub drop_every_ms: f64,
}

impl LossModel {
    pub const fn uniform(name: &'static str, p: f64) -> Self {
        LossModel { name, mean_good_ms: 1.0, mean_bad_ms: 0.0, p_good: p, p_bad: 0.0, drop_ms: 0.0, drop_every_ms: 0.0 }
    }
    pub const fn ge(name: &'static str, good: f64, bad: f64, p_good: f64, p_bad: f64) -> Self {
        LossModel { name, mean_good_ms: good, mean_bad_ms: bad, p_good, p_bad, drop_ms: 0.0, drop_every_ms: 0.0 }
    }
    pub const fn drop(name: &'static str, p: f64, drop_ms: f64, every_ms: f64) -> Self {
        LossModel { name, mean_good_ms: 1.0, mean_bad_ms: 0.0, p_good: p, p_bad: 0.0, drop_ms, drop_every_ms: every_ms }
    }
    /// Long-run packet loss rate of the GE part (drops excluded).
    pub fn mean_loss(&self) -> f64 {
        if self.mean_bad_ms <= 0.0 {
            return self.p_good;
        }
        let fb = self.mean_bad_ms / (self.mean_bad_ms + self.mean_good_ms);
        fb * self.p_bad + (1.0 - fb) * self.p_good
    }
    /// Share of time in drops.
    pub fn drop_share(&self) -> f64 {
        if self.drop_every_ms > 0.0 { self.drop_ms / self.drop_every_ms } else { 0.0 }
    }
}

/// One direction of one link, with its bad periods laid out for the whole run.
pub struct Channel {
    bad: Vec<(f64, f64)>,
    drops: Vec<(f64, f64)>,
    p_good: f64,
    p_bad: f64,
}

fn in_intervals(v: &[(f64, f64)], t: f64) -> bool {
    let i = v.partition_point(|&(s, _)| s <= t);
    i > 0 && t < v[i - 1].1
}

impl Channel {
    /// `drops` are shared between the two directions of a link, so the
    /// caller passes them in (see [`make_drops`]).
    pub fn new(m: &LossModel, dur_ms: f64, drops: Vec<(f64, f64)>, rng: &mut Rng) -> Self {
        let mut bad = Vec::new();
        if m.mean_bad_ms > 0.0 {
            // Start in the stationary distribution.
            let mut t = 0.0;
            let fb = m.mean_bad_ms / (m.mean_bad_ms + m.mean_good_ms);
            if rng.chance(fb) {
                let e = rng.exp(m.mean_bad_ms);
                bad.push((0.0, e));
                t = e;
            }
            while t < dur_ms {
                t += rng.exp(m.mean_good_ms);
                let e = t + rng.exp(m.mean_bad_ms);
                bad.push((t, e));
                t = e;
            }
        }
        Channel { bad, drops, p_good: m.p_good, p_bad: m.p_bad }
    }
    pub fn in_drop(&self, t: f64) -> bool {
        in_intervals(&self.drops, t)
    }
    pub fn lost(&self, t: f64, rng: &mut Rng) -> bool {
        if self.in_drop(t) {
            return true;
        }
        let p = if in_intervals(&self.bad, t) { self.p_bad } else { self.p_good };
        rng.chance(p)
    }
    pub fn drops(&self) -> &[(f64, f64)] {
        &self.drops
    }
}

pub fn make_drops(m: &LossModel, dur_ms: f64, rng: &mut Rng) -> Vec<(f64, f64)> {
    let mut v = Vec::new();
    if m.drop_ms > 0.0 && m.drop_every_ms > 0.0 {
        let mut t = m.drop_every_ms * (0.3 + 0.4 * rng.f64());
        while t < dur_ms {
            v.push((t, t + m.drop_ms));
            t += m.drop_every_ms * (0.8 + 0.4 * rng.f64());
        }
    }
    v
}

/// Loss models from a CSV file (`sim --models`, SWIRL-279): a header line,
/// then `name,mean_good_ms,mean_bad_ms,p_good,p_bad,drop_ms,drop_every_ms`
/// per row (what `scripts/trace/loss-stats.py --models` writes). Names may
/// not hold commas; blank lines and `#` lines are skipped.
pub fn parse_models(text: &str) -> Result<Vec<LossModel>, String> {
    let mut out = Vec::new();
    for (i, line) in text.lines().enumerate().skip(1) {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let f: Vec<&str> = line.split(',').map(str::trim).collect();
        if f.len() != 7 {
            return Err(format!("line {}: {} fields, want 7", i + 1, f.len()));
        }
        let mut n = [0.0; 6];
        for (j, v) in f[1..].iter().enumerate() {
            n[j] = v.parse().map_err(|_| format!("line {}: bad number {v:?}", i + 1))?;
            if !(n[j] >= 0.0 && f64::is_finite(n[j])) {
                return Err(format!("line {}: {v} is not a number >= 0", i + 1));
            }
        }
        if n[2] > 1.0 || n[3] > 1.0 {
            return Err(format!("line {}: p_good / p_bad above 1", i + 1));
        }
        if n[1] > 0.0 && n[0] <= 0.0 {
            return Err(format!("line {}: mean_bad_ms > 0 needs mean_good_ms > 0", i + 1));
        }
        out.push(LossModel {
            // A CLI run: the names live as long as the process.
            name: Box::leak(f[0].to_string().into_boxed_str()),
            mean_good_ms: n[0],
            mean_bad_ms: n[1],
            p_good: n[2],
            p_bad: n[3],
            drop_ms: n[4],
            drop_every_ms: n[5],
        });
    }
    if out.is_empty() {
        return Err("no models in the file".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_models_and_refuses_bad_rows() {
        let csv = "name,mean_good_ms,mean_bad_ms,p_good,p_bad,drop_ms,drop_every_ms\nrig 0-10 min,980,20,0.001,1,0,0\n\n# x\nret,1,0,0.02,0,500,10000\n";
        let m = parse_models(csv).unwrap();
        assert_eq!(m.len(), 2);
        assert_eq!((m[0].name, m[0].mean_good_ms, m[0].mean_bad_ms, m[0].p_bad), ("rig 0-10 min", 980.0, 20.0, 1.0));
        assert!((m[0].mean_loss() - 0.02098).abs() < 1e-4);
        assert_eq!((m[1].drop_ms, m[1].drop_every_ms), (500.0, 10_000.0));
        assert!(parse_models("h\na,1,2,3\n").is_err());
        assert!(parse_models("h\na,1,0,1.5,0,0,0\n").is_err());
        assert!(parse_models("h\na,1,0,x,0,0,0\n").is_err());
        assert!(parse_models("h\na,0,5,0,1,0,0\n").is_err());
        assert!(parse_models("h\n").is_err());
    }
}
