//! Scene control (§17.5): may I switch, and to what?

use super::{Cmd, Effect, Engine, FRESH_READ_MS, Mode, PROBE_MS, Pause, Reason, Transition};
use crate::health::Verdict;
use crate::settings::{Kind, SceneRef, ms};

impl Engine {
    pub(crate) fn mode(&self, now: u64) -> Mode {
        let Some(cfg) = &self.cfg else {
            return Mode::Unconfigured;
        };
        if cfg.live_scenes.is_empty() || cfg.offline_scene.is_none() {
            Mode::Unconfigured
        } else if self.obs.down {
            Mode::ObsUnavailable
        } else if cfg.active_hold(now).is_some() {
            Mode::Hold
        } else if self.pause != Pause::None {
            Mode::Paused
        } else {
            Mode::Auto
        }
    }

    /// The scene health asks for, skipping scenes OBS said are missing.
    pub(crate) fn wanted(&self, now: u64) -> Option<(SceneRef, Reason)> {
        let cfg = self.cfg.as_ref()?;
        let ok = |s: &&SceneRef| !self.obs.missing.contains(&s.uuid);
        let offline = cfg.offline_scene.as_ref().filter(ok);
        let verdict = self.health.verdict(now)?;
        // While video is missing only `GONE` has an opinion: no switch to a
        // better or a low scene with nothing arriving.
        if self.health.absent() && verdict != Verdict::Gone {
            return None;
        }
        let (scene, reason) = match verdict {
            Verdict::Good => {
                let last = self.last_live.as_ref();
                let live = cfg
                    .live_scenes
                    .iter()
                    .find(|s| Some(&s.uuid) == last)
                    .filter(ok);
                (
                    live.or_else(|| cfg.live_scenes.iter().find(ok))?,
                    Reason::AutoRecover,
                )
            }
            Verdict::Poor => (
                cfg.low_scene.as_ref().filter(ok).or(offline)?,
                Reason::AutoFallback,
            ),
            Verdict::Gone => (offline?, Reason::AutoOffline),
            Verdict::Checking | Verdict::Blind => return None,
        };
        Some((scene.clone(), reason))
    }

    /// The switch to make now, if any. `min_scene_time_s` delays only a
    /// switch to a better scene.
    fn switch_due(&self, now: u64) -> Option<(SceneRef, Reason)> {
        let (target, reason) = self.wanted(now)?;
        let actual = self.obs.actual.as_ref()?;
        if target.uuid == actual.uuid {
            return None;
        }
        let cfg = self.cfg.as_ref()?;
        let ranks = (cfg.kind(&target.uuid).rank(), cfg.kind(&actual.uuid).rank());
        let better = matches!(ranks, (Some(t), Some(a)) if t > a);
        if better && now < self.obs.since + ms(cfg.settings.min_scene_time_s) {
            return None;
        }
        Some((target, reason))
    }

    /// A switch health asks for that the engine does not make now, as the
    /// transition it would report, and why not: `hold`, `manual` (the user
    /// moved between managed scenes), `unmanaged_scene`, `obs_unavailable`
    /// or `min_scene_time`. For the decision log only (§17.12); ask it
    /// after [`Engine::handle`].
    pub fn skipped(&self, now: u64) -> Option<(Transition, &'static str)> {
        let (target, reason) = self.wanted(now)?;
        let actual = self.obs.actual.as_ref();
        if actual.is_some_and(|a| a.uuid == target.uuid) {
            return None;
        }
        let why = match self.mode(now) {
            Mode::Unconfigured => return None,
            Mode::ObsUnavailable => "obs_unavailable",
            Mode::Hold => "hold",
            Mode::Paused if self.pause == Pause::Unmanaged => "unmanaged_scene",
            Mode::Paused => "manual",
            // Not read yet (startup), or a switch is due: not a skip.
            Mode::Auto if actual.is_none() || self.switch_due(now).is_some() => return None,
            Mode::Auto => "min_scene_time",
        };
        let t = self.transition(actual.cloned(), Some(target), reason, None, now);
        Some((t, why))
    }

    /// The scene set `id` still waiting for its answer, as the transition
    /// it would report (from: on air when it was sent). For the decision
    /// log only: ask it before handing the answer to [`Engine::handle`].
    pub fn pending_switch(&self, id: u64) -> Option<Transition> {
        let f = [&self.obs.inflight, &self.obs.parked]
            .into_iter()
            .flatten()
            .find(|f| f.id == id)?;
        let Cmd::Set(scene, reason) = &f.cmd else {
            return None;
        };
        let t = self.transition(
            f.before.clone(),
            Some(scene.clone()),
            *reason,
            None,
            self.now,
        );
        Some(t)
    }

    pub(crate) fn reconcile(&mut self, now: u64, out: &mut Vec<Effect>) {
        self.hold_expiry(now);
        let mode = self.mode(now);
        // A due switch does not wait for a warning command's answer.
        let warning = matches!(&self.obs.inflight, Some(f) if matches!(f.cmd, Cmd::Warning(..)));
        if warning
            && self.obs.parked.is_none()
            && mode == Mode::Auto
            && self.switch_due(now).is_some()
        {
            self.obs.parked = self.obs.inflight.take();
        }
        if mode == Mode::Unconfigured || self.obs.inflight.is_some() || now < self.obs.retry.next_at
        {
            return;
        }
        if self.obs.down {
            if now >= self.obs.probe_at {
                self.obs.probe_at = now + PROBE_MS;
                self.issue(Cmd::Read, out);
            }
            return;
        }
        let Some(actual) = self.obs.actual.clone() else {
            return self.issue(Cmd::Read, out);
        };
        if self.obs.must_read {
            return self.issue(Cmd::Read, out);
        }
        match mode {
            Mode::Hold if !self.hold.set => {
                let scene = self
                    .cfg
                    .as_ref()
                    .and_then(|c| c.active_hold(now))
                    .map(|h| h.scene.clone());
                match scene {
                    Some(s) if s.uuid != actual.uuid => {
                        return self.issue(Cmd::Set(s, Reason::Override), out);
                    }
                    _ => self.hold.set = true,
                }
            }
            Mode::Auto => {
                if let Some((target, reason)) = self.switch_due(now) {
                    // Check OBS right before the switch: events can get lost.
                    let fresh = self.obs.read_at.is_some_and(|t| now < t + FRESH_READ_MS);
                    let cmd = if fresh {
                        Cmd::Set(target, reason)
                    } else {
                        Cmd::Read
                    };
                    return self.issue(cmd, out);
                }
            }
            _ => {}
        }
        self.extras(now, mode, out);
    }

    /// Clears an expired hold at rest-api, and takes over from whatever is
    /// on air when a hold ends.
    fn hold_expiry(&mut self, now: u64) {
        let Some(cfg) = &self.cfg else { return };
        let active = cfg.active_hold(now).is_some();
        if cfg.hold.is_some() && !active && !self.hold.cleared {
            self.hold.cleared = true;
            let id = self.alloc_id();
            self.reports.push(id, super::extras::Report::ClearHold);
        }
        if self.hold.active && !active {
            self.pause = Pause::None;
            self.hold.set = false;
        }
        self.hold.active = active;
    }

    /// Bookkeeping of a switch OBS confirmed. `from` was on air when it was
    /// sent; `apply`: nothing else was seen on air after it.
    pub(crate) fn switched(
        &mut self,
        scene: SceneRef,
        reason: Reason,
        from: Option<SceneRef>,
        apply: bool,
        now: u64,
    ) {
        let kind = |s: &SceneRef| self.cfg.as_ref().map_or(Kind::Other, |c| c.kind(&s.uuid));
        let from_kind = from.as_ref().map_or(Kind::Other, kind);
        let to_kind = kind(&scene);
        if reason == Reason::Override {
            self.hold.set = true;
        }
        if apply {
            let prev = self.obs.actual.replace(scene.clone());
            if prev.is_none_or(|p| p.uuid != scene.uuid) {
                self.obs.since = now;
            }
            if to_kind == Kind::Live {
                self.last_live = Some(scene.uuid.clone());
            }
            if reason != Reason::Override {
                self.pause = Pause::None;
            }
        }
        let chat = self.chat_for(reason, from_kind, now);
        self.report(from, Some(scene), reason, chat, now);
    }
}
