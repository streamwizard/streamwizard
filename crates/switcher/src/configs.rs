//! Configs from rest-api (`GET configs`, `GET configs/:userId`): all at
//! start, retried with backoff until it works (no switching before); one
//! user on the `auto_switcher_config` push; all after every feed reconnect
//! (pushes sent while the socket was down are lost), at most once per
//! [`LoaderTiming::min_gap`]; all every 5 minutes as the safety net. A
//! failed load, of one user or of all, keeps the old config and is made up
//! for by a full load with the start's backoff. A config that does not
//! parse keeps that user's old one; a user missing from a successful full
//! load is disabled (decided by the runner).

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use switcher_core::{Config, SceneRef, Settings};
use tokio::sync::{Notify, mpsc};
use tokio::time::Instant;
use tracing::{info, warn};

use crate::clock::Clock;
use crate::feed::epoch_ms;
use crate::obs::WarningSource;
use crate::rest::Rest;
use crate::runner::Msg;

/// One user's config as the service holds it.
#[derive(Debug, Clone, PartialEq)]
pub struct UserConfig {
    /// `hold` is left `None` here: the runner converts [`Self::hold`] to
    /// the engine's clock at every load.
    pub core: Config,
    pub hold: Option<HoldWire>,
    pub warning: Option<WarningSource>,
    /// The outage an earlier run of the switcher stored.
    pub outage: Option<OutageWire>,
}

/// An outage as rest-api keeps it, both ways.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct OutageWire {
    /// Epoch ms.
    pub since: i64,
    pub camera: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct HoldWire {
    pub scene_uuid: String,
    pub scene_name: Option<String>,
    /// ISO; `None` holds until released.
    pub expires_at: Option<String>,
}

impl HoldWire {
    pub fn expires_ms(&self) -> Option<i64> {
        epoch_ms(self.expires_at.as_deref())
    }
}

#[derive(Deserialize)]
struct SceneWire {
    uuid: String,
    name: Option<String>,
}

impl From<SceneWire> for SceneRef {
    fn from(s: SceneWire) -> Self {
        Self {
            uuid: s.uuid,
            name: s.name.unwrap_or_default(),
        }
    }
}

#[derive(Deserialize)]
struct WarningWire {
    uuid: Option<String>,
    name: Option<String>,
}

/// rest-api's `SwitcherConfig` (configs.ts); fields it adds are ignored.
#[derive(Deserialize)]
struct Wire {
    user_id: String,
    live_scenes: Vec<SceneWire>,
    low_scene: Option<SceneWire>,
    offline_scene: Option<SceneWire>,
    settings: Settings,
    pinned_stream_key_id: Option<String>,
    hold: Option<HoldWire>,
    warning_source: Option<WarningWire>,
    auto_stop_minutes: Option<u32>,
    /// Not sent by an older rest-api. Read on its own: an outage that is not
    /// the contract must not cost the user the whole config.
    #[serde(default)]
    outage: Value,
}

/// (user id, config) of one entry, or why not.
pub fn parse(v: Value) -> Result<(String, UserConfig), String> {
    let w = Wire::deserialize(v).map_err(|e| e.to_string())?;
    let user = uuid::Uuid::try_parse(&w.user_id)
        .map_err(|_| "user_id is not a UUID".to_owned())?
        .hyphenated()
        .to_string();
    let warning = w.warning_source.map(|s| WarningSource {
        uuid: s.uuid.filter(|u| !u.is_empty()),
        name: s.name.filter(|n| !n.is_empty()),
    });
    let core = Config {
        live_scenes: w.live_scenes.into_iter().map(Into::into).collect(),
        low_scene: w.low_scene.map(Into::into),
        offline_scene: w.offline_scene.map(Into::into),
        pinned_stream_key_id: w.pinned_stream_key_id,
        hold: None,
        warning_source: warning
            .as_ref()
            .is_some_and(|s| s.uuid.is_some() || s.name.is_some()),
        auto_stop_minutes: w.auto_stop_minutes,
        // rest-api checks the user's chat setting, template and rate limit.
        chat_notices: true,
        settings: w.settings,
    };
    Ok((
        user,
        UserConfig {
            core,
            hold: w.hold,
            warning,
            outage: OutageWire::deserialize(w.outage).ok(),
        },
    ))
}

/// Parses a full load; entries that do not parse are logged and left out
/// of the map but named in the second list (their users keep the old one).
pub fn parse_all(list: Vec<Value>) -> (HashMap<String, UserConfig>, Vec<String>) {
    let mut ok = HashMap::new();
    let mut bad = Vec::new();
    for v in list {
        let user = v.get("user_id").and_then(Value::as_str).map(str::to_owned);
        match parse(v) {
            Ok((u, c)) => {
                ok.insert(u, c);
            }
            Err(e) => {
                warn!(user = user.as_deref().unwrap_or("?"), error = %e, "config left out: not the contract");
                bad.extend(user);
            }
        }
    }
    (ok, bad)
}

/// How the loader is timed (tests make it short).
#[derive(Debug, Clone, Copy)]
pub struct LoaderTiming {
    pub every: Duration,
    pub retry_first: Duration,
    pub retry_max: Duration,
    /// Full loads asked for by reconnects are at least this far apart.
    pub min_gap: Duration,
}

impl Default for LoaderTiming {
    fn default() -> Self {
        Self {
            every: Duration::from_secs(300),
            retry_first: Duration::from_secs(1),
            retry_max: Duration::from_secs(30),
            min_gap: Duration::from_secs(10),
        }
    }
}

/// A request for a full load. Requests coalesce: any load that starts
/// after a request answers it.
#[derive(Debug)]
pub struct ReloadAll {
    clock: Clock,
    /// `now + 1` of the newest request; 0: none.
    wanted: AtomicU64,
    notify: Notify,
}

impl ReloadAll {
    pub fn new(clock: Clock) -> Self {
        Self {
            clock,
            wanted: AtomicU64::new(0),
            notify: Notify::new(),
        }
    }

    pub fn request(&self) {
        self.wanted.store(self.clock.now() + 1, Ordering::Relaxed);
        self.notify.notify_one();
    }
}

/// The full load that makes up for a failed one.
#[derive(Debug)]
struct Retry {
    at: Option<Instant>,
    wait: Duration,
}

impl Retry {
    fn new(timing: &LoaderTiming) -> Self {
        Self {
            at: None,
            wait: timing.retry_first,
        }
    }

    /// A load failed: one retry is due, however many fail until then.
    fn failed(&mut self, timing: &LoaderTiming) {
        if self.at.is_none() {
            self.at = Some(Instant::now() + self.wait);
            self.wait = (self.wait * 2).min(timing.retry_max);
        }
    }

    async fn due(&self) {
        match self.at {
            Some(t) => tokio::time::sleep_until(t).await,
            None => std::future::pending().await,
        }
    }
}

async fn load_all(rest: &Rest, tx: &mpsc::Sender<Msg>) -> bool {
    match rest.configs().await {
        Ok(list) => {
            let (configs, bad) = parse_all(list);
            let _ = tx.send(Msg::Configs { configs, bad }).await;
            true
        }
        Err(e) => {
            warn!(error = %e, "configs could not be loaded; the old ones stay");
            false
        }
    }
}

/// Runs until the runner is gone. `reload` carries user ids to reload.
pub async fn run(
    rest: Rest,
    tx: mpsc::Sender<Msg>,
    mut reload: mpsc::Receiver<String>,
    all: std::sync::Arc<ReloadAll>,
    timing: LoaderTiming,
) {
    let clock = all.clock;
    // `now + 1` when the last full load started.
    let mut started;
    let mut wait = timing.retry_first;
    loop {
        started = clock.now() + 1;
        if load_all(&rest, &tx).await {
            break;
        }
        tokio::time::sleep(wait).await;
        wait = (wait * 2).min(timing.retry_max);
        if tx.is_closed() {
            return;
        }
    }
    info!("configs loaded; switching starts");
    let mut every = tokio::time::interval(timing.every);
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    every.tick().await;
    let mut retry = Retry::new(&timing);
    loop {
        // Every branch that gets past the select asks for a full load.
        tokio::select! {
            _ = every.tick() => {}
            () = retry.due() => {}
            () = all.notify.notified() => {
                if all.wanted.load(Ordering::Relaxed) <= started {
                    continue; // a load started after the request
                }
                let gap_end = started + timing.min_gap.as_millis() as u64;
                if let Some(left) = gap_end.checked_sub(clock.now() + 1).filter(|l| *l > 0) {
                    tokio::time::sleep(Duration::from_millis(left)).await;
                }
                info!("full config reload after a feed reconnect");
            }
            user = reload.recv() => {
                let Some(user) = user else { return };
                let msg = match rest.config(&user).await {
                    Ok(None) => Msg::Config(user, None),
                    Ok(Some(v)) => match parse(v) {
                        Ok((u, c)) if u == user => Msg::Config(user, Some(Box::new(c))),
                        Ok(_) => { warn!(user, "config of another user; ignored"); continue }
                        Err(e) => { warn!(user, error = %e, "config not the contract; old one stays"); continue }
                    },
                    Err(e) => {
                        warn!(user, error = %e, "config reload failed; old one stays, retrying with a full load");
                        retry.failed(&timing);
                        continue;
                    }
                };
                if tx.send(msg).await.is_err() {
                    return;
                }
                continue;
            }
        }
        started = clock.now() + 1;
        retry.at = None;
        if load_all(&rest, &tx).await {
            retry = Retry::new(&timing);
        } else {
            retry.failed(&timing);
        }
    }
}
