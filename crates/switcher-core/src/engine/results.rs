//! Results of OBS commands and scene changes seen on air.

use super::{
    ANSWER_TIMEOUT_MS, Backoff, Cmd, CmdError, Engine, Inflight, MAX_DELAY_MS, OURS_MS, PROBE_MS,
    Pause, Reason,
};

/// Unanswered scene commands remembered.
const UNCONFIRMED_MAX: usize = 4;
use crate::settings::{Kind, SceneRef};

impl Engine {
    pub(super) fn obs_down(&mut self, now: u64) {
        self.obs.down = true;
        self.obs.actual = None;
        self.obs.probe_at = now + PROBE_MS;
        self.obs.last_error = Some("obs not running".into());
    }

    fn take_inflight(&mut self, id: u64) -> Option<Inflight> {
        if self.obs.parked.as_ref().is_some_and(|f| f.id == id) {
            return self.obs.parked.take();
        }
        self.obs.inflight.take_if(|f| f.id == id)
    }

    /// A command without an answer for [`ANSWER_TIMEOUT_MS`] failed; a late
    /// answer is ignored.
    pub(super) fn expire_command(&mut self, now: u64) {
        let late = |f: &mut Inflight| now >= f.sent + ANSWER_TIMEOUT_MS;
        self.obs.parked.take_if(late);
        if let Some(f) = self.obs.inflight.take_if(late) {
            self.lost(f, now);
        }
    }

    /// A command whose outcome is unknown: it may have run, so OBS is read
    /// before the next switch.
    fn lost(&mut self, f: Inflight, now: u64) {
        let read = matches!(f.cmd, Cmd::Read);
        // A warning needs nothing here: the scene of a show is not known to
        // be hidden since it was sent, a hide is retried.
        if let Cmd::Set(scene, _) = f.cmd {
            // Not if it was seen on air: then it surely ran.
            let on_air = self
                .obs
                .actual
                .as_ref()
                .is_some_and(|a| a.uuid == scene.uuid);
            if !on_air && !f.seen.contains(&scene.uuid) {
                if self.obs.unconfirmed.len() == UNCONFIRMED_MAX {
                    self.obs.unconfirmed.remove(0);
                }
                self.obs.unconfirmed.push((scene.uuid, now));
            }
            self.obs.must_read = true;
        }
        self.failed(CmdError::Unreachable, now, read);
    }

    pub(super) fn scene_read(&mut self, id: u64, result: Result<SceneRef, CmdError>, now: u64) {
        let Some(f) = self.take_inflight(id) else {
            return;
        };
        match result {
            Ok(scene) => {
                // A working read ends a backoff that a read started, not
                // one of a set, warning or stop.
                self.obs.down = false;
                if self.obs.read_failed || !self.obs.retry.failing() {
                    self.obs.retry = Backoff::default();
                    self.obs.last_error = None;
                }
                self.obs.read_rtt = now - f.sent;
                self.obs.read_at = Some(now);
                self.obs.must_read = false;
                self.observe(scene, now);
            }
            Err(e) => self.failed(e, now, true),
        }
    }

    pub(super) fn command_done(&mut self, id: u64, result: Result<(), CmdError>, now: u64) {
        let Some(f) = self.take_inflight(id) else {
            return;
        };
        if result.is_ok() {
            self.obs.retry = Backoff::default();
            self.obs.last_error = None;
        }
        if result == Err(CmdError::Unknown) {
            return self.lost(f, now);
        }
        match (f.cmd, result) {
            // The scene OBS named came as `SceneChanged` before this answer
            // (a manual change); without one, the read finds it.
            (Cmd::Set(..), Err(CmdError::SceneGuard)) => self.obs.must_read = true,
            (Cmd::Set(scene, reason), Ok(())) => {
                let took = self.obs.read_rtt + (now - f.sent);
                self.obs.delay_ms = ((3 * self.obs.delay_ms + took) / 4).min(MAX_DELAY_MS);
                self.obs.unconfirmed.retain(|u| u.0 != scene.uuid);
                // What was seen on air meanwhile wins over the answer: the
                // target, then another scene, is a manual change after ours;
                // another scene without the target has no known order.
                let apply = f.seen.last().is_none_or(|u| *u == scene.uuid);
                if !apply && !f.seen.contains(&scene.uuid) {
                    self.obs.must_read = true;
                }
                self.switched(scene, reason, f.before, apply, now);
            }
            (Cmd::Set(scene, reason), Err(CmdError::Missing)) => {
                self.obs.missing.insert(scene.uuid);
                if reason == Reason::Override {
                    self.hold.set = true;
                }
            }
            (Cmd::Warning(scene, true), Ok(())) => self.warning_on = Some(scene),
            (Cmd::Warning(scene, false), Ok(())) => {
                self.warning_on = None;
                self.warning_hidden.insert(scene.uuid);
            }
            // A scene without the source that was never shown there.
            (Cmd::Warning(scene, false), Err(CmdError::Missing)) if self.warning_on.is_none() => {
                self.warning_hidden.insert(scene.uuid);
            }
            (Cmd::Warning(..), Err(CmdError::Missing)) => {
                self.warning_on = None;
                self.warning_broken = true;
            }
            (Cmd::Stop, Ok(())) => self.stream_stopped(now),
            (Cmd::Stop, Err(CmdError::NotStreaming)) => self.stop_done = true,
            (_, Err(e)) => self.failed(e, now, false),
            (Cmd::Read, Ok(())) => {}
        }
    }

    fn failed(&mut self, e: CmdError, now: u64, read: bool) {
        self.obs.read_failed = read;
        if e == CmdError::ObsNotRunning {
            self.obs_down(now);
        } else {
            self.obs.retry.fail(now);
            self.obs.last_error = Some("obs command failed, retrying".into());
        }
    }

    /// A scene seen on air: from an event or a read.
    pub(super) fn observe(&mut self, scene: SceneRef, now: u64) {
        if let Some(f) = &mut self.obs.inflight {
            f.seen.push(scene.uuid.clone());
        }
        let prev = self.obs.actual.replace(scene.clone());
        let changed = prev.as_ref().is_some_and(|p| p.uuid != scene.uuid);
        let ours = changed && self.ours(&scene.uuid, now);
        let Some(cfg) = &self.cfg else {
            if changed || prev.is_none() {
                self.obs.since = now;
            }
            return;
        };
        let kind = cfg.kind(&scene.uuid);
        self.obs.missing.remove(&scene.uuid);
        if kind == Kind::Live {
            self.last_live = Some(scene.uuid.clone());
        }
        let Some(prev) = prev else {
            // First look (startup check): no judgement about who changed it.
            self.obs.since = now;
            self.pause = Pause::on(kind);
            self.judge_resumed(kind);
            return;
        };
        if !changed {
            return;
        }
        self.obs.since = now;
        self.pause = if kind != Kind::Other && !ours && cfg.kind(&prev.uuid) != Kind::Other {
            Pause::Manual(self.health.screen)
        } else {
            Pause::on(kind)
        };
    }

    /// The first look at the scene on air after an outage was taken over:
    /// the last run already did what it asked for, so another managed scene
    /// is the user's choice.
    pub(super) fn judge_resumed(&mut self, kind: Kind) {
        if std::mem::take(&mut self.resumed) && matches!(kind, Kind::Live | Kind::Low) {
            self.pause = Pause::Manual(self.health.screen);
        }
    }

    /// The kind of the scene on air; `None`: not read yet, or switched off.
    pub(super) fn kind_on_air(&self) -> Option<Kind> {
        let scene = self.obs.actual.as_ref()?;
        Some(self.cfg.as_ref()?.kind(&scene.uuid))
    }

    /// After a config change: the scene on air is judged as on a first look
    /// when the change made it managed or unmanaged, or switched the engine
    /// on. `was`: [`Self::kind_on_air`] before. Else the pause stays as it
    /// is, also none on an unmanaged scene (taking over after a hold).
    pub(super) fn rejudge(&mut self, was: Option<Kind>) {
        let Some(kind) = self.kind_on_air() else {
            return;
        };
        if kind == Kind::Live {
            self.last_live = self.obs.actual.as_ref().map(|s| s.uuid.clone());
        }
        if was.is_none_or(|w| (w == Kind::Other) != (kind == Kind::Other)) {
            self.pause = Pause::on(kind);
        }
    }

    /// Our change: the target of the command in flight, of one in the last
    /// 3 s, or of one that never got an answer.
    fn ours(&mut self, uuid: &str, now: u64) -> bool {
        let in_flight = matches!(&self.obs.inflight, Some(Inflight { cmd: Cmd::Set(s, _), .. }) if s.uuid == uuid);
        let recent = self
            .obs
            .last_set
            .as_ref()
            .is_some_and(|(u, t)| u == uuid && now <= t + OURS_MS);
        self.obs
            .unconfirmed
            .retain(|u| now < u.1 + ANSWER_TIMEOUT_MS);
        let len = self.obs.unconfirmed.len();
        self.obs.unconfirmed.retain(|u| u.0 != uuid);
        in_flight || recent || self.obs.unconfirmed.len() < len
    }
}
