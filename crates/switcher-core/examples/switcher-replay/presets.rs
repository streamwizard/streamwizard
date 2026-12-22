//! The four presets of §17.6: a COPY of `AUTO_SWITCHER_PRESET_SETTINGS` in
//! `packages/schemas/src/auto-switcher/constants.ts` (streamwizard, branch
//! local/full-stack-live, SWIRL-486 commit 741f52b2, `fixed` fallback 2 -> 3 in SWIRL-489; same numbers and the
//! same argument order, checked 2026-12-15). For tests and the replay tool
//! only: the library takes resolved numbers from rest-api and holds none.
//! Keep in step with constants.ts.

use switcher_core::Settings;

/// In table order: low_bitrate_kbps, min_fps, max_drop_pct,
/// fallback_after_s, offline_grace_s, recover_after_s, startup_after_s,
/// min_scene_time_s, flap_backoff_max. `rtt_limit_ms` is off in all four.
const fn preset(v: [f64; 9]) -> Settings {
    Settings {
        low_bitrate_kbps: v[0],
        min_fps: v[1],
        max_drop_pct: v[2],
        rtt_limit_ms: 0.0,
        fallback_after_s: v[3],
        offline_grace_s: v[4],
        recover_after_s: v[5],
        startup_after_s: v[6],
        min_scene_time_s: v[7],
        flap_backoff_max: v[8],
    }
}

pub const FIXED: Settings = preset([550.0, 20.0, 1.0, 3.0, 1.0, 5.0, 3.0, 5.0, 2.0]);
pub const CITY: Settings = preset([500.0, 15.0, 2.0, 3.0, 1.0, 4.0, 3.0, 5.0, 2.0]);
pub const MOVE: Settings = preset([450.0, 12.0, 3.0, 4.0, 3.0, 6.0, 4.0, 8.0, 4.0]);
pub const REMOTE: Settings = preset([350.0, 10.0, 6.0, 6.0, 6.0, 10.0, 6.0, 15.0, 8.0]);

/// (name, new preset, the old preset it replaces per §17.6's conversion;
/// `fixed` is new and is compared with `fast`).
#[allow(dead_code)]
pub const ALL: [(&str, Settings, &str); 4] = [
    ("fixed", FIXED, "fast"),
    ("city", CITY, "fast"),
    ("move", MOVE, "balanced"),
    ("remote", REMOTE, "relaxed"),
];
