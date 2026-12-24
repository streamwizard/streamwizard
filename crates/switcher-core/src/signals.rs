//! One ingest sample (§17.3) and the four quality signals with their exit
//! limits (§17.4 "Poor").

use serde::{Deserialize, Deserializer, Serialize};

use crate::settings::Settings;

/// A budget or buffer above this (ms) is not believed.
pub(crate) const MAX_MS: f64 = 30_000.0;

/// The feed's outage state (SWIRL-40).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeedState {
    Live,
    Degraded,
    Down,
    Recovering,
}

/// `streamwizard.ingest_stats` as the switcher reads it. Every field but
/// `session_id` may be absent (a missing signal is skipped); fields it does
/// not use are ignored.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct Sample {
    pub session_id: String,
    pub stream_key_id: Option<String>,
    /// The stream key's label ("Camera 1"); only passed on.
    pub label: Option<String>,
    /// The ingest node that measured it ([`Engine::node`](crate::Engine::node)).
    pub node_id: Option<String>,
    pub kbps: Option<f64>,
    pub rtt_ms: Option<f64>,
    pub drop_pct: Option<f64>,
    pub latency_ms: Option<f64>,
    pub ms_rcv_buf: Option<f64>,
    #[serde(default, deserialize_with = "known_state")]
    pub feed_state: Option<FeedState>,
    pub fps: Option<f64>,
    pub links: Option<f64>,
    pub links_alive: Option<f64>,
}

/// An unknown state reads as absent, as in the TypeScript schema.
fn known_state<'de, D: Deserializer<'de>>(d: D) -> Result<Option<FeedState>, D::Error> {
    let s = Option::<String>::deserialize(d)?;
    Ok(s.and_then(|s| match s.as_str() {
        "live" => Some(FeedState::Live),
        "degraded" => Some(FeedState::Degraded),
        "down" => Some(FeedState::Down),
        "recovering" => Some(FeedState::Recovering),
        _ => None,
    }))
}

impl Sample {
    /// Video is arriving (§17.4 "Present"): the feed state says so, or
    /// without it a rate above 0. `down`, or a zero rate in any state, is
    /// not present: a zero rate means no video, never poor video (the real
    /// ingest says `degraded` with a zero rate while the buffer drains).
    pub fn present(&self) -> bool {
        if self.feed_state == Some(FeedState::Down) || self.kbps.is_some_and(|k| k <= 0.0) {
            return false;
        }
        self.feed_state.is_some() || self.kbps.is_some()
    }

    /// Drops numbers that are not finite or negative (a NaN would poison
    /// the drop average) and caps the times at [`MAX_MS`].
    pub(crate) fn sanitize(&mut self) {
        for v in [
            &mut self.kbps,
            &mut self.rtt_ms,
            &mut self.drop_pct,
            &mut self.latency_ms,
            &mut self.ms_rcv_buf,
            &mut self.fps,
            &mut self.links,
            &mut self.links_alive,
        ] {
            *v = v.filter(|x| x.is_finite() && *x >= 0.0);
        }
        for v in [&mut self.latency_ms, &mut self.ms_rcv_buf] {
            *v = v.map(|x| x.min(MAX_MS));
        }
    }

    /// The camera this sample belongs to: the stream key, else the session.
    pub(crate) fn key(&self) -> &str {
        self.stream_key_id.as_deref().unwrap_or(&self.session_id)
    }
}

/// Which signals are bad, with hysteresis: a bad signal clears only past
/// its exit limit (bitrate × 1.2, frame rate + 3, drops × 0.5).
#[derive(Debug, Clone, Default)]
pub(crate) struct Signals {
    pub bitrate: bool,
    pub fps: bool,
    pub drop: bool,
    pub rtt: bool,
}

impl Signals {
    /// Each sample is judged alone; [`crate::health`]'s timers smooth. An
    /// average over the window turned the one second of drops that follows
    /// a short dropout into a full `fallback_after_s` of poor picture.
    pub fn update(&mut self, s: &Sample, set: &Settings) {
        let (b, f, d, r) = (
            set.low_bitrate_kbps,
            set.min_fps,
            set.max_drop_pct,
            set.rtt_limit_ms,
        );
        // A known frame rate says more than the bitrate: a blocky picture
        // that moves stays on live. The bitrate rule is
        // for senders without `fps` (SRT, SRTLA), or with that limit off.
        let seen = f > 0.0 && s.fps.is_some();
        self.bitrate = !seen && below(self.bitrate, s.kbps, b, b * 1.2);
        self.fps = below(self.fps, s.fps, f, f + 3.0);
        self.drop = above(self.drop, s.drop_pct, d, d * 0.5);
        self.rtt = above(self.rtt, s.rtt_ms, r, r);
    }

    pub fn poor(&self) -> bool {
        self.bitrate || self.fps || self.drop || self.rtt
    }

    /// Drops and frame rate are measured at release, so they act at once
    /// (§17.4 "Screen time").
    pub fn at_release(&self) -> bool {
        self.fps || self.drop
    }
}

/// Bad under `limit` (0 = off), clears at `exit`.
fn below(was: bool, v: Option<f64>, limit: f64, exit: f64) -> bool {
    match v {
        Some(v) if limit > 0.0 => v < if was { exit } else { limit },
        _ => false,
    }
}

/// Bad over `limit` (0 = off), clears at `exit`.
fn above(was: bool, v: Option<f64>, limit: f64, exit: f64) -> bool {
    match v {
        Some(v) if limit > 0.0 => v > if was { exit } else { limit },
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set() -> Settings {
        Settings {
            low_bitrate_kbps: 500.0,
            min_fps: 15.0,
            max_drop_pct: 2.0,
            rtt_limit_ms: 0.0,
            fallback_after_s: 3.0,
            offline_grace_s: 1.0,
            recover_after_s: 4.0,
            startup_after_s: 3.0,
            min_scene_time_s: 5.0,
            flap_backoff_max: 2.0,
        }
    }

    #[test]
    fn exit_limits_hold_a_bad_signal() {
        let mut sig = Signals::default();
        // Limit, above it but not past the exit (+ 3, x 1.2), past the exit.
        for (fps, bad) in [(12.0, true), (16.0, true), (18.0, false)] {
            let s = Sample {
                fps: Some(fps),
                ..Default::default()
            };
            sig.update(&s, &set());
            assert_eq!(sig.fps, bad, "{fps} fps");
        }
        for (kbps, bad) in [(400.0, true), (550.0, true), (600.0, false)] {
            let s = Sample {
                kbps: Some(kbps),
                ..Default::default()
            };
            sig.update(&s, &set());
            assert_eq!(sig.bitrate, bad, "{kbps} kbit/s");
        }
    }

    #[test]
    fn the_bitrate_counts_only_without_a_known_frame_rate() {
        let mut sig = Signals::default();
        let s = Sample {
            kbps: Some(210.0),
            fps: Some(30.0),
            ..Default::default()
        };
        sig.update(&s, &set());
        assert!(!sig.poor(), "a blocky picture that moves");
        let off = Settings {
            min_fps: 0.0,
            ..set()
        };
        sig.update(&s, &off);
        assert!(sig.bitrate, "the frame rate limit is off");
        sig.update(&Sample { fps: None, ..s }, &set());
        assert!(sig.bitrate, "an SRT sender");
    }

    #[test]
    fn each_second_of_drops_is_judged_alone_and_missing_is_skipped() {
        let mut sig = Signals::default();
        let at = |d| Sample {
            drop_pct: Some(d),
            ..Default::default()
        };
        sig.update(&at(76.0), &set());
        assert!(sig.drop);
        sig.update(&at(1.5), &set()); // under the limit, not past the exit
        assert!(sig.drop);
        sig.update(&at(0.0), &set());
        assert!(!sig.drop);
        sig.update(&Sample::default(), &set());
        assert!(!sig.poor() && !sig.at_release());
    }

    #[test]
    fn presence() {
        let s = |fs, kbps, buf| Sample {
            feed_state: fs,
            kbps,
            ms_rcv_buf: buf,
            ..Default::default()
        };
        assert!(!s(Some(FeedState::Degraded), Some(0.0), Some(500.0)).present());
        assert!(s(Some(FeedState::Degraded), Some(300.0), Some(500.0)).present());
        assert!(!s(Some(FeedState::Down), Some(900.0), None).present());
        assert!(!s(Some(FeedState::Live), Some(0.0), Some(0.0)).present());
        assert!(s(None, Some(10.0), None).present());
        assert!(!s(None, Some(0.0), Some(900.0)).present());
        let mut wild = Sample {
            drop_pct: Some(f64::NAN),
            ms_rcv_buf: Some(1e30),
            kbps: Some(-1.0),
            ..Default::default()
        };
        wild.sanitize();
        assert_eq!(
            (wild.drop_pct, wild.ms_rcv_buf, wild.kbps),
            (None, Some(MAX_MS), None)
        );
        let unknown: Sample =
            serde_json::from_str(r#"{"session_id":"a","feed_state":"weird","kbps":1}"#).unwrap();
        assert_eq!(unknown.feed_state, None);
    }
}
