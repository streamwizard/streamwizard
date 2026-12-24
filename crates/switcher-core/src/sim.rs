//! An instant fake OBS and rest-api around an [`Engine`], for tests and the
//! replay tool. Commands succeed at once unless told otherwise, and OBS
//! echoes a scene change as `obs_scene_changed`, like the real one.

use std::collections::VecDeque;

use crate::{
    CmdError, Config, Effect, Engine, Input, Outage, Sample, SceneRef, Status, Transition,
};

/// More effects than this from one input means a loop.
pub const MAX_EFFECTS_AT_ONCE: usize = 200;

/// One scene change the engine made.
#[derive(Debug, Clone)]
pub struct SetRecord {
    pub at: u64,
    pub scene: SceneRef,
    pub from: SceneRef,
    /// Since when `from` was on air.
    pub from_since: u64,
    /// The engine's status right after it asked for the change.
    pub status: Status,
}

#[derive(Debug, Clone)]
pub struct Sim {
    pub engine: Engine,
    pub now: u64,
    /// The scene OBS shows, and since when.
    pub scene: SceneRef,
    pub scene_since: u64,
    pub sets: Vec<SetRecord>,
    /// Reports rest-api accepted.
    pub transitions: Vec<Transition>,
    pub effects: Vec<(u64, Effect)>,
    /// OBS commands fail with this while set.
    pub obs_error: Option<CmdError>,
    /// Only scene sets fail with this.
    pub set_error: Option<CmdError>,
    /// Only warning commands fail with this.
    pub warning_error: Option<CmdError>,
    /// OBS commands are lost: not run, no answer.
    pub lose_commands: bool,
    /// Scene sets run (and OBS reports the change) but the answer is lost.
    pub lose_set_answers: bool,
    /// Warning commands are lost.
    pub lose_warnings: bool,
    /// Scene UUIDs OBS does not have.
    pub missing: Vec<String>,
    pub rest_ok: bool,
    pub streaming: bool,
    pub warning: Option<SceneRef>,
    pub hold_clears: u32,
    pub status: Option<Status>,
    /// What the engine stored; `outage_ok` false: the store fails.
    pub outage: Option<Outage>,
    pub outage_ok: bool,
}

impl Sim {
    pub fn new(cfg: Config, scene: SceneRef, now: u64) -> Self {
        let mut sim = Self {
            engine: Engine::new(Some(cfg), now),
            now,
            scene,
            scene_since: now,
            sets: Vec::new(),
            transitions: Vec::new(),
            effects: Vec::new(),
            obs_error: None,
            set_error: None,
            warning_error: None,
            lose_commands: false,
            lose_set_answers: false,
            lose_warnings: false,
            missing: Vec::new(),
            rest_ok: true,
            streaming: true,
            warning: None,
            hold_clears: 0,
            status: None,
            outage: None,
            outage_ok: true,
        };
        sim.input(Input::Tick);
        sim
    }

    /// The switcher restarts and is back at `t`: a new engine for the same
    /// OBS, with what the last one stored.
    pub fn restart(&mut self, cfg: Config, t: u64) {
        self.now = self.now.max(t);
        self.engine = Engine::new(None, self.now);
        self.input(Input::Config(Some(Box::new(cfg))));
        if let Some(o) = self.outage.clone() {
            self.input(Input::Outage(o));
        }
    }

    /// Moves time to `t`, ticking the engine at every deadline on the way.
    pub fn at(&mut self, t: u64) {
        let mut ticks = 0;
        while let Some(d) = self.engine.next_deadline()
            && d <= t
        {
            ticks += 1;
            assert!(ticks <= 100_000, "deadline loop at {d}");
            self.now = d;
            self.input(Input::Tick);
        }
        self.now = self.now.max(t);
    }

    pub fn sample(&mut self, t: u64, s: Sample) {
        self.at(t);
        self.input(Input::Sample(Box::new(s)));
    }

    /// An `ingest_stats_now` sample (sent at once on a feed state change).
    pub fn sample_now(&mut self, t: u64, s: Sample) {
        self.at(t);
        self.input(Input::SampleNow(Box::new(s)));
    }

    /// The user picks a scene in OBS.
    pub fn manual(&mut self, scene: SceneRef) {
        if scene != self.scene {
            self.scene = scene.clone();
            self.scene_since = self.now;
        }
        self.input(Input::SceneChanged(scene));
    }

    /// Hands `input` to the engine and answers its effects until none are left.
    /// Panics past [`MAX_EFFECTS_AT_ONCE`]: an effect loop fails the test
    /// instead of eating the machine's memory.
    pub fn input(&mut self, input: Input) {
        let mut queue = VecDeque::from([input]);
        let mut n = 0;
        while let Some(i) = queue.pop_front() {
            for e in self.engine.handle(i, self.now) {
                n += 1;
                assert!(
                    n <= MAX_EFFECTS_AT_ONCE,
                    "effect loop at {}: {e:?}",
                    self.now
                );
                self.effects.push((self.now, e.clone()));
                self.answer(e, &mut queue);
            }
        }
    }

    fn answer(&mut self, e: Effect, queue: &mut VecDeque<Input>) {
        let fail = self.obs_error;
        let obs_cmd = !matches!(
            e,
            Effect::ReportTransition { .. }
                | Effect::ClearHold { .. }
                | Effect::StoreOutage { .. }
                | Effect::PublishStatus(_)
        );
        let lost_warning = self.lose_warnings && matches!(e, Effect::SetWarning { .. });
        if (obs_cmd && self.lose_commands) || lost_warning {
            return;
        }
        match e {
            Effect::ReadScene { id } => {
                let result = fail.map_or_else(|| Ok(self.scene.clone()), Err);
                queue.push_back(Input::SceneRead { id, result });
            }
            Effect::SetScene { id, scene } => {
                let result = match fail.or(self.set_error) {
                    Some(err) => Err(err),
                    None if self.missing.contains(&scene.uuid) => Err(CmdError::Missing),
                    None => Ok(()),
                };
                if result.is_ok() {
                    self.sets.push(SetRecord {
                        at: self.now,
                        scene: scene.clone(),
                        from: self.scene.clone(),
                        from_since: self.scene_since,
                        status: self.engine.status(self.now),
                    });
                    self.scene = scene.clone();
                    self.scene_since = self.now;
                }
                if !(result.is_ok() && self.lose_set_answers) {
                    queue.push_back(Input::CommandDone { id, result });
                }
                if result.is_ok() {
                    queue.push_back(Input::SceneChanged(scene));
                }
            }
            Effect::SetWarning { id, scene, visible } => {
                let result = fail.or(self.warning_error).map_or(Ok(()), Err);
                if result.is_ok() {
                    self.warning = visible.then_some(scene);
                }
                queue.push_back(Input::CommandDone { id, result });
            }
            Effect::StopStream { id } => {
                let result = match fail {
                    Some(err) => Err(err),
                    None if !self.streaming => Err(CmdError::NotStreaming),
                    None => Ok(()),
                };
                if result.is_ok() {
                    self.streaming = false;
                }
                queue.push_back(Input::CommandDone { id, result });
            }
            Effect::ReportTransition { id, transition } => {
                if self.rest_ok {
                    self.transitions.push(transition);
                }
                queue.push_back(Input::ReportDone {
                    id,
                    ok: self.rest_ok,
                });
            }
            Effect::ClearHold { id } => {
                self.hold_clears += u32::from(self.rest_ok);
                queue.push_back(Input::ReportDone {
                    id,
                    ok: self.rest_ok,
                });
            }
            Effect::StoreOutage { id, outage } => {
                if self.outage_ok {
                    self.outage = outage;
                }
                queue.push_back(Input::ReportDone {
                    id,
                    ok: self.outage_ok,
                });
            }
            Effect::PublishStatus(s) => self.status = Some(*s),
        }
    }
}
