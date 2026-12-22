//! `streamwizard.auto_switcher_status` (§17.7): the engine's [`Status`]
//! plus the old fields the engine does not fill, so today's status card
//! works: `override`, `selected_session`, `latest`, `streaks`,
//! `thresholds`, `last_switch`, `offline_since`, and every epoch field as
//! wall time. Dry run publishes the same payload as
//! `streamwizard.auto_switcher_status_dry_run` (ws-server routes any event
//! type of a bot broadcast; the status card does not listen to it).
//!
//! The rhythm is the engine's: on a change, on every sample while progress
//! builds, and every 5 s while samples arrive (the old service's heartbeat).
//! [`Outbox`] keeps only the newest frame per user until the socket takes
//! it, so a socket that is down costs one frame per user, not a backlog.

use std::collections::HashMap;
use std::sync::Mutex;

use serde_json::{Value, json};
use switcher_core::{Mode, Settings, Status, Toward};
use tokio::sync::Notify;

use crate::configs::HoldWire;

pub const STATUS: &str = "streamwizard.auto_switcher_status";
pub const STATUS_DRY_RUN: &str = "streamwizard.auto_switcher_status_dry_run";

/// The newest status frame per user, waiting for the socket.
#[derive(Debug, Default)]
pub struct Outbox {
    frames: Mutex<HashMap<String, String>>,
    notify: Notify,
}

impl Outbox {
    pub fn put(&self, user: &str, kind: &str, payload: Value) {
        let frame = json!({"userId": user, "type": kind, "payload": payload}).to_string();
        self.lock().insert(user.to_owned(), frame);
        self.notify.notify_one();
    }

    /// Back after a failed send, unless a newer one came meanwhile.
    pub fn put_back(&self, user: String, frame: String) {
        self.lock().entry(user).or_insert(frame);
    }

    pub fn take(&self) -> Vec<(String, String)> {
        self.lock().drain().collect()
    }

    /// Returns once there is something to send.
    pub async fn ready(&self) {
        if self.lock().is_empty() {
            self.notify.notified().await;
        }
    }

    pub fn len(&self) -> usize {
        self.lock().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        self.frames.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// What the old fields are built from.
#[derive(Debug, Default)]
pub struct View<'a> {
    pub hold: Option<&'a HoldWire>,
    /// Epoch ms of the watched session's last sample (`Status::session`).
    pub session_at: Option<i64>,
    pub last_switch: Option<&'a Value>,
    pub offline_since: Option<i64>,
    pub auto_stop_deadline: Option<i64>,
}

/// The status payload.
pub fn payload(st: &Status, view: &View<'_>) -> Value {
    let mut v = serde_json::to_value(st).unwrap_or_default();
    let Some(o) = v.as_object_mut() else {
        return v;
    };
    // `settings` is optional, not nullable, in the Zod schema.
    if st.settings.is_none() {
        o.remove("settings");
    }
    // Shown as the old fields only.
    o.remove("session");
    let session = st.session.as_ref();
    let elapsed_s = (st.progress.elapsed_ms as f64 / 1000.0).round();
    let (bad, good) = match st.progress.toward {
        Some(Toward::Fallback | Toward::Offline) => (elapsed_s, 0.0),
        Some(Toward::Recover) => (0.0, elapsed_s),
        None => (0.0, 0.0),
    };
    let streak = |is_bad: bool| json!({"bad": if is_bad { bad } else { 0.0 }, "good": good});
    let extra = json!({
        "auto_stop_deadline": view.auto_stop_deadline,
        "override": view.hold.filter(|_| st.mode == Mode::Hold).map(|h| json!({
            "scene_uuid": h.scene_uuid, "scene_name": h.scene_name, "expires_at": h.expires_at,
        })),
        "selected_session": session.map(|s| json!({"session_id": s.session_id, "label": s.label})),
        "latest": session.map(|s| json!({
            // drop_pct, as the old service: the number judged against loss_max_pct.
            "kbps": s.kbps, "rtt_ms": s.rtt_ms, "loss_pct": s.drop_pct,
            "at": view.session_at.unwrap_or_default(),
        })),
        "streaks": {
            "bitrate": streak(st.signals.bitrate.bad || st.signals.fps.bad),
            "rtt": streak(st.signals.rtt.bad),
            "loss": streak(st.signals.drop.bad),
        },
        "thresholds": thresholds(&st.settings.unwrap_or_else(min_settings)),
        "last_switch": view.last_switch,
        "offline_since": view.offline_since,
    });
    if let Value::Object(extra) = extra {
        o.extend(extra);
    }
    v
}

fn min_settings() -> Settings {
    Settings {
        low_bitrate_kbps: 0.0,
        min_fps: 0.0,
        max_drop_pct: 0.0,
        rtt_limit_ms: 0.0,
        fallback_after_s: 0.0,
        offline_grace_s: 0.0,
        recover_after_s: 0.0,
        startup_after_s: 0.0,
        min_scene_time_s: 0.0,
        flap_backoff_max: 0.0,
    }
    .clamped()
}

/// The old thresholds from the new settings (§17.6's conversion read
/// backwards): seconds are polls, the offline timeout is the grace + 4.
fn thresholds(s: &Settings) -> Value {
    let int = |v: f64, lo: i64, hi: i64| (v.round() as i64).clamp(lo, hi);
    let trigger = int(s.fallback_after_s, 1, 120);
    let recover = int(s.recover_after_s, 1, 300);
    let startup = int(s.startup_after_s, 1, 120);
    json!({
        "bitrate_min_kbps": int(s.low_bitrate_kbps, 0, i64::MAX),
        "rtt_max_ms": int(s.rtt_limit_ms, 0, i64::MAX),
        "loss_max_pct": s.max_drop_pct.clamp(0.0, 100.0),
        "bitrate_trigger_polls": trigger, "rtt_trigger_polls": trigger, "loss_trigger_polls": trigger,
        "bitrate_recover_polls": recover, "rtt_recover_polls": recover, "loss_recover_polls": recover,
        "bitrate_startup_polls": startup, "rtt_startup_polls": startup, "loss_startup_polls": startup,
        "offline_timeout_seconds": int(s.offline_grace_s + 4.0, 2, 60),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_outbox_keeps_only_the_newest_per_user() {
        let o = Outbox::default();
        for i in 0..100 {
            o.put("a", STATUS, json!({"n": i}));
        }
        o.put("b", STATUS, json!({"n": 0}));
        o.ready().await;
        let mut f = o.take();
        f.sort();
        assert_eq!(f.len(), 2);
        assert!(f[0].1.contains(r#""n":99"#));
        o.put("a", STATUS, json!({"n": 100}));
        o.put_back("a".into(), f[0].1.clone());
        assert!(o.take()[0].1.contains(r#""n":100"#), "a newer one wins");
    }
}
