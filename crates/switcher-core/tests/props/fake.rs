//! A fake OBS that answers late, out of order, wrongly or not at all, and
//! a record of what really happened (feed, samples, scenes, config) that
//! judges every scene switch and stop when the engine asks for it, without
//! looking at the engine's own mode or verdict.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use switcher_core::{CmdError, Config, Effect, Engine, Input, Kind, Sample, SceneRef};

use crate::common::START;

/// How the fake treats OBS commands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Policy {
    Instant,
    Fail(CmdError),
    /// Scene sets fail with 600.
    SetMissing,
    /// Warning commands fail with 600.
    WarningMissing,
    /// Not run, no answer.
    Lose,
    /// Run, answer lost.
    LoseAnswer,
    /// Held until delivered, in any order.
    Delay,
}

pub struct Fake {
    pub e: Engine,
    pub now: u64,
    pub scene: SceneRef,
    pub scene_since: u64,
    pub streaming: bool,
    pub policy: Policy,
    pub delay_events: bool,
    pending: Vec<Effect>,
    /// OBS's events not yet delivered; `true`: the user's change.
    events: VecDeque<(SceneRef, bool)>,
    pub log: Vec<(u64, Effect)>,
    pub switches: usize,
    // The record.
    pub cfg: Option<Config>,
    pub feed_up_since: Option<u64>,
    /// Per stream key.
    keys: BTreeMap<String, KeyRec>,
    /// The last sample of any key.
    last_any: Option<u64>,
    retired: BTreeSet<String>,
    /// The user changed between managed scenes, the engine saw it, and no
    /// input that could change health came since.
    manual_managed: Option<u64>,
    /// Scene commands the engine sent: (uuid, at).
    sent_sets: Vec<(String, u64)>,
    /// A hold that must reach OBS: (scene, since).
    hold_wait: Option<(SceneRef, u64)>,
    /// When the user put OBS on an unmanaged scene (cleared by a managed one).
    manual_other_at: Option<u64>,
    /// When the engine was shown that change (an event or a read), and it
    /// could not take it for its own command.
    user_paused_at: Option<u64>,
    /// The scene the engine was last told about, and since when: what it
    /// can know of OBS (a read shows only the scene, not since when).
    told: Option<SceneRef>,
    told_since: u64,
    /// The latest OBS command: (id, sent at).
    latest_cmd: Option<(u64, u64)>,
}

#[derive(Debug, Clone, Default)]
struct KeyRec {
    last_sample: Option<u64>,
    last_present: Option<u64>,
    /// The last thing known says there is no video.
    no_video: bool,
    current: Option<String>,
}

impl Fake {
    pub fn new(cfg: Config, scene: SceneRef) -> Self {
        let mut f = Self {
            e: Engine::new(Some(cfg.clone()), START),
            now: START,
            scene,
            scene_since: 0,
            streaming: true,
            policy: Policy::Instant,
            delay_events: false,
            pending: Vec::new(),
            events: VecDeque::new(),
            log: Vec::new(),
            switches: 0,
            cfg: Some(cfg),
            feed_up_since: Some(START),
            keys: BTreeMap::new(),
            last_any: None,
            retired: BTreeSet::new(),
            manual_managed: None,
            sent_sets: Vec::new(),
            hold_wait: None,
            manual_other_at: None,
            user_paused_at: None,
            told: None,
            told_since: 0,
            latest_cmd: None,
        };
        f.input(Input::Tick);
        f
    }

    pub fn at(&mut self, t: u64) {
        let mut ticks = 0;
        while let Some(d) = self.e.next_deadline()
            && d <= t
        {
            ticks += 1;
            assert!(ticks < 10_000, "deadline loop");
            assert!(d > self.now, "deadline not after now");
            self.now = d;
            self.input(Input::Tick);
        }
        self.now = self.now.max(t);
    }

    pub fn sample(&mut self, s: Sample, now: bool) {
        let id = s.session_id.clone();
        self.manual_managed = None;
        if !self.retired.contains(&id) {
            let key = s.stream_key_id.clone().unwrap_or_else(|| id.clone());
            let rec = self.keys.entry(key).or_default();
            if let Some(cur) = rec.current.replace(id.clone())
                && cur != id
            {
                self.retired.insert(cur);
            }
            let present = s.kbps.is_some_and(|k| k > 0.0)
                && s.feed_state != Some(switcher_core::FeedState::Down);
            rec.last_sample = Some(self.now);
            rec.no_video = !present;
            if present {
                rec.last_present = Some(self.now);
            }
            self.last_any = Some(self.now);
        }
        self.input(if now {
            Input::SampleNow(Box::new(s))
        } else {
            Input::Sample(Box::new(s))
        });
    }

    pub fn ended(&mut self, session: &str, reason: Option<switcher_core::EndReason>) {
        self.manual_managed = None;
        if reason != Some(switcher_core::EndReason::Replaced) {
            for rec in self
                .keys
                .values_mut()
                .filter(|r| r.current.as_deref() == Some(session))
            {
                rec.no_video = true;
            }
        }
        self.retired.insert(session.to_owned());
        self.input(Input::SessionEnded {
            session_id: session.into(),
            reason,
        });
    }

    /// The record of the camera the engine must watch: the pinned key, or
    /// the only one; `None` when that is not clear (two keys, no pin).
    fn judged(&self) -> Option<Option<&KeyRec>> {
        let pin = self
            .cfg
            .as_ref()
            .and_then(|c| c.pinned_stream_key_id.as_deref());
        match pin {
            Some(p) => Some(self.keys.get(p)),
            None if self.keys.len() <= 1 => Some(self.keys.values().next()),
            None => None,
        }
    }

    pub fn set_policy(&mut self, p: Policy) {
        if p != Policy::Instant {
            self.hold_wait = None;
        }
        self.policy = p;
    }

    /// A hold must reach OBS within 35 s (timeouts and backoff included)
    /// while OBS answers at once.
    pub fn check_hold(&mut self) {
        let Some((scene, since)) = self.hold_wait.clone() else {
            return;
        };
        let expired = self
            .cfg
            .as_ref()
            .and_then(|c| c.hold.as_ref())
            .and_then(|h| h.expires_at_ms);
        if self.scene == scene || expired.is_some_and(|e| e <= self.now) {
            self.hold_wait = None;
        } else {
            assert!(
                self.now < since + 35_000,
                "hold {} never applied",
                scene.name
            );
        }
    }

    pub fn feed(&mut self, up: bool) {
        self.manual_managed = None;
        self.feed_up_since = if up {
            self.feed_up_since.or(Some(self.now))
        } else {
            None
        };
        self.input(if up { Input::FeedUp } else { Input::FeedDown });
    }

    pub fn configure(&mut self, cfg: Option<Config>) {
        self.manual_other_at = None;
        self.user_paused_at = None;
        self.manual_managed = None;
        let now = self.now;
        let active = cfg
            .as_ref()
            .and_then(|c| c.hold.clone())
            .filter(|h| h.expires_at_ms.is_none_or(|e| now < e));
        let changed = self
            .cfg
            .as_ref()
            .is_none_or(|old| old.hold != cfg.as_ref().and_then(|c| c.hold.clone()));
        if active.is_none() {
            self.hold_wait = None;
        } else if changed && self.policy == Policy::Instant {
            self.hold_wait = active.map(|h| (h.scene, now));
        }
        self.cfg.clone_from(&cfg);
        self.input(Input::Config(cfg.map(Box::new)));
    }

    pub fn manual(&mut self, scene: SceneRef) {
        // Picking the scene already on air changes nothing OBS reports.
        if scene != self.scene {
            self.scene = scene.clone();
            self.scene_since = self.now;
            self.manual_other_at = (self.kind(&scene) == Kind::Other).then_some(self.now);
        }
        self.event(scene, true);
    }

    pub fn obs(&mut self, up: bool) {
        self.manual_managed = None;
        self.hold_wait = None;
        self.streaming |= up;
        self.input(if up {
            Input::ObsStarted
        } else {
            Input::ObsStopped
        });
    }

    pub fn deliver(&mut self, i: usize) {
        if !self.pending.is_empty() {
            let e = self.pending.remove(i % self.pending.len());
            let mut q = VecDeque::new();
            self.run(e, &mut q, true);
            self.drain(q);
        }
    }

    pub fn flush_events(&mut self) {
        let events: Vec<_> = self.events.drain(..).collect();
        for (s, manual) in events {
            self.tell(s, manual);
        }
    }

    fn event(&mut self, scene: SceneRef, manual: bool) {
        if self.delay_events {
            self.events.push_back((scene, manual));
        } else {
            self.tell(scene, manual);
        }
    }

    fn tell(&mut self, scene: SceneRef, manual: bool) {
        let prev = self.told.clone();
        self.note_told(&scene);
        self.note_unmanaged(prev.as_ref(), &scene);
        // A manual change between managed scenes, not one the engine could
        // take for its own (a target it sent in the last 31 s), no hold.
        let now = self.now;
        let managed = |s: &SceneRef| self.kind(s) != Kind::Other;
        let ours = self
            .sent_sets
            .iter()
            .any(|(u, t)| *u == scene.uuid && now < t + 31_000);
        let held = self.cfg.as_ref().and_then(|c| c.hold.as_ref()).is_some();
        if manual
            && prev.as_ref().is_some_and(|p| *p != scene && managed(p))
            && managed(&scene)
            && !ours
            && !held
        {
            self.manual_managed = Some(now);
        }
        self.input(Input::SceneChanged(scene));
    }

    /// The engine is shown `scene` after `prev`: the user's unmanaged scene
    /// starts a pause, unless it is a target of ours; a managed one ends it.
    fn note_unmanaged(&mut self, prev: Option<&SceneRef>, scene: &SceneRef) {
        let now = self.now;
        let ours = self
            .sent_sets
            .iter()
            .any(|(u, t)| *u == scene.uuid && now < t + 31_000);
        if self.kind(scene) != Kind::Other {
            self.user_paused_at = None;
        } else if self.manual_other_at.is_some() && prev != Some(scene) && !ours {
            self.user_paused_at = Some(now);
        }
    }

    fn note_told(&mut self, scene: &SceneRef) {
        if self.told.as_ref() != Some(scene) {
            self.told = Some(scene.clone());
            self.told_since = self.now;
        }
    }

    pub fn input(&mut self, i: Input) {
        self.drain(VecDeque::from([i]));
    }

    fn drain(&mut self, mut q: VecDeque<Input>) {
        let mut n = 0;
        while let Some(i) = q.pop_front() {
            for eff in self.e.handle(i, self.now) {
                n += 1;
                assert!(n <= 200, "effect loop at {}: {eff:?}", self.now);
                self.log.push((self.now, eff.clone()));
                self.judge(&eff);
                if let Effect::ReadScene { id }
                | Effect::SetScene { id, .. }
                | Effect::SetWarning { id, .. }
                | Effect::StopStream { id } = eff
                {
                    self.latest_cmd = Some((id, self.now));
                }
                self.route(eff, &mut q);
            }
        }
    }

    fn route(&mut self, eff: Effect, q: &mut VecDeque<Input>) {
        match (&eff, self.policy) {
            (
                Effect::ReportTransition { id, .. }
                | Effect::ClearHold { id }
                | Effect::StoreOutage { id, .. },
                _,
            ) => {
                q.push_back(Input::ReportDone { id: *id, ok: true });
            }
            (Effect::PublishStatus(_), _) => {}
            (_, Policy::Instant) => self.run(eff, q, true),
            (_, Policy::Delay) => self.pending.push(eff),
            (_, Policy::Lose) => {}
            (Effect::ReadScene { id }, Policy::Fail(err)) => {
                q.push_back(Input::SceneRead {
                    id: *id,
                    result: Err(err),
                });
            }
            (_, Policy::Fail(err)) => q.push_back(Input::CommandDone {
                id: id_of(&eff),
                result: Err(err),
            }),
            (Effect::SetScene { id, .. }, Policy::SetMissing)
            | (Effect::SetWarning { id, .. }, Policy::WarningMissing) => {
                q.push_back(Input::CommandDone {
                    id: *id,
                    result: Err(CmdError::Missing),
                });
            }
            (_, Policy::LoseAnswer) => {
                let mut lost = VecDeque::new();
                self.run(eff, &mut lost, false);
                // Keep OBS's own events, drop the answers.
                q.extend(
                    lost.into_iter()
                        .filter(|i| matches!(i, Input::SceneChanged(_))),
                );
            }
            _ => self.run(eff, q, true),
        }
    }

    /// Whether the engine will take this answer: only the latest OBS command
    /// counts, and only within its 15 s.
    fn accepted(&self, id: u64) -> bool {
        self.latest_cmd
            .is_some_and(|(i, sent)| i == id && self.now < sent + 15_000)
    }

    /// Runs a command on the fake OBS and queues its answer.
    fn run(&mut self, eff: Effect, q: &mut VecDeque<Input>, answered: bool) {
        match eff {
            Effect::ReadScene { id } => {
                let scene = self.scene.clone();
                if answered && self.accepted(id) {
                    let prev = self.told.clone();
                    self.note_told(&scene);
                    self.note_unmanaged(prev.as_ref(), &scene);
                }
                q.push_back(Input::SceneRead {
                    id,
                    result: Ok(scene),
                });
            }
            Effect::SetScene { id, scene } => {
                if scene != self.scene {
                    self.scene = scene.clone();
                    self.scene_since = self.now;
                }
                if answered && self.accepted(id) {
                    self.note_told(&scene);
                }
                q.push_back(Input::CommandDone { id, result: Ok(()) });
                if self.delay_events {
                    self.events.push_back((scene, false));
                } else {
                    self.note_told(&scene);
                    q.push_back(Input::SceneChanged(scene));
                }
            }
            Effect::SetWarning { id, .. } => q.push_back(Input::CommandDone { id, result: Ok(()) }),
            Effect::StopStream { id } => {
                let result = if self.streaming {
                    Ok(())
                } else {
                    Err(CmdError::NotStreaming)
                };
                self.streaming = false;
                q.push_back(Input::CommandDone { id, result });
            }
            _ => {}
        }
    }

    fn kind(&self, s: &SceneRef) -> Kind {
        self.cfg.as_ref().map_or(Kind::Other, |c| c.kind(&s.uuid))
    }

    /// The "Never" list and auto stop, against the record.
    fn judge(&mut self, eff: &Effect) {
        let now = self.now;
        let obs_cmd = matches!(
            eff,
            Effect::ReadScene { .. }
                | Effect::SetScene { .. }
                | Effect::SetWarning { .. }
                | Effect::StopStream { .. }
        );
        if obs_cmd {
            assert!(self.cfg.is_some(), "OBS command while disabled: {eff:?}");
        }
        if let Effect::SetScene { scene, .. } = eff {
            self.switches += 1;
            self.sent_sets.retain(|s| now < s.1 + 31_000);
            self.sent_sets.push((scene.uuid.clone(), now));
        }
        let Some(cfg) = &self.cfg else { return };
        let feed_ok = self
            .feed_up_since
            .is_some_and(|up| now >= up + 3_000 || self.last_any.is_some_and(|t| t >= up));
        let judged = self.judged();
        let silent = |r: Option<&KeyRec>| {
            r.and_then(|r| r.last_sample)
                .is_none_or(|t| now >= t + 3_000)
        };
        match eff {
            Effect::SetScene { scene, .. } => {
                let hold = cfg
                    .hold
                    .as_ref()
                    .filter(|h| h.expires_at_ms.is_none_or(|e| now < e));
                if let Some(h) = hold {
                    assert_eq!(*scene, h.scene, "held: only the hold scene");
                    return;
                }
                assert!(feed_ok, "switch while the feed is down or just back");
                match (cfg.kind(&scene.uuid), judged) {
                    (Kind::Other, _) => panic!("switch to an unmanaged scene outside a hold"),
                    (_, None) => {}
                    (Kind::Live | Kind::Low, Some(r)) => {
                        assert!(!silent(r), "switch to {} while blind", scene.name)
                    }
                    (Kind::Offline, Some(r)) => assert!(
                        !silent(r)
                            // No record of this camera yet.
                            || r.is_none_or(
                                |r| r.no_video || r.last_sample.is_some_and(|t| now >= t + 15_000)
                            ),
                        "offline on silence before 15 s"
                    ),
                }
                // A manual change between managed scenes pauses until health
                // can have changed: here no input came, video was there and
                // any screen-time change was due (6 s), silence < 15 s.
                if let (Some(m), Some(Some(r))) = (self.manual_managed, judged)
                    && self.told.as_ref() == Some(&self.scene)
                {
                    let quiet = !r.no_video && r.last_sample.is_some_and(|t| now < t + 15_000);
                    assert!(!(quiet && now >= m + 6_000), "switch during a manual pause");
                }
                if self.told.as_ref() == Some(&self.scene) {
                    // A hold that ended after the user's change takes over.
                    let took_over = |m: u64| {
                        cfg.hold
                            .as_ref()
                            .and_then(|h| h.expires_at_ms)
                            .is_some_and(|e| m < e && e <= now)
                    };
                    let on_other = cfg.kind(&self.scene.uuid) == Kind::Other;
                    // ... and only once the engine saw that change as a change.
                    let paused = on_other && self.user_paused_at.is_some_and(|m| !took_over(m));
                    assert!(!paused, "switch while paused on an unmanaged scene");
                    let rank = |k: Kind| match k {
                        Kind::Live => Some(2),
                        Kind::Low => Some(1),
                        Kind::Offline => Some(0),
                        Kind::Other => None,
                    };
                    let (to, from) = (
                        rank(cfg.kind(&scene.uuid)),
                        rank(cfg.kind(&self.scene.uuid)),
                    );
                    if let (Some(to), Some(from)) = (to, from)
                        && to > from
                    {
                        let min = (cfg.settings.min_scene_time_s * 1000.0).round() as u64;
                        // Judged by what the engine could know: a change it
                        // was never told of (a lost event) it cannot count.
                        let since = self.told_since;
                        assert!(now >= since + min, "better scene after {} ms", now - since);
                    }
                }
            }
            Effect::StopStream { .. } => {
                let minutes = cfg.auto_stop_minutes.expect("stop without auto stop");
                assert!(feed_ok, "stop while the feed is down or just back");
                if let Some(r) = judged {
                    assert!(
                        r.is_some_and(|r| r.no_video),
                        "stop without evidence of no video"
                    );
                    let quiet = u64::from(minutes) * 60_000;
                    let present = r.and_then(|r| r.last_present);
                    assert!(present.is_none_or(|t| now >= t + quiet), "stop too soon");
                }
            }
            _ => {}
        }
    }
}

fn id_of(e: &Effect) -> u64 {
    match e {
        Effect::ReadScene { id }
        | Effect::SetScene { id, .. }
        | Effect::SetWarning { id, .. }
        | Effect::StopStream { id }
        | Effect::ReportTransition { id, .. }
        | Effect::StoreOutage { id, .. }
        | Effect::ClearHold { id } => *id,
        Effect::PublishStatus(_) => 0,
    }
}
