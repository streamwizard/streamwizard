//! The video frame grid of a muxed stream and the shift of a new source at
//! a hand-over of the SRT output (SWIRL-185 follow-up; [`crate::ts`] module
//! docs, architecture §5.3).
//!
//! OBS's Media Source presents video on its own frame ticks, so when a new
//! source's frames sit on another phase of the frame grid than the old
//! source's, the picture moves against the audio by up to one frame for the
//! rest of the stream (measured 2026-11-25: the OBS offset after a
//! reconnect equalled the video grid shift in every run). The muxer
//! therefore shifts a new source (audio and video alike, so its own A/V
//! relation stays exact) by `s` with
//!
//! - `s` ≡ the remainder that puts its first audio frame on the running
//!   audio timeline (mod one AAC frame), so the audio grid goes on, and
//! - among those candidates (one AAC frame apart), the one that puts its
//!   first video frame closest to the old source's video grid
//!   ([`pick_shift`]).
//!
//! The old grid is estimated from the last [`GRID_FRAMES`] real video
//! frames ([`VideoGrid::estimate`]): a least-squares fit of the PTS to
//! whole frame indexes (dropped frames leave index gaps, jitter averages
//! out); too irregular (more than a quarter frame of spread) is no grid.

use std::time::Duration;

/// Real video frames the grid estimate looks at (about 2 s at 30 fps).
pub const GRID_FRAMES: usize = 64;
/// Fewer frames than this give no estimate.
pub const GRID_MIN_FRAMES: usize = 8;
/// Shift candidates whose video error is within this (90 kHz ticks, 1 ms)
/// count as on the grid; among them the smallest shift wins.
pub const GRID_TOLERANCE: f64 = 90.0;
/// The largest shift of a new source either way (`max_late`, and the cap of
/// `max_early`, of [`HandoverConfig`]). Later only, its 13 candidates reach
/// 13 of the 25 grid residues of 30 fps against 48 kHz audio (worst error
/// 2 ms); with as much earlier, all 25 (0.67 ms, 1 ms with the tolerance).
pub const HANDOVER_MAX_SHIFT: Duration = Duration::from_millis(280);

/// What a hand-over aligns (`SWL_SRT_HANDOVER_GRID`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum HandoverGrid {
    /// The new source's first audio frame lands on the audio timeline; the
    /// video goes with it (the behaviour before).
    Audio,
    /// The audio as `Audio`, and of the shifts that keep it, the one that
    /// puts the video on the old video frame grid.
    #[default]
    Av,
}

impl HandoverGrid {
    pub fn as_str(self) -> &'static str {
        match self {
            HandoverGrid::Audio => "audio",
            HandoverGrid::Av => "av",
        }
    }

    /// `audio` or `av`, any case.
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "audio" => Some(HandoverGrid::Audio),
            "av" => Some(HandoverGrid::Av),
            _ => None,
        }
    }
}

/// How a muxer aligns a new source ([`crate::ts::TsMuxer::set_handover`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HandoverConfig {
    pub grid: HandoverGrid,
    /// How far a new source may be moved earlier (into the gap;
    /// `SWL_SRT_HANDOVER_EARLY_MS`, default 0). Its frames then reach the
    /// caller this much later against their PTS for good: it eats the
    /// caller's lead margin. While a new source is awaited the timer filler
    /// runs this far behind real time, so the gap is still free for it; 0:
    /// no lag, the fill timing of before.
    pub max_early: Duration,
    /// How far it may be moved later: this much more latency for good.
    pub max_late: Duration,
}

impl Default for HandoverConfig {
    fn default() -> Self {
        Self {
            grid: HandoverGrid::default(),
            max_early: Duration::ZERO,
            max_late: HANDOVER_MAX_SHIFT,
        }
    }
}

impl HandoverConfig {
    /// `grid`, shifts earlier of at most `early` (`SWL_SRT_HANDOVER_EARLY_MS`),
    /// for an output whose callers get `caller_lead`
    /// (`SWL_SRT_CALLER_LEAD_MS`): never more than half of that lead nor
    /// [`HANDOVER_MAX_SHIFT`].
    pub fn new(grid: HandoverGrid, early: Duration, caller_lead: Duration) -> Self {
        Self {
            grid,
            max_early: early.min(HANDOVER_MAX_SHIFT).min(caller_lead / 2),
            max_late: HANDOVER_MAX_SHIFT,
        }
    }
}

/// A video frame grid: slots at `phase + n × interval` (90 kHz ticks,
/// unwrapped PTS as [`crate::ts::TsMuxer`] keeps them).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VideoGrid {
    pub phase: f64,
    pub interval: f64,
    /// Inter-decile range of the frames' distances to the fitted grid.
    pub spread: f64,
}

/// Why there is no grid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GridIssue {
    /// Fewer than [`GRID_MIN_FRAMES`] frames.
    TooFew,
    /// No frame interval of 10 to 100 fps, two frames in one slot, or a
    /// spread over a quarter frame (variable frame rate, heavy jitter).
    Irregular,
}

impl VideoGrid {
    /// The grid of `pts` (increasing PTS of consecutive real frames).
    pub fn estimate(pts: &[u64]) -> Result<Self, GridIssue> {
        if pts.len() < GRID_MIN_FRAMES {
            return Err(GridIssue::TooFew);
        }
        let range = 900.0..=9_000.0;
        let p0 = pts[0];
        let mut d: Vec<u64> = pts.windows(2).map(|w| w[1].saturating_sub(w[0])).collect();
        d.sort_unstable();
        // The median of the intervals under 1.5 × their lower quartile:
        // dropped frames only make intervals longer, so this is the frame
        // interval even when every other frame is missing, and jitter
        // averages out (the fit below refines it).
        let q = d[d.len() / 4];
        let short: Vec<u64> = d.iter().copied().filter(|&x| 2 * x < 3 * q).collect();
        let t0 = short.get(short.len() / 2).copied().unwrap_or(q) as f64;
        if !range.contains(&t0) {
            return Err(GridIssue::Irregular);
        }
        let y: Vec<f64> = pts.iter().map(|&p| p.saturating_sub(p0) as f64).collect();
        let n: Vec<f64> = y.iter().map(|y| (y / t0).round()).collect();
        if n.windows(2).any(|w| w[1] <= w[0]) {
            return Err(GridIssue::Irregular);
        }
        let len = n.len() as f64;
        let (mx, my) = (n.iter().sum::<f64>() / len, y.iter().sum::<f64>() / len);
        let (mut sxx, mut sxy) = (0.0, 0.0);
        for (x, y) in n.iter().zip(&y) {
            sxx += (x - mx) * (x - mx);
            sxy += (x - mx) * (y - my);
        }
        let b = sxy / sxx;
        let a = my - b * mx;
        if !range.contains(&b) {
            return Err(GridIssue::Irregular);
        }
        let mut r: Vec<f64> = n.iter().zip(&y).map(|(x, y)| y - (a + b * x)).collect();
        r.sort_unstable_by(f64::total_cmp);
        let k = (r.len() - 1) / 10;
        let spread = r[r.len() - 1 - k] - r[k];
        if spread > b / 4.0 {
            return Err(GridIssue::Irregular);
        }
        Ok(Self {
            phase: p0 as f64 + a,
            interval: b,
            spread,
        })
    }

    /// Signed distance from `t` to the nearest slot, within half a frame.
    pub fn error(&self, t: f64) -> f64 {
        let x = (t - self.phase) / self.interval;
        (x - x.round()) * self.interval
    }

    /// The first slot at or after `t`, rounded to a tick.
    pub fn slot_from(&self, t: u64) -> u64 {
        let k = ((t as f64 - self.phase) / self.interval).ceil();
        let s = self.phase + k * self.interval;
        let r = s.round() as u64;
        if r >= t {
            r
        } else {
            (s + self.interval).round() as u64
        }
    }

    /// The frame interval in whole ticks.
    pub fn ticks(&self) -> u64 {
        self.interval.round() as u64
    }
}

/// The shift (ticks) of a new source whose first video frame has the PTS
/// `v` before the shift: of `candidates` (shifts that keep the audio grid,
/// increasing) within `lo..=hi`, the smallest one (by size) whose video
/// error against `grid` is at most the best one's or [`GRID_TOLERANCE`],
/// whichever is larger. With the error it leaves (ticks), or `None` when
/// no candidate is in range.
pub fn pick_shift(
    candidates: impl IntoIterator<Item = i64>,
    v: u64,
    grid: &VideoGrid,
    lo: i64,
    hi: i64,
) -> Option<(i64, f64)> {
    let c: Vec<(i64, f64)> = candidates
        .into_iter()
        .filter(|s| (lo..=hi).contains(s))
        .map(|s| (s, grid.error(v as f64 + s as f64).abs()))
        .collect();
    let best = c.iter().map(|x| x.1).reduce(f64::min)?;
    let ok = best.max(GRID_TOLERANCE);
    c.into_iter()
        .filter(|x| x.1 <= ok)
        .min_by_key(|x| (x.0.unsigned_abs(), x.0))
}

/// The shift that puts a frame due at `target` on the audio timeline whose
/// next frame is at `next`: the remainder to its nearest frame boundary,
/// at most half a frame (`frame` ticks) either way.
pub fn audio_only_shift(next: u64, target: u64, frame: i64) -> i64 {
    let e = next as i64 - target as i64;
    let shift = e.rem_euclid(frame);
    if 2 * shift > frame {
        shift - frame
    } else {
        shift
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A deterministic pseudo-random sequence (64-bit LCG), in `0..1`.
    struct Lcg(u64);

    impl Lcg {
        fn next(&mut self) -> f64 {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (self.0 >> 11) as f64 / (1u64 << 53) as f64
        }
    }

    fn grid_of(interval: f64, phase: f64, n: usize, jitter: f64, rng: &mut Lcg) -> Vec<u64> {
        (0..n)
            .map(|i| {
                (phase + i as f64 * interval + (rng.next() * 2.0 - 1.0) * jitter).round() as u64
            })
            .collect()
    }

    #[test]
    fn estimates_exact_jittered_and_dropped_grids() {
        let mut rng = Lcg(185);
        // Exact 30 fps.
        let p = grid_of(3_000.0, 1_000_123.0, 64, 0.0, &mut rng);
        let g = VideoGrid::estimate(&p).unwrap();
        assert!((g.interval - 3_000.0).abs() < 1e-6, "{g:?}");
        assert!(g.error(1_000_123.0 + 3_000.0 * 100.0).abs() < 0.01);
        // 29.97 fps (3003.003 ticks), on whole ticks.
        let p = grid_of(90_000.0 / 29.97, 5e9, 64, 0.0, &mut rng);
        let g = VideoGrid::estimate(&p).unwrap();
        assert!((g.interval - 90_000.0 / 29.97).abs() < 0.01, "{g:?}");
        // A phone's jitter of ±3 ms: the phase within a fraction of it.
        let p = grid_of(3_000.0, 7_777_777.0, 64, 270.0, &mut rng);
        let g = VideoGrid::estimate(&p).unwrap();
        assert!(g.error(7_777_777.0).abs() < 90.0, "{g:?}");
        assert!((g.interval - 3_000.0).abs() < 5.0, "{g:?}");
        // Dropped frames (15 fps stretches on a 30 fps grid) are still the
        // grid.
        let p: Vec<u64> = grid_of(3_000.0, 123_456.0, 96, 0.0, &mut rng)
            .into_iter()
            .enumerate()
            .filter(|(i, _)| i % 3 != 1)
            .map(|(_, p)| p)
            .collect();
        let g = VideoGrid::estimate(&p).unwrap();
        assert!((g.interval - 3_000.0).abs() < 1e-6, "{g:?}");
        // 60 and 25 fps.
        for t in [1_500.0, 3_600.0] {
            let g = VideoGrid::estimate(&grid_of(t, 0.0, 40, 0.0, &mut rng)).unwrap();
            assert!((g.interval - t).abs() < 1e-6);
        }
    }

    #[test]
    fn irregular_or_short_video_has_no_grid() {
        let mut rng = Lcg(7);
        assert_eq!(
            VideoGrid::estimate(&grid_of(3_000.0, 0.0, 7, 0.0, &mut rng)),
            Err(GridIssue::TooFew)
        );
        // ±12 ms of jitter at 30 fps: far over a quarter frame of spread.
        assert_eq!(
            VideoGrid::estimate(&grid_of(3_000.0, 1e6, 64, 1_080.0, &mut rng)),
            Err(GridIssue::Irregular)
        );
        // 24 fps frames and 30 fps frames in turn (a variable frame rate).
        let mut p = vec![1_000_000u64];
        for i in 0..63 {
            let step = if (i / 8) % 2 == 0 { 3_000 } else { 3_750 };
            p.push(p.last().unwrap() + step);
        }
        assert_eq!(VideoGrid::estimate(&p), Err(GridIssue::Irregular));
        // 5 fps is no video grid.
        assert_eq!(
            VideoGrid::estimate(&grid_of(18_000.0, 0.0, 20, 0.0, &mut rng)),
            Err(GridIssue::Irregular)
        );
    }

    #[test]
    fn slots_and_errors() {
        let g = VideoGrid {
            phase: 1_000.0,
            interval: 3_000.0,
            spread: 0.0,
        };
        assert_eq!(g.slot_from(1_000), 1_000);
        assert_eq!(g.slot_from(1_001), 4_000);
        assert_eq!(g.slot_from(3_999), 4_000);
        assert!((g.error(4_100.0) - 100.0).abs() < 1e-9);
        assert!((g.error(3_900.0) + 100.0).abs() < 1e-9);
        assert_eq!(audio_only_shift(10_000, 9_000, 1_920), 1_000 - 1_920);
        assert_eq!(audio_only_shift(10_000, 9_500, 1_920), 500);
        assert_eq!(audio_only_shift(9_000, 10_000, 1_920), 920);
    }

    /// fps, Hz of the candidate-search tests.
    const RATES: [(f64, u64); 10] = [
        (30.0, 48_000),
        (25.0, 48_000),
        (50.0, 48_000),
        (60.0, 48_000),
        (29.97, 48_000),
        (30.0, 44_100),
        (25.0, 44_100),
        (50.0, 44_100),
        (60.0, 44_100),
        (29.97, 44_100),
    ];

    /// The candidate search at a hand-over at 2000 random phases, for
    /// `fps` against `hz` audio, shifts from `-early` to `late` (ticks): the
    /// timer filler left the timeline's next frame up to one frame after
    /// the new source's first audio frame (and `early` behind real time,
    /// its lag while the new source is awaited); its first video frame
    /// anywhere near that audio frame. The worst video grid error (ms) and
    /// the smallest and largest shift (ticks).
    fn search(fps: f64, hz: u64, early: i64, late: i64) -> (f64, i64, i64) {
        let mut rng = Lcg(20_261_125);
        let t = 90_000.0 / fps;
        let frame = 1024.0 * 90_000.0 / hz as f64;
        let (mut worst, mut lo, mut hi) = (0.0f64, i64::MAX, i64::MIN);
        for _ in 0..2_000 {
            let grid = VideoGrid {
                phase: 1e7 + rng.next() * t,
                interval: t,
                spread: 0.0,
            };
            let next = 2e7 as u64;
            let a = next + early as u64 - (rng.next() * frame) as u64;
            let v = a + (rng.next() * 6_000.0) as u64;
            let cands = (0..64u64).map(|j| (next + (j * 1024 * 90_000) / hz) as i64 - a as i64);
            let (s, err) = pick_shift(cands, v, &grid, -early, late)
                .unwrap_or_else(|| panic!("{fps} fps, {hz} Hz: no shift"));
            assert!(
                (-early..=late).contains(&s),
                "{fps} fps, {hz} Hz: shift {s}"
            );
            worst = worst.max(err / 90.0);
            lo = lo.min(s);
            hi = hi.max(s);
        }
        eprintln!(
            "{fps} fps, {} kHz, {:.0}..{:.0} ms: worst video error {:.2} ms, shifts {:.1} to {:.1} ms",
            hz as f64 / 1000.0,
            -early as f64 / 90.0,
            late as f64 / 90.0,
            worst,
            lo as f64 / 90.0,
            hi as f64 / 90.0
        );
        (worst, lo, hi)
    }

    /// The default: shifts later only, up to 280 ms. The first candidate
    /// is within one AAC frame after 0, so 13 candidates fit (at 48 kHz):
    /// at 30 fps they reach 13 of the 25 grid residues (1.33 ms apart), the
    /// widest hole 3 residues, so up to 2 ms of error; 25 fps (15 residues
    /// 2.67 ms apart) up to 2.67 ms; 60 fps (25 residues 0.67 ms apart)
    /// within the 1 ms tolerance. Worst error / largest shift measured
    /// (2000 phases each): 30 fps 1.99 ms / 279.3 ms, 25 fps 2.65 / 280.0,
    /// 50 fps 1.99 / 280.0, 60 fps 1.00 / 234.6, 29.97 fps 1.91 / 279.6 at
    /// 48 kHz; 2.03, 1.96, 1.61, 1.49, 2.13 ms at 44.1 kHz. Up to 300 ms
    /// instead: 30 fps 1.33, 50 fps 1.32, 29.97 fps 1.37 ms at 48 kHz, the
    /// others (and 44.1 kHz) within 0.1 ms of 280's.
    #[test]
    fn candidate_search_later_only() {
        let bounds = [2.0, 2.67, 2.0, 1.0, 2.0, 2.1, 2.0, 1.7, 1.55, 2.2];
        for ((fps, hz), bound) in RATES.into_iter().zip(bounds) {
            let (worst, lo, hi) = search(fps, hz, 0, 25_200);
            assert!(lo >= 0 && hi <= 25_200);
            assert!(worst <= bound, "{fps} fps, {hz} Hz: {worst:.2} ms");
        }
    }

    /// With shifts earlier allowed too (`SWL_SRT_HANDOVER_EARLY_MS=280`):
    /// enough candidates for every residue at 30 fps / 48 kHz, so within
    /// the 1 ms tolerance; 25 fps up to 1.33 ms (15 residues 2.67 ms apart
    /// at 48 kHz; 1.27 ms measured at 44.1 kHz). Largest shifts measured:
    /// ±266 ms at 30 fps, ±160 ms at 25 and 50 fps, ±117 ms at 60 fps.
    #[test]
    fn candidate_search_both_ways() {
        let bounds = [1.0, 1.34, 1.0, 1.0, 1.0, 1.0, 1.34, 1.0, 1.0, 1.0];
        for ((fps, hz), bound) in RATES.into_iter().zip(bounds) {
            let (worst, ..) = search(fps, hz, 25_200, 25_200);
            assert!(worst <= bound, "{fps} fps, {hz} Hz: {worst:.2} ms");
        }
    }

    #[test]
    fn prefers_the_smallest_shift_on_the_grid() {
        let grid = VideoGrid {
            phase: 0.0,
            interval: 3_000.0,
            spread: 0.0,
        };
        // 10 ticks off at 0, over 1000 at ±1920.
        let c = [-1_920i64, 0, 1_920];
        let (s, e) = pick_shift(c, 3_010, &grid, -5_000, 5_000).unwrap();
        assert!(s == 0 && (e - 10.0).abs() < 1e-9, "{s} {e}");
        // Out of range: nothing.
        assert_eq!(pick_shift(c, 3_010, &grid, 2_000, 5_000), None);
        // The best is outside the tolerance: it wins even when larger.
        let c = [0i64, 1_920, 3_840];
        let (s, e) = pick_shift(c, 1_500, &grid, 0, 5_000).unwrap();
        assert!(s == 1_920 && (e - 420.0).abs() < 1e-9, "{s} {e}");
    }
}
