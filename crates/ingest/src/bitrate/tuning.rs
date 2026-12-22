use super::*;

/// The controller's and estimator's constants (§4.7). The defaults are the
/// spike's simulation-tuned starting values with the cellular tuning of
/// SWIRL-159 (tuned on the S24's 5G recordings and the cellular model of
/// the spike), and production always runs with them (only
/// `dispersion_ramp` is an operator setting); the replay tool
/// (`examples/bitrate-replay.rs`) and the tests change the others. Fields
/// missing from a recorded tuning read as the default, except the
/// SWIRL-159 ones (`q_area_ms_s`, `q_rise_ms_s`, `cut_lookahead_us`,
/// `keyframe_floor`), which read as off: what a trace recorded before them
/// ran with. The SWIRL-209 fields (`anchor_floor`, `cap_*`, `hyst_*`) are
/// off by default and read as off too; `SWL_BITRATE_TUNING` picks one of
/// the [`PRESETS`] that turn them on.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Tuning {
    /// Congested once the queue's excursion above this has an area of
    /// `q_area_ms_s`.
    pub q_hi_us: i64,
    /// Area of the queue's excursion above `q_hi_us` (ms of queue above it
    /// × seconds, since it last was at or below it) at which it counts as
    /// congested (SWIRL-159). A queue that grows fast gets there fast, a
    /// short or shallow one not at all. 0: at once, as in SWIRL-38 (and
    /// so for a recorded tuning without the field).
    #[serde(default)]
    pub q_area_ms_s: f64,
    /// Fast path past the area (SWIRL-159 follow-up): above `q_hi_us`, a
    /// queue that rose at least this fast (ms per s) in each half of
    /// `q_rise_window_us` counts as congested at once. The queue grows
    /// `1 − C/R` s per s of arrival time (link rate `C`, sent rate `R`),
    /// so 350 ms/s is
    /// sending about 1.5× what the link carries or more, held for the
    /// whole window: a hard overload. A cellular grant gap rises for about
    /// 100 ms and falls, and a delay step lies in one half only. 0: off
    /// (and so for a recorded tuning without the field).
    #[serde(default)]
    pub q_rise_ms_s: f64,
    /// The rise rule's window (two halves).
    pub q_rise_window_us: u64,
    /// A cut the rise rule makes drains the queue projected this far ahead
    /// at the rise over `q_rise_window_us`, not the queue now: the stream
    /// keeps arriving at the old rate until the cut takes effect (queue
    /// window, `FEEDBACK` path, encoder lag). 0: off (and so for a recorded
    /// tuning without the field).
    #[serde(default)]
    pub cut_lookahead_us: u64,
    /// Grow only below this queue.
    pub q_lo_us: i64,
    /// Hold after a cut.
    pub hold_us: u64,
    /// Cut to `C × max(min_cut, cut_factor − q / drain_s)`.
    pub cut_factor: f64,
    pub drain_s: f64,
    pub min_cut: f64,
    /// Growth per second near the last cut, while dispersion shows room,
    /// and otherwise.
    pub near_ramp: f64,
    pub fast_ramp: f64,
    pub probe_ramp: f64,
    /// Subtract the newest keyframe's backlog from the queue.
    pub keyframe_allowance: bool,
    /// The keyframe allowance never takes the queue below what it was when
    /// the keyframe began to arrive (SWIRL-159: on an overloaded link the
    /// allowance otherwise hid a growing queue for up to 1.5 s). Missing in
    /// a recorded tuning: off.
    #[serde(default)]
    pub keyframe_floor: bool,
    /// Subtract a path stall's step from the queue for 400 ms.
    pub stall_rule: bool,
    /// Grow at `fast_ramp` while below 70 % of the dispersion estimate. A
    /// pacer on the phone (SWIRL-135) makes dispersion show the pacer's
    /// rate; this is the switch for that case (`SWL_BITRATE_DISPERSION_RAMP`).
    pub dispersion_ramp: bool,
    /// Loss above this counts as congestion when the queue is above
    /// `q_lo_us`.
    pub loss_guard: f64,
    /// Window of the queue estimate's minimum filter.
    pub queue_window_us: u64,
    /// An arrival gap at least this long while media flows is a path
    /// stall (`stall_rule`).
    pub stall_gap_us: u64,
    /// How long a stall's step is subtracted from the queue.
    pub stall_hold_us: u64,
    /// A cut anchors on `C = min(receive rate over anchor_short_us, over
    /// anchor_long_us)`.
    pub anchor_short_us: u64,
    pub anchor_long_us: u64,
    /// Inside the hold, cut again only if `q > max(recut_factor × q at the
    /// cut, q at the cut + recut_margin_us)`.
    pub recut_factor: f64,
    pub recut_margin_us: i64,
    /// Growth stays at `near_ramp` this long after a cut (while near its
    /// rate).
    pub near_window_us: u64,
    /// No `DATA` for this long: an outage, the target holds.
    pub outage_us: u64,
    /// For this long after data returns from an outage only a queue over
    /// `resume_q_us` cuts.
    pub resume_grace_us: u64,
    pub resume_q_us: i64,
    /// Floor of the cut anchor as a share of the long-window rate
    /// (SWIRL-209): a cut anchors on `max(C, anchor_floor × long)`, so a
    /// short dip in the 200 ms rate does not drag the cut down to it. Not
    /// while a path stall's step is being discounted (`stall_hold_us`
    /// after a stall): then the plain `C`. 0: off (and so for a recorded
    /// tuning without the field).
    #[serde(default)]
    pub anchor_floor: f64,
    /// Capacity memory (SWIRL-209): every cut remembers the long-window
    /// receive rate at the cut as the capacity, for this long. While it is
    /// valid, growth above `cap_fast_frac` × that capacity is at most
    /// `cap_slow_ramp` per s, and growth below it stops at that bound in
    /// one step (it may then go on at `cap_slow_ramp`). 0: off (and so for
    /// a recorded tuning without the field).
    #[serde(default)]
    pub cap_memory_us: u64,
    /// Share of the remembered capacity up to which growth may be fast.
    #[serde(default)]
    pub cap_fast_frac: f64,
    /// Growth per second above `cap_fast_frac` × the remembered capacity.
    #[serde(default)]
    pub cap_slow_ramp: f64,
    /// While the capacity memory is valid, growth never takes the target
    /// above this × the highest long-window receive rate seen with the
    /// queue above `q_hi_us` in the last 10 s (none seen: no limit). It
    /// only stops growth; it never lowers the target (SWIRL-209). 0: off
    /// (and so for a recorded tuning without the field).
    #[serde(default)]
    pub cap_ceiling: f64,
    /// Hysteresis (SWIRL-209): a cut whose capacity is within this share
    /// of the previous cut's (`|a − b| ≤ hyst_band × max(a, b)`), that
    /// previous cut at most `cap_memory_us` earlier (30 s with the memory
    /// off), keeps growth at or below `(1 − hyst_band)` × the lower of the
    /// two for `hyst_hold_us`. A target above that level stays where it
    /// is; it is not cut to it. 0: off (and so for a recorded tuning
    /// without the field).
    #[serde(default)]
    pub hyst_band: f64,
    #[serde(default)]
    pub hyst_hold_us: u64,
    /// Below the floor (SWIRL-492): a cut made at the floor, so with the
    /// queue still congested a hold after the cut that brought it there,
    /// may go down to this video target (kbit/s; at most the floor). At
    /// the 500 kbit/s floor video, audio and headers alone fill a
    /// 700 kbit/s link, so its queue never drained. 0: off (and so for a
    /// recorded tuning without the field).
    #[serde(default)]
    pub deep_floor_kbps: u32,
}

/// How far back the hysteresis looks for the previous cut when the
/// capacity memory is off ([`Tuning::hyst_band`]).
pub(super) const HYST_LOOKBACK_US: u64 = 30_000_000;
/// Window of the standing-queue receive rates for [`Tuning::cap_ceiling`].
pub(super) const STANDING_WINDOW_US: u64 = 10_000_000;

/// The named tunings of `SWL_BITRATE_TUNING` and the replay tool's
/// `--preset` (SWIRL-209): `default` (production) and the SWIRL-209
/// candidates against the saw-tooth on weak cellular, each on top of
/// [`Tuning::default`]. See [`preset`].
pub const PRESETS: [&str; 11] = [
    "default",
    "s209-anchor",
    "s209-depth",
    "s209-cap",
    "s209-hyst",
    "s209-ac",
    "s209-all",
    "s209-all-ceil",
    "s209-acap",
    "s209-acap15",
    "s209-acaph",
];

/// The tuning named `name` (one of [`PRESETS`]); `None` for any other
/// name.
///
/// - `s209-anchor`: the cut anchor not below 0.7 × the 500 ms rate.
/// - `s209-depth`: no single cut below 0.7 × the anchor (`min_cut`).
/// - `s209-cap`: capacity memory, 30 s, fast up to 0.8 of it, 5 %/s above.
/// - `s209-hyst`: the capacity memory of `s209-cap` and hysteresis, 15 %
///   for 15 s.
/// - `s209-ac`: anchor, depth and capacity memory.
/// - `s209-all`: anchor, depth, capacity memory and hysteresis.
/// - `s209-all-ceil`: `s209-all` with the ceiling at 1.2 × the standing
///   queue's receive rate.
pub fn preset(name: &str) -> Option<Tuning> {
    let base = Tuning::default();
    let anchor = |t: Tuning| Tuning {
        anchor_floor: 0.7,
        ..t
    };
    let depth = |t: Tuning| Tuning { min_cut: 0.7, ..t };
    let cap = |t: Tuning| Tuning {
        cap_memory_us: 30_000_000,
        cap_fast_frac: 0.8,
        cap_slow_ramp: 1.05,
        ..t
    };
    let hyst = |t: Tuning| Tuning {
        hyst_band: 0.15,
        hyst_hold_us: 15_000_000,
        ..cap(t)
    };
    Some(match name {
        "default" => base,
        "s209-anchor" => anchor(base),
        "s209-depth" => depth(base),
        "s209-cap" => cap(base),
        "s209-hyst" => hyst(base),
        "s209-ac" => cap(depth(anchor(base))),
        "s209-all" => hyst(depth(anchor(base))),
        "s209-all-ceil" => Tuning {
            cap_ceiling: 1.2,
            ..hyst(depth(anchor(base)))
        },
        // Anchor floor and capacity memory without the cut-depth bound
        // (`min_cut` 0.7 slows the fit on hard drops), and the same with a
        // shorter memory and a faster slow ramp (recovery after a real
        // capacity rise), and with hysteresis.
        "s209-acap" => cap(anchor(base)),
        "s209-acap15" => Tuning {
            cap_memory_us: 15_000_000,
            cap_slow_ramp: 1.08,
            ..cap(anchor(base))
        },
        "s209-acaph" => hyst(anchor(base)),
        _ => return None,
    })
}

/// Default queue area ([`Tuning::q_area_ms_s`], SWIRL-159): 5 ms × s, e.g.
/// 50 ms above `q_hi_us` for 0.1 s, or 17 ms above it for 0.3 s.
pub const Q_AREA_MS_S: f64 = 5.0;
/// Default rise rule ([`Tuning::q_rise_ms_s`], [`Tuning::q_rise_window_us`]):
/// at least 35 ms of rise in each 100 ms half of 200 ms.
pub const Q_RISE_MS_S: f64 = 350.0;
pub const Q_RISE_WINDOW_US: u64 = 200_000;
/// Default lookahead of a rise cut ([`Tuning::cut_lookahead_us`]).
pub const CUT_LOOKAHEAD_US: u64 = 600_000;
/// Default video target below the floor ([`Tuning::deep_floor_kbps`]).
pub const DEEP_FLOOR_KBPS: u32 = 200;

impl Default for Tuning {
    /// The SWIRL-38 values with the cellular changes of SWIRL-159: the
    /// queue area rule ([`Q_AREA_MS_S`]), the rise rule beside it
    /// ([`Q_RISE_MS_S`] over [`Q_RISE_WINDOW_US`], with the lookahead
    /// [`CUT_LOOKAHEAD_US`]) and the keyframe floor (§4.7).
    fn default() -> Self {
        Self {
            q_area_ms_s: Q_AREA_MS_S,
            q_rise_ms_s: Q_RISE_MS_S,
            cut_lookahead_us: CUT_LOOKAHEAD_US,
            keyframe_floor: true,
            deep_floor_kbps: DEEP_FLOOR_KBPS,
            ..Self::swirl38()
        }
    }
}

impl Tuning {
    /// The SWIRL-38 tuning (the spike's simulation-tuned starting values,
    /// before the cellular tuning of SWIRL-159), for comparisons.
    pub fn swirl38() -> Self {
        Self {
            q_hi_us: 60_000,
            q_area_ms_s: 0.0,
            q_rise_ms_s: 0.0,
            q_rise_window_us: Q_RISE_WINDOW_US,
            cut_lookahead_us: 0,
            q_lo_us: 25_000,
            hold_us: 600_000,
            cut_factor: 0.85,
            drain_s: 2.0,
            min_cut: 0.5,
            near_ramp: 1.03,
            fast_ramp: 1.4,
            probe_ramp: 1.08,
            keyframe_allowance: true,
            keyframe_floor: false,
            stall_rule: true,
            dispersion_ramp: true,
            loss_guard: 0.15,
            queue_window_us: QUEUE_WINDOW_US,
            stall_gap_us: STALL_GAP_US,
            stall_hold_us: 400_000,
            anchor_short_us: 200_000,
            anchor_long_us: 500_000,
            recut_factor: 2.0,
            recut_margin_us: 150_000,
            near_window_us: 10_000_000,
            outage_us: OUTAGE_US,
            resume_grace_us: 500_000,
            resume_q_us: 300_000,
            anchor_floor: 0.0,
            cap_memory_us: 0,
            cap_fast_frac: 0.0,
            cap_slow_ramp: 0.0,
            cap_ceiling: 0.0,
            hyst_band: 0.0,
            hyst_hold_us: 0,
            deep_floor_kbps: 0,
        }
    }
}

/// Video target limits of one session, kbps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Limits {
    pub floor_kbps: u32,
    /// The streamer's maximum.
    pub ceiling_kbps: u32,
    pub start_kbps: u32,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            floor_kbps: DEFAULT_MIN_KBPS,
            ceiling_kbps: DEFAULT_MAX_KBPS,
            start_kbps: DEFAULT_START_KBPS,
        }
    }
}

impl Limits {
    /// The same limits under another ceiling: floor and start at most the
    /// ceiling.
    pub fn with_ceiling(self, ceiling_kbps: u32) -> Self {
        Self {
            floor_kbps: self.floor_kbps.min(ceiling_kbps),
            ceiling_kbps,
            start_kbps: self.start_kbps.min(ceiling_kbps),
        }
    }
}
