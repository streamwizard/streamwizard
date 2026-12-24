//! Running one engine effect. OBS commands and reports go to spawned
//! tasks; in dry run every effect that would change something is logged
//! and answered here as done, and never reaches [`Rest`](crate::rest::Rest)
//! (which would refuse it anyway). Reading the scene stays real.

use std::collections::VecDeque;

use serde_json::{Value, json};
use switcher_core::{CmdError, Effect, Input, Status, Transition, Verdict};
use tracing::{info, warn};

use super::decisions::{self, Outcome, cmd_error};
use super::{Ctx, Msg, Slot};
use crate::clock::Clock;
use crate::configs::OutageWire;
use crate::obs;
use crate::rest::RestError;
use crate::status::{self, STATUS, STATUS_DRY_RUN, View};

/// Transition ids remembered per user (the engine keeps at most 50 waiting).
const TRANSITIONS_MAX: usize = 64;
/// A read this recent before a set is part of the switch's delay.
const READ_IN_DECISION_MS: u64 = 5_000;

impl Ctx {
    pub(super) fn effect(
        &self,
        user: &str,
        slot: &mut Slot,
        e: Effect,
        queue: &mut VecDeque<Input>,
    ) {
        let now = self.clock.now();
        let dry = self.dry_run;
        match e {
            Effect::PublishStatus(st) => self.publish(user, slot, &st),
            Effect::ReadScene { id } => {
                slot.read_started = Some(now);
                let rest = self.rest.clone();
                let u = user.to_owned();
                self.spawn(user, slot.epoch, async move {
                    vec![Input::SceneRead {
                        id,
                        result: obs::read_scene(&rest, &u).await,
                    }]
                });
            }
            Effect::SetScene { id, scene } => {
                let decision = slot
                    .read_started
                    .filter(|t| now < t + READ_IN_DECISION_MS)
                    .unwrap_or(now);
                slot.pending_set = Some((id, decision, scene.clone()));
                if dry {
                    let from = slot
                        .engine
                        .as_ref()
                        .and_then(|e| e.on_air())
                        .map(|s| s.name.clone());
                    info!(user, from = from.as_deref().unwrap_or("?"), to = %scene.name, "dry run: would switch");
                    slot.virt = Some(scene);
                    queue.push_back(Input::CommandDone { id, result: Ok(()) });
                    return;
                }
                let on_air = slot.engine.as_ref().and_then(|e| e.on_air()).cloned();
                let rest = self.rest.clone();
                let u = user.to_owned();
                self.spawn(user, slot.epoch, async move {
                    obs::set_scene(&rest, &u, id, &scene, on_air.as_ref()).await
                });
            }
            Effect::SetWarning { id, scene, visible } => {
                if dry {
                    info!(user, scene = %scene.name, visible, "dry run: would set the warning source");
                    return queue.push_back(Input::CommandDone { id, result: Ok(()) });
                }
                let Some(source) = slot.cfg.as_ref().and_then(|c| c.warning.clone()) else {
                    return queue.push_back(Input::CommandDone {
                        id,
                        result: Err(CmdError::Missing),
                    });
                };
                let rest = self.rest.clone();
                let u = user.to_owned();
                let budget = self.warning;
                self.spawn(user, slot.epoch, async move {
                    let result =
                        obs::set_warning(&rest, &u, &scene, visible, &source, budget).await;
                    vec![Input::CommandDone { id, result }]
                });
            }
            Effect::StopStream { id } => {
                if dry {
                    info!(user, "dry run: would stop the stream (auto stop)");
                    return queue.push_back(Input::CommandDone { id, result: Ok(()) });
                }
                let rest = self.rest.clone();
                let u = user.to_owned();
                self.spawn(user, slot.epoch, async move {
                    let result = obs::stop_stream(&rest, &u).await;
                    vec![Input::CommandDone { id, result }]
                });
            }
            Effect::ReportTransition { id, transition } => {
                let at = self.clock.to_wall(transition.at_ms);
                slot.last_switch = Some(switch_entry(&transition, at));
                let (uuid, first) = transition_id(slot, id, now);
                if now >= first + self.give_up.as_millis() as u64 {
                    warn!(user, reason = ?transition.reason, "transition given up after 10 minutes of retries");
                    slot.transitions.retain(|t| t.0 != id);
                    return queue.push_back(Input::ReportDone { id, ok: true });
                }
                if dry {
                    info!(user, reason = ?transition.reason, chat = ?transition.chat, "dry run: would report the switch");
                    self.decide(user, slot, Outcome::DryRun, &transition, None, None);
                    return queue.push_back(Input::ReportDone { id, ok: true });
                }
                let body = transition_body(&transition, uuid, at);
                let rest = self.rest.clone();
                let u = user.to_owned();
                self.spawn(user, slot.epoch, async move {
                    let ok = settled(&u, "transition", rest.transition(&u, &body).await);
                    vec![Input::ReportDone { id, ok }]
                });
            }
            Effect::StoreOutage { id, outage } => {
                if dry {
                    return queue.push_back(Input::ReportDone { id, ok: true });
                }
                let outage = outage.map(|o| OutageWire {
                    since: self.clock.signed_to_wall(o.since),
                    camera: o.camera,
                });
                let rest = self.rest.clone();
                let u = user.to_owned();
                self.spawn(user, slot.epoch, async move {
                    let ok = settled(&u, "outage", rest.outage(&u, outage.as_ref()).await);
                    vec![Input::ReportDone { id, ok }]
                });
            }
            Effect::ClearHold { id } => {
                if dry {
                    info!(user, "dry run: would clear the expired hold");
                    return queue.push_back(Input::ReportDone { id, ok: true });
                }
                let rest = self.rest.clone();
                let u = user.to_owned();
                self.spawn(user, slot.epoch, async move {
                    let ok = settled(&u, "hold clear", rest.hold_clear(&u).await);
                    vec![Input::ReportDone { id, ok }]
                });
            }
        }
    }

    /// The answer of a set is in: decision to answer, per switch.
    pub(super) fn measure(&self, user: &str, slot: &mut Slot, id: u64, ok: bool, now: u64) {
        let Some((_, decision, _)) = slot.pending_set.take_if(|p| p.0 == id) else {
            return;
        };
        let delay_ms = now.saturating_sub(decision);
        info!(
            user,
            delay_ms,
            ok,
            dry_run = self.dry_run,
            "scene switch answered"
        );
        if ok {
            self.health.delay(delay_ms);
        }
    }

    /// A decision for the log (rate limited per user, outcome and reason);
    /// `true`: queued. A dry-run service logs only `dry_run`: its skips and
    /// failures are about its own idea of the scene.
    pub(super) fn decide(
        &self,
        user: &str,
        slot: &mut Slot,
        outcome: Outcome,
        t: &Transition,
        why: Option<&str>,
        error: Option<&str>,
    ) -> bool {
        if self.dry_run && outcome != Outcome::DryRun {
            return false;
        }
        if !slot.decided.allow(outcome, t.reason, self.clock.now()) {
            return false;
        }
        let at = self.clock.to_wall(t.at_ms);
        self.decisions
            .post(user, decisions::body(outcome, t, at, why, error))
    }

    /// A scene set answered with an error: a guard refusal (the user was
    /// first) is a skip, anything else a failure.
    pub(super) fn set_failed(&self, user: &str, slot: &mut Slot, t: &Transition, e: CmdError) {
        if e == CmdError::SceneGuard {
            self.decide(user, slot, Outcome::Skipped, t, Some("scene_guard"), None);
        } else {
            self.decide(user, slot, Outcome::Failed, t, None, Some(cmd_error(e)));
        }
    }

    /// Logs a skipped switch once when it starts (or its target or cause
    /// changes), not at every input it lasts. A skip that was not queued
    /// (rate limit, full queue) is tried again at the next input.
    pub(super) fn skips(&self, user: &str, slot: &mut Slot, now: u64) {
        let skip = slot.engine.as_ref().and_then(|e| e.skipped(now));
        let key = skip.as_ref().map(|(t, why)| {
            let to = t.to.as_ref().map(|s| s.uuid.clone()).unwrap_or_default();
            (to, *why)
        });
        if key == slot.skip {
            return;
        }
        let logged = match &skip {
            Some((t, why)) => self.decide(user, slot, Outcome::Skipped, t, Some(why), None),
            None => true,
        };
        if logged {
            slot.skip = key;
        }
    }

    fn spawn(
        &self,
        user: &str,
        epoch: u64,
        work: impl Future<Output = Vec<Input>> + Send + 'static,
    ) {
        let Some(tx) = self.tx.upgrade() else { return };
        let user = user.to_owned();
        tokio::spawn(async move {
            let inputs = work.await;
            let _ = tx
                .send(Msg::Answer {
                    user,
                    epoch,
                    inputs,
                })
                .await;
        });
    }

    fn publish(&self, user: &str, slot: &mut Slot, st: &Status) {
        if slot.cfg.is_none() {
            return;
        }
        slot.offline_since = match st.verdict {
            Some(Verdict::Gone) => slot.offline_since.or(Some(Clock::wall())),
            // Known again when the feed is back: the same outage goes on.
            Some(Verdict::Blind) => slot.offline_since,
            _ => None,
        };
        let view = View {
            hold: slot.cfg.as_ref().and_then(|c| c.hold.as_ref()),
            session_at: st.session.as_ref().map(|x| self.clock.to_wall(x.at_ms)),
            last_switch: slot.last_switch.as_ref(),
            offline_since: slot.offline_since,
            auto_stop_deadline: st.auto_stop_deadline.map(|m| self.clock.to_wall(m)),
        };
        let kind = if self.dry_run { STATUS_DRY_RUN } else { STATUS };
        self.out.put(user, kind, status::payload(st, &view));
    }
}

/// A report is done when rest-api took it, or refused it for good (a 4xx
/// other than 401, 408 and 429: sending it again changes nothing).
fn settled(user: &str, what: &str, r: Result<(), RestError>) -> bool {
    match r {
        Ok(()) => true,
        Err(e) if e.is_final() => {
            warn!(user, what, error = %e, "rest-api refused a report for good; dropped");
            true
        }
        Err(_) => false,
    }
}

/// `s` cut to `max` UTF-16 units (how Zod's `.max()` counts).
pub(super) fn cut(s: &str, max: usize) -> String {
    let mut n = 0;
    s.chars()
        .take_while(|c| {
            n += c.len_utf16();
            n <= max
        })
        .collect()
}

/// The UUID of an engine report id, kept for its retries, and when it was
/// first sent.
fn transition_id(slot: &mut Slot, id: u64, now: u64) -> (uuid::Uuid, u64) {
    if let Some(t) = slot.transitions.iter().find(|t| t.0 == id) {
        return (t.1, t.2);
    }
    if slot.transitions.len() >= TRANSITIONS_MAX {
        slot.transitions.pop_front();
    }
    let t = (id, uuid::Uuid::new_v4(), now);
    slot.transitions.push_back(t);
    (t.1, t.2)
}

pub(super) fn name(s: &switcher_core::SceneRef) -> String {
    if s.name.is_empty() {
        s.uuid.clone()
    } else {
        s.name.clone()
    }
}

pub(super) fn reason(t: &Transition) -> Value {
    serde_json::to_value(t.reason).unwrap_or_default()
}

pub(super) fn detail(t: &Transition) -> String {
    let n = |v: Option<f64>| v.map_or("-".to_owned(), |x| format!("{x:.0}"));
    let d = format!(
        "{}: {} kbps, rtt {} ms, drop {}%",
        reason(t).as_str().unwrap_or_default(),
        n(t.kbps),
        n(t.rtt_ms),
        t.drop_pct.map_or("-".to_owned(), |x| format!("{x:.1}")),
    );
    cut(&d, 500)
}

/// The old status's `last_switch` entry.
fn switch_entry(t: &Transition, at: i64) -> Value {
    json!({
        "at": at,
        "from_scene": t.from.as_ref().map(name),
        "to_scene": t.to.as_ref().map_or("unknown".to_owned(), name),
        "reason": reason(t),
        "detail": detail(t),
        "session_id": t.session_id.as_deref().map(|x| cut(x, 200)),
        "label": t.label.as_deref().map(|x| cut(x, 200)),
    })
}

/// The body of `POST users/:userId/transitions` (rest-api's transitionSchema).
pub fn transition_body(t: &Transition, id: uuid::Uuid, at: i64) -> Value {
    let mut b = switch_entry(t, at.max(1));
    b["transition_id"] = json!(id.hyphenated().to_string());
    b["chat_notice"] = serde_json::to_value(t.chat).unwrap_or_default();
    b["metrics"] = json!({
        "kbps": t.kbps, "rtt_ms": t.rtt_ms, "loss_pct": null, "drop_pct": t.drop_pct, "protocol": null,
    });
    b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_cut_as_zod_counts_them() {
        assert_eq!(cut("abc", 2), "ab");
        assert_eq!(cut(&"é".repeat(300), 200).chars().count(), 200);
        // Outside the BMP a char counts 2.
        assert_eq!(cut(&"😀".repeat(150), 200).chars().count(), 100);
    }

    #[test]
    fn a_final_refusal_settles_a_report() {
        let st = |c| Err(RestError::Status(c, None));
        assert!(settled("u", "t", st(400)));
        assert!(settled("u", "t", st(404)));
        for c in [401, 408, 429, 500, 502] {
            assert!(!settled("u", "t", st(c)), "{c}");
        }
        assert!(!settled("u", "t", Err(RestError::NoAnswer)));
    }
}
