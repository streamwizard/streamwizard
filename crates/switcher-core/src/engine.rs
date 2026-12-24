//! The per-user engine: [`Engine::handle`] takes one [`Input`] at `now`
//! and returns [`Effect`]s; the caller runs them and feeds their results
//! back as inputs. [`Engine::next_deadline`] says when to call again with
//! [`Input::Tick`] if nothing else arrives.
//!
//! OBS is the state (§17.1): the engine compares the scene it wants with
//! the scene OBS shows and acts only on a difference. One OBS command is in
//! flight at a time; a switch is a [`Effect::ReadScene`] and then, if OBS
//! is still where the engine thinks, a [`Effect::SetScene`].

mod extras;
mod outage;
mod reconcile;
mod results;
mod status;

use std::collections::BTreeSet;

use serde::Serialize;

use crate::health::{Health, NodePath, State};
use crate::settings::{Config, Kind, MAX_LIVE_SCENES, SceneRef};
use crate::signals::{Sample, Signals};
use crate::sources::{Sources, Watch};
use extras::{ANSWER_TIMEOUT_MS, Backoff, Outbox};
pub use outage::Outage;
use outage::Stored;
pub use status::{ActualScene, Mode, Session, Signal, SignalStatus, Status};

/// What the engine is told.
#[derive(Debug, Clone, PartialEq)]
pub enum Input {
    /// The user's config was (re)loaded; `None`: disabled. OBS stays as it is.
    Config(Option<Box<Config>>),
    /// `ingest_stats`: the 1 s sample.
    Sample(Box<Sample>),
    /// `ingest_stats_now`: sent at once when `feed_state` changes. Updates
    /// presence, feed state, buffer and budget at once; adds no good or bad
    /// time and stays out of the drop average (the next 1 s sample covers
    /// the same time). Losing one costs at most a second.
    SampleNow(Box<Sample>),
    SessionEnded {
        session_id: String,
        reason: Option<EndReason>,
    },
    /// `obs_scene_changed`: the scene OBS shows.
    SceneChanged(SceneRef),
    ObsStarted,
    ObsStopped,
    /// The consumer feed from ws-server is up or down.
    FeedUp,
    FeedDown,
    /// Result of [`Effect::ReadScene`].
    SceneRead {
        id: u64,
        result: Result<SceneRef, CmdError>,
    },
    /// Result of [`Effect::SetScene`], [`Effect::SetWarning`] or [`Effect::StopStream`].
    CommandDone {
        id: u64,
        result: Result<(), CmdError>,
    },
    /// An outage the last run of the switcher stored
    /// ([`Effect::StoreOutage`]): right after the first [`Input::Config`].
    Outage(Outage),
    /// Result of [`Effect::ReportTransition`], [`Effect::ClearHold`] or
    /// [`Effect::StoreOutage`].
    ReportDone {
        id: u64,
        ok: bool,
    },
    /// The service is not sure which scene OBS shows (an event it cannot
    /// order against its own read): read OBS before anything else.
    ReadObs,
    /// Only time passed.
    Tick,
}

/// `ingest_session_ended`'s `reason`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndReason {
    Stopped,
    Idle,
    Expired,
    Replaced,
}

impl EndReason {
    /// An unknown reason reads as absent.
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "stopped" => Some(Self::Stopped),
            "idle" => Some(Self::Idle),
            "expired" => Some(Self::Expired),
            "replaced" => Some(Self::Replaced),
            _ => None,
        }
    }
}

/// Why an OBS command failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmdError {
    /// 409: OBS is not running. No retries until it starts or a probe finds it.
    ObsNotRunning,
    /// rest-api or the node unreachable, 502, timeout: retried with backoff.
    Unreachable,
    /// OBS code 600: the scene or source does not exist.
    Missing,
    /// Stop asked while OBS is not streaming.
    NotStreaming,
    /// No usable answer, and the command may still run (a timeout after it
    /// was sent, a lost connection): handled as an answer that never came.
    Unknown,
    /// A scene set refused by the node's guard (`only_if_scene_in`): OBS
    /// was not on the scene the engine believed. Send the scene OBS named
    /// as [`Input::SceneChanged`] first, when it named one; OBS is read
    /// before the next switch either way.
    SceneGuard,
}

/// What the caller must do.
#[derive(Debug, Clone, PartialEq)]
pub enum Effect {
    ReadScene {
        id: u64,
    },
    SetScene {
        id: u64,
        scene: SceneRef,
    },
    /// Show or hide the warning source in `scene`.
    SetWarning {
        id: u64,
        scene: SceneRef,
        visible: bool,
    },
    StopStream {
        id: u64,
    },
    /// One confirmed switch (event log, chat, metric). `id` stays the same
    /// across retries: rest-api deduplicates by it.
    ReportTransition {
        id: u64,
        transition: Transition,
    },
    ClearHold {
        id: u64,
    },
    /// Store the outage that is going on for the next run of the switcher;
    /// `None`: there is none (any more).
    StoreOutage {
        id: u64,
        outage: Option<Outage>,
    },
    PublishStatus(Box<Status>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    AutoFallback,
    AutoOffline,
    AutoRecover,
    AutoStop,
    /// The hold scene was set (the old switcher's word).
    Override,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatNotice {
    Degraded,
    Offline,
    Recovered,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Transition {
    pub at_ms: u64,
    pub from: Option<SceneRef>,
    /// `None` only for `auto_stop` without a known scene.
    pub to: Option<SceneRef>,
    pub reason: Reason,
    /// The chat notice to post, if any (the "all clear owed" rule is here).
    pub chat: Option<ChatNotice>,
    pub stream_key_id: Option<String>,
    /// The watched session and its label, as the last sample named them.
    pub session_id: Option<String>,
    pub label: Option<String>,
    pub kbps: Option<f64>,
    pub rtt_ms: Option<f64>,
    pub drop_pct: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Cmd {
    Read,
    Set(SceneRef, Reason),
    Warning(SceneRef, bool),
    Stop,
}

/// Why the engine leaves OBS alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Pause {
    None,
    /// OBS is on a scene the switcher does not manage.
    Unmanaged,
    /// The user changed between managed scenes while health was this.
    Manual(State),
}

impl Pause {
    /// For a scene of this kind on air, whoever put it there.
    fn on(kind: Kind) -> Self {
        if kind == Kind::Other {
            Self::Unmanaged
        } else {
            Self::None
        }
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct Obs {
    /// `None`: not read yet (startup check pending).
    pub actual: Option<SceneRef>,
    pub since: u64,
    pub down: bool,
    pub probe_at: u64,
    pub inflight: Option<Inflight>,
    pub retry: Backoff,
    pub last_error: Option<String>,
    /// Our last scene command (uuid, at), to tell our changes from manual ones.
    pub last_set: Option<(String, u64)>,
    pub read_at: Option<u64>,
    pub read_rtt: u64,
    /// Decision to scene change, smoothed.
    pub delay_ms: u64,
    /// Scenes OBS said do not exist; not tried until the config or scenes change.
    pub missing: BTreeSet<String>,
    /// Targets of scene commands that got no answer, with when that was:
    /// they may have run, so seeing one on air within 15 s is ours.
    pub unconfirmed: Vec<(String, u64)>,
    /// A warning command still waiting for its answer while a switch went
    /// first (its answer is handled by id).
    pub parked: Option<Inflight>,
    /// The last failure was a read: a working read ends that backoff.
    pub read_failed: bool,
    /// Read OBS before the next switch, whatever the last read.
    pub must_read: bool,
}

/// The OBS command in flight.
#[derive(Debug, Clone)]
pub(crate) struct Inflight {
    pub id: u64,
    pub cmd: Cmd,
    pub sent: u64,
    /// On air when it was sent.
    pub before: Option<SceneRef>,
    /// Scenes seen on air since it was sent, in order.
    pub seen: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct HoldState {
    pub active: bool,
    pub set: bool,
    pub cleared: bool,
}

/// See the module docs.
#[derive(Debug, Clone)]
pub struct Engine {
    pub(crate) cfg: Option<Config>,
    sources: Sources,
    pub(crate) signals: Signals,
    pub(crate) health: Health,
    pub(crate) last_sample: Option<Sample>,
    /// When `last_sample` arrived.
    pub(crate) last_sample_at: u64,
    pub(crate) obs: Obs,
    pub(crate) pause: Pause,
    pub(crate) last_live: Option<String>,
    pub(crate) hold: HoldState,
    pub(crate) warning_on: Option<SceneRef>,
    /// Live scenes whose warning source is known to be hidden (or absent).
    /// Any other may still show it: from before this engine, or from a show
    /// that got no answer.
    pub(crate) warning_hidden: BTreeSet<String>,
    pub(crate) warning_broken: bool,
    /// Since when no bad time built up (the warning hides after 5 s of it).
    pub(crate) calm_since: Option<u64>,
    /// When the stream was gone; negative: before the clock began.
    pub(crate) gone_since: Option<i64>,
    pub(crate) stop_done: bool,
    stored: Stored,
    /// An outage was taken over and OBS was not read yet.
    pub(crate) resumed: bool,
    pub(crate) owed_at: Option<u64>,
    pub(crate) reports: Outbox,
    next_id: u64,
    now: u64,
    screen_before: State,
    published: Option<(Status, u64)>,
}

/// A change is ours if it matches a command of the last 3 s.
const OURS_MS: u64 = 3_000;
/// A read this recent counts as checked before a switch.
const FRESH_READ_MS: u64 = 1_000;
const PROBE_MS: u64 = 30_000;
const MAX_DELAY_MS: u64 = 2_000;

impl Engine {
    pub fn new(cfg: Option<Config>, now: u64) -> Self {
        let mut e = Self {
            cfg: None,
            sources: Sources::default(),
            signals: Signals::default(),
            health: Health::new(now),
            last_sample: None,
            last_sample_at: 0,
            obs: Obs::default(),
            pause: Pause::None,
            last_live: None,
            hold: HoldState::default(),
            warning_on: None,
            warning_hidden: BTreeSet::new(),
            warning_broken: false,
            calm_since: None,
            gone_since: None,
            stop_done: false,
            stored: Stored::none(),
            resumed: false,
            owed_at: None,
            reports: Outbox::default(),
            next_id: 1,
            now,
            screen_before: State::NoStream,
            published: None,
        };
        e.configure(cfg);
        e
    }

    pub fn handle(&mut self, input: Input, now: u64) -> Vec<Effect> {
        let now = now.max(self.now);
        self.now = now;
        let mut sampled = false;
        match input {
            Input::Config(cfg) => self.configure(cfg.map(|c| *c)),
            Input::Sample(mut s) => {
                s.sanitize();
                sampled = self.sample(*s, now, true);
            }
            Input::SampleNow(mut s) => {
                s.sanitize();
                sampled = self.sample(*s, now, false);
            }
            Input::SessionEnded { session_id, reason } => {
                self.session_ended(&session_id, reason, now)
            }
            Input::SceneChanged(scene) => self.observe(scene, now),
            Input::ObsStarted => {
                self.resumed = false;
                self.obs.down = false;
                self.obs.actual = None;
                self.obs.retry = Backoff::default();
                self.obs.missing.clear();
            }
            Input::ObsStopped => self.obs_down(now),
            Input::FeedUp => self.health.feed(true, now),
            Input::FeedDown => self.health.feed(false, now),
            Input::SceneRead { id, result } => self.scene_read(id, result, now),
            Input::CommandDone { id, result } => self.command_done(id, result, now),
            Input::Outage(outage) => self.resume(outage, now),
            Input::ReportDone { id, ok } => {
                self.reports.done(id, ok, now);
                self.stored.done(id, ok, now);
            }
            Input::ReadObs => self.obs.must_read = true,
            Input::Tick => {}
        }
        self.expire_command(now);
        if let Some(cfg) = &self.cfg {
            self.health.tick(now, &cfg.settings, self.obs.delay_ms);
        }
        if self.health.bad_ms > 0 {
            self.calm_since = None;
        } else {
            self.calm_since.get_or_insert(now);
        }
        self.screen_changed(now);
        let mut out = Vec::new();
        self.reconcile(now, &mut out);
        self.reports.flush(now, &mut out);
        self.store_outage(now, &mut out);
        self.publish(now, sampled, &mut out);
        out
    }

    /// The scene the engine believes is on air (the guard of a scene set).
    pub fn on_air(&self) -> Option<&SceneRef> {
        self.obs.actual.as_ref()
    }

    /// The ingest node of the watched stream, as its last sample named it.
    pub fn node(&self) -> Option<&str> {
        self.last_sample.as_ref()?.node_id.as_deref()
    }

    /// When samples of [`Engine::node`] arrived, whoever's they were: tell
    /// it before every [`Engine::handle`]. It tells a stream that went quiet
    /// from a node whose samples do not get here.
    pub fn node_path(&mut self, path: Option<NodePath>) {
        self.health.node = path;
    }

    /// When to call [`Engine::handle`] with [`Input::Tick`] at the latest.
    pub fn next_deadline(&self) -> Option<u64> {
        let Some(cfg) = self.cfg.as_ref() else {
            return self.store_deadline().filter(|&t| t > self.now);
        };
        let set = &cfg.settings;
        let mut c = Vec::new();
        c.extend(self.health.deadline(self.now, set, self.obs.delay_ms));
        c.extend(self.obs.parked.as_ref().map(|f| f.sent + ANSWER_TIMEOUT_MS));
        match &self.obs.inflight {
            Some(f) => c.push(f.sent + ANSWER_TIMEOUT_MS),
            None => {
                c.push(self.obs.retry.next_at);
                if self.obs.down {
                    c.push(self.obs.probe_at);
                }
            }
        }
        if self.warning_on.is_some() {
            c.extend(self.calm_since.map(|t| t + extras::WARNING_HIDE_MS));
        }
        c.push(self.obs.since + crate::settings::ms(set.min_scene_time_s));
        c.extend(cfg.hold.as_ref().and_then(|h| h.expires_at_ms));
        c.extend(self.auto_stop_at());
        c.extend(self.reports.next_at());
        c.extend(self.store_deadline());
        c.into_iter().filter(|&t| t > self.now).min()
    }

    fn configure(&mut self, cfg: Option<Config>) {
        let Some(mut cfg) = cfg else {
            // Disabled: health is stale when it comes back. Sessions are
            // still tracked, so late samples of retired ones stay ignored.
            self.cfg = None;
            self.signals = Signals::default();
            self.health.reset();
            self.last_sample = None;
            return;
        };
        if self.cfg.is_none() {
            // Enabled again: a hold set meanwhile is applied afresh.
            self.hold = HoldState::default();
        }
        cfg.settings = cfg.settings.clamped();
        cfg.live_scenes.truncate(MAX_LIVE_SCENES);
        if let Some(old) = &self.cfg {
            if old.pinned_stream_key_id != cfg.pinned_stream_key_id {
                // Another camera: start over, but retired sessions stay retired.
                self.sources.unwatch();
                self.signals = Signals::default();
                self.health.reset();
            }
            if old.hold != cfg.hold {
                self.hold = HoldState {
                    active: self.hold.active,
                    ..HoldState::default()
                };
            }
        }
        self.obs.missing.clear();
        self.warning_broken = false;
        let was = self.kind_on_air();
        self.cfg = Some(cfg);
        self.rejudge(was);
    }

    fn sample(&mut self, s: Sample, now: u64, window: bool) -> bool {
        let Some(cfg) = &self.cfg else {
            self.sources.sample(&s, now, None);
            return false;
        };
        let set = cfg.settings;
        match self
            .sources
            .sample(&s, now, cfg.pinned_stream_key_id.as_deref())
        {
            Watch::Other => return false,
            Watch::New => {
                self.health.reset();
                self.signals = Signals::default();
            }
            Watch::Same => {}
        }
        if window {
            self.signals.update(&s, &set);
        }
        let delay = self.obs.delay_ms;
        self.health
            .sample(now, &s, &self.signals, &set, delay, window);
        self.last_sample = Some(s);
        self.last_sample_at = now;
        true
    }

    fn session_ended(&mut self, session_id: &str, reason: Option<EndReason>, now: u64) {
        // A replaced session's stream goes on under its successor.
        let replaced = reason == Some(EndReason::Replaced);
        if !self.sources.ended(session_id, replaced) {
            return;
        }
        let Some(cfg) = &self.cfg else { return };
        let stopped = reason == Some(EndReason::Stopped);
        self.health
            .ended(now, stopped, &cfg.settings, self.obs.delay_ms);
    }

    fn screen_changed(&mut self, now: u64) {
        let screen = self.health.screen;
        if screen == self.screen_before {
            return;
        }
        self.screen_before = screen;
        if screen == State::Gone {
            self.gone_since = Some(now as i64);
        } else {
            self.gone_since = None;
            self.stop_done = false;
        }
        if matches!(self.pause, Pause::Manual(s) if s != screen) {
            self.pause = Pause::None;
        }
    }

    pub(crate) fn issue(&mut self, cmd: Cmd, out: &mut Vec<Effect>) {
        let id = self.alloc_id();
        out.push(match &cmd {
            Cmd::Read => Effect::ReadScene { id },
            Cmd::Set(scene, _) => {
                self.obs.last_set = Some((scene.uuid.clone(), self.now));
                Effect::SetScene {
                    id,
                    scene: scene.clone(),
                }
            }
            Cmd::Warning(scene, visible) => Effect::SetWarning {
                id,
                scene: scene.clone(),
                visible: *visible,
            },
            Cmd::Stop => Effect::StopStream { id },
        });
        let before = self.obs.actual.clone();
        self.obs.inflight = Some(Inflight {
            id,
            cmd,
            sent: self.now,
            before,
            seen: Vec::new(),
        });
    }

    pub(crate) fn alloc_id(&mut self) -> u64 {
        self.next_id += 1;
        self.next_id - 1
    }
}
