//! `streamwizard.auto_switcher_status` (§17.7 "Status"): the new fields,
//! plus the old ones the new engine can fill (`state`, `armed`,
//! `warning_shown`, `last_error`, `auto_stop_deadline`).

use serde::Serialize;

use super::{Effect, Engine, Pause};
use crate::health::{Progress, Verdict};
use crate::settings::{Kind, SceneRef, Settings};
use crate::signals::FeedState;

/// Status is re-sent this often while a sample arrives and nothing changed.
const HEARTBEAT_MS: u64 = 5_000;
/// The watched session shows in the status while its last sample is this fresh.
const SESSION_FRESH_MS: u64 = 5_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Auto,
    Paused,
    Hold,
    Unconfigured,
    ObsUnavailable,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Status {
    /// Old values (idle, startup, live, degraded, offline, override) plus
    /// paused and blind.
    pub state: &'static str,
    pub armed: bool,
    pub mode: Mode,
    pub verdict: Option<Verdict>,
    pub actual_scene: Option<ActualScene>,
    pub wanted_scene: Option<SceneRef>,
    pub progress: Progress,
    pub signals: SignalStatus,
    pub pause_reason: Option<&'static str>,
    pub settings: Option<Settings>,
    pub warning_shown: bool,
    pub last_error: Option<String>,
    pub auto_stop_deadline: Option<u64>,
    /// The session the engine watches, while its samples are fresh and it
    /// has not ended.
    pub session: Option<Session>,
}

/// The watched session and its last sample.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Session {
    pub session_id: String,
    pub stream_key_id: Option<String>,
    pub label: Option<String>,
    pub kbps: Option<f64>,
    pub rtt_ms: Option<f64>,
    pub drop_pct: Option<f64>,
    /// When it arrived (the engine's clock).
    pub at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ActualScene {
    pub uuid: String,
    pub name: String,
    pub kind: Kind,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct Signal {
    pub value: Option<f64>,
    /// `None`: off.
    pub limit: Option<f64>,
    pub bad: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct SignalStatus {
    pub bitrate: Signal,
    pub fps: Signal,
    pub drop: Signal,
    pub rtt: Signal,
    pub buffer_ms: Option<f64>,
    pub latency_ms: Option<f64>,
    pub feed_state: Option<FeedState>,
    pub links: Option<f64>,
    pub links_alive: Option<f64>,
}

impl Engine {
    pub fn status(&self, now: u64) -> Status {
        let mode = self.mode(now);
        let verdict = self.health.verdict(now);
        let state = match (mode, verdict) {
            (Mode::Hold, _) => "override",
            (Mode::Paused, _) => "paused",
            (_, None) => "idle",
            (_, Some(Verdict::Blind)) => "blind",
            (_, Some(Verdict::Checking)) => "startup",
            (_, Some(Verdict::Good)) => "live",
            (_, Some(Verdict::Poor)) => "degraded",
            (_, Some(Verdict::Gone)) => "offline",
        };
        let set = self.cfg.as_ref().map(|c| c.settings);
        let pause_reason = match (mode, self.pause) {
            (Mode::Paused, Pause::Unmanaged) => Some("unmanaged_scene"),
            (Mode::Paused, Pause::Manual(_)) => Some("manual_change"),
            _ => None,
        };
        Status {
            state,
            armed: self.cfg.is_some() && !matches!(verdict, None | Some(Verdict::Blind)),
            mode,
            verdict,
            actual_scene: self.obs.actual.as_ref().map(|s| ActualScene {
                uuid: s.uuid.clone(),
                name: s.name.clone(),
                kind: self.cfg.as_ref().map_or(Kind::Other, |c| c.kind(&s.uuid)),
            }),
            wanted_scene: self.wanted(now).map(|w| w.0),
            progress: set
                .map(|s| self.health.progress(now, &s, self.obs.delay_ms))
                .unwrap_or_default(),
            signals: set.map(|s| self.signal_status(&s)).unwrap_or_default(),
            pause_reason,
            settings: set,
            warning_shown: self.warning_on.is_some(),
            last_error: self.last_error(),
            auto_stop_deadline: self.auto_stop_at(),
            session: self.session(now),
        }
    }

    fn session(&self, now: u64) -> Option<Session> {
        let s = self.last_sample.as_ref()?;
        let fresh = now < self.last_sample_at + SESSION_FRESH_MS;
        (self.cfg.is_some() && fresh && self.sources.watched_running()).then(|| Session {
            session_id: s.session_id.clone(),
            stream_key_id: s.stream_key_id.clone(),
            label: s.label.clone(),
            kbps: s.kbps,
            rtt_ms: s.rtt_ms,
            drop_pct: s.drop_pct,
            at_ms: self.last_sample_at,
        })
    }

    /// The OBS error, else a missing scene or source (shown until the config
    /// or the scenes change), else a failing report.
    fn last_error(&self) -> Option<String> {
        let missing = self
            .obs
            .missing
            .first()
            .map(|u| format!("scene missing: {u}"));
        let warning = self
            .warning_broken
            .then(|| "warning source missing".to_owned());
        let reports = self
            .reports
            .failing()
            .then(|| "rest-api unreachable, retrying".to_owned());
        self.obs
            .last_error
            .clone()
            .or(missing)
            .or(warning)
            .or(reports)
    }

    fn signal_status(&self, set: &Settings) -> SignalStatus {
        let Some(s) = &self.last_sample else {
            return SignalStatus::default();
        };
        let sig = &self.signals;
        let limit = |l: f64| (l > 0.0).then_some(l);
        let one = |value, l, bad| Signal {
            value,
            limit: limit(l),
            bad,
        };
        SignalStatus {
            bitrate: one(s.kbps, set.low_bitrate_kbps, sig.bitrate),
            fps: one(s.fps, set.min_fps, sig.fps),
            drop: one(s.drop_pct, set.max_drop_pct, sig.drop),
            rtt: one(s.rtt_ms, set.rtt_limit_ms, sig.rtt),
            buffer_ms: s.ms_rcv_buf,
            latency_ms: s.latency_ms,
            feed_state: s.feed_state,
            links: s.links,
            links_alive: s.links_alive,
        }
    }

    /// Publishes on a change (live values and elapsed time aside), on every
    /// sample while progress builds up, and every 5 s while samples arrive.
    pub(super) fn publish(&mut self, now: u64, sampled: bool, out: &mut Vec<Effect>) {
        let st = self.status(now);
        let quiet = |s: &Status| {
            let mut s = s.clone();
            s.signals = SignalStatus::default();
            s.progress.elapsed_ms = 0;
            if let Some(x) = &mut s.session {
                (x.kbps, x.rtt_ms, x.drop_pct, x.at_ms) = (None, None, None, 0);
            }
            s
        };
        let due = match &self.published {
            None => true,
            Some((last, at)) => {
                quiet(last) != quiet(&st)
                    || (sampled && (st.progress.toward.is_some() || now >= at + HEARTBEAT_MS))
            }
        };
        if due {
            self.published = Some((st.clone(), now));
            out.push(Effect::PublishStatus(Box::new(st)));
        }
    }
}
