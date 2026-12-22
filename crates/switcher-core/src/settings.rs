//! Resolved settings (§17.6) and one user's config.
//!
//! rest-api resolves a preset or custom values into [`Settings`]; the JSON
//! uses exactly the field names of the §17.6 table. This crate holds no
//! preset numbers (one source: `constants.ts` in the streamwizard repo).
//! [`Settings::clamped`] applies the §17.6 ranges again.

use serde::{Deserialize, Serialize};

/// Final numbers for one user. `0` turns off `low_bitrate_kbps`, `min_fps`,
/// `max_drop_pct` and `rtt_limit_ms`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Settings {
    pub low_bitrate_kbps: f64,
    pub min_fps: f64,
    pub max_drop_pct: f64,
    pub rtt_limit_ms: f64,
    pub fallback_after_s: f64,
    pub offline_grace_s: f64,
    pub recover_after_s: f64,
    pub startup_after_s: f64,
    pub min_scene_time_s: f64,
    pub flap_backoff_max: f64,
}

impl Settings {
    /// The §17.6 ranges. A value that is not a finite number takes the low
    /// end; an RTT limit above 0 is at least 50.
    #[must_use]
    pub fn clamped(self) -> Self {
        let rtt = if self.rtt_limit_ms > 0.0 {
            range(self.rtt_limit_ms, 50.0, 10_000.0)
        } else {
            0.0
        };
        Self {
            low_bitrate_kbps: range(self.low_bitrate_kbps, 0.0, 20_000.0),
            min_fps: range(self.min_fps, 0.0, 60.0),
            max_drop_pct: range(self.max_drop_pct, 0.0, 50.0),
            rtt_limit_ms: rtt,
            fallback_after_s: range(self.fallback_after_s, 1.0, 60.0),
            offline_grace_s: range(self.offline_grace_s, 0.0, 60.0),
            recover_after_s: range(self.recover_after_s, 2.0, 300.0),
            startup_after_s: range(self.startup_after_s, 1.0, 120.0),
            min_scene_time_s: range(self.min_scene_time_s, 0.0, 120.0),
            flap_backoff_max: range(self.flap_backoff_max, 1.0, 8.0),
        }
    }
}

fn range(v: f64, lo: f64, hi: f64) -> f64 {
    if v.is_finite() { v.clamp(lo, hi) } else { lo }
}

/// Seconds to milliseconds.
pub(crate) fn ms(s: f64) -> u64 {
    (s * 1000.0).round() as u64
}

/// An OBS scene, by UUID (stable across renames) with its name for display.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SceneRef {
    pub uuid: String,
    pub name: String,
}

/// A hold the user set: that scene, until `expires_at_ms` (same clock as
/// `now`) or until released.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hold {
    pub scene: SceneRef,
    pub expires_at_ms: Option<u64>,
}

/// One user's config, as the service builds it from rest-api's `configs`
/// route. Only [`Settings`] is a wire contract.
#[derive(Debug, Clone, PartialEq)]
pub struct Config {
    /// The first is the primary; more than [`MAX_LIVE_SCENES`] are cut.
    pub live_scenes: Vec<SceneRef>,
    /// `None`: the 2-scene model.
    pub low_scene: Option<SceneRef>,
    pub offline_scene: Option<SceneRef>,
    pub pinned_stream_key_id: Option<String>,
    pub hold: Option<Hold>,
    pub warning_source: bool,
    /// Stop the stream after this many minutes on the offline scene.
    pub auto_stop_minutes: Option<u32>,
    pub chat_notices: bool,
    pub settings: Settings,
}

pub const MAX_LIVE_SCENES: usize = 20;

/// What a scene is to the switcher.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Live,
    Low,
    Offline,
    Other,
}

impl Kind {
    /// Better scenes rank higher; `Other` is not ranked.
    pub(crate) fn rank(self) -> Option<u8> {
        match self {
            Kind::Live => Some(2),
            Kind::Low => Some(1),
            Kind::Offline => Some(0),
            Kind::Other => None,
        }
    }
}

impl Config {
    pub fn kind(&self, uuid: &str) -> Kind {
        let is = |s: &Option<SceneRef>| s.as_ref().is_some_and(|s| s.uuid == uuid);
        if self.live_scenes.iter().any(|s| s.uuid == uuid) {
            Kind::Live
        } else if is(&self.low_scene) {
            Kind::Low
        } else if is(&self.offline_scene) {
            Kind::Offline
        } else {
            Kind::Other
        }
    }

    /// The hold in force at `now`.
    pub(crate) fn active_hold(&self, now: u64) -> Option<&Hold> {
        self.hold
            .as_ref()
            .filter(|h| h.expires_at_ms.is_none_or(|e| now < e))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_to_the_ranges() {
        let s = Settings {
            low_bitrate_kbps: 99_999.0,
            min_fps: -1.0,
            max_drop_pct: f64::NAN,
            rtt_limit_ms: 10.0,
            fallback_after_s: 0.0,
            offline_grace_s: 61.0,
            recover_after_s: 1.0,
            startup_after_s: 500.0,
            min_scene_time_s: f64::INFINITY,
            flap_backoff_max: 0.0,
        }
        .clamped();
        assert_eq!(s.low_bitrate_kbps, 20_000.0);
        assert_eq!(s.min_fps, 0.0);
        assert_eq!(s.max_drop_pct, 0.0);
        assert_eq!(s.rtt_limit_ms, 50.0);
        assert_eq!(s.fallback_after_s, 1.0);
        assert_eq!(s.offline_grace_s, 60.0);
        assert_eq!(s.recover_after_s, 2.0);
        assert_eq!(s.startup_after_s, 120.0);
        assert_eq!(s.min_scene_time_s, 0.0);
        assert_eq!(s.flap_backoff_max, 1.0);
    }
}
