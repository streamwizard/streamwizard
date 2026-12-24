//! Around the switch: warning source, auto stop, the chat "all clear owed"
//! rule, and the reports to rest-api with their retries.

use std::collections::VecDeque;

use super::{ChatNotice, Cmd, Effect, Engine, Mode, Reason, Transition};
use crate::health::Verdict;
use crate::settings::{Kind, SceneRef};

/// Chat is owed "back live" only while the outage is recent enough to
/// still be the same broadcast (as in the old switcher).
const ALL_CLEAR_TTL_MS: u64 = 10 * 60_000;
/// Retry after 1, 2, 4, 8, then every 10 s (§17.7).
const RETRY_MS: [u64; 4] = [1_000, 2_000, 4_000, 8_000];
const RETRY_LAST_MS: u64 = 10_000;
/// Reports kept while rest-api is down; the oldest waiting one goes first.
const OUTBOX_MAX: usize = 50;
/// A command or report without an answer this long failed (rest-api's
/// own bound is about 8 s, the service's client timeout 10 s).
pub(crate) const ANSWER_TIMEOUT_MS: u64 = 15_000;
/// Warning source: shown after this much bad time ...
const WARNING_SHOW_MS: u64 = 2_000;
/// ... hidden after this long without any (as in the old switcher).
pub(crate) const WARNING_HIDE_MS: u64 = 5_000;

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Backoff {
    fails: usize,
    pub next_at: u64,
}

impl Backoff {
    pub fn failing(&self) -> bool {
        self.fails > 0
    }

    pub fn fail(&mut self, now: u64) {
        self.next_at = now + RETRY_MS.get(self.fails).copied().unwrap_or(RETRY_LAST_MS);
        self.fails = self.fails.saturating_add(1);
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Report {
    Transition(Box<Transition>),
    ClearHold,
}

/// Reports to rest-api, in order, one at a time.
#[derive(Debug, Clone, Default)]
pub(crate) struct Outbox {
    queue: VecDeque<(u64, Report)>,
    /// (id, sent at) of the front report.
    inflight: Option<(u64, u64)>,
    retry: Backoff,
}

impl Outbox {
    pub fn push(&mut self, id: u64, r: Report) {
        if self.queue.len() >= OUTBOX_MAX {
            // Never the one in flight: its answer must still find it.
            self.queue.remove(usize::from(self.inflight.is_some()));
        }
        self.queue.push_back((id, r));
    }

    pub fn flush(&mut self, now: u64, out: &mut Vec<Effect>) {
        if let Some((id, sent)) = self.inflight
            && now >= sent + ANSWER_TIMEOUT_MS
        {
            self.done(id, false, now);
        }
        if self.inflight.is_some() || now < self.retry.next_at {
            return;
        }
        let Some((id, r)) = self.queue.front() else {
            return;
        };
        self.inflight = Some((*id, now));
        out.push(match r {
            Report::Transition(t) => Effect::ReportTransition {
                id: *id,
                transition: (**t).clone(),
            },
            Report::ClearHold => Effect::ClearHold { id: *id },
        });
    }

    pub fn done(&mut self, id: u64, ok: bool, now: u64) {
        if self.inflight.is_none_or(|f| f.0 != id) {
            return;
        }
        self.inflight = None;
        if ok {
            self.queue.pop_front();
            self.retry = Backoff::default();
        } else {
            self.retry.fail(now);
        }
    }

    /// The last report failed and waits for a retry.
    pub fn failing(&self) -> bool {
        self.retry.failing()
    }

    pub fn next_at(&self) -> Option<u64> {
        match self.inflight {
            Some((_, sent)) => Some(sent + ANSWER_TIMEOUT_MS),
            None => (!self.queue.is_empty()).then_some(self.retry.next_at),
        }
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.queue.len()
    }
}

impl Engine {
    /// Warning source and auto stop; called with no OBS command in flight
    /// and no scene switch due.
    pub(super) fn extras(&mut self, now: u64, mode: Mode, out: &mut Vec<Effect>) {
        let Some(cfg) = &self.cfg else { return };
        let verdict = self.health.verdict(now);
        // On the live scene in auto: shown after 2 s of bad time, hidden
        // after 5 s without any, or at once when that no longer holds. Also
        // hidden there when it is not known to be.
        let on_live = self.obs.actual.clone().filter(|a| {
            cfg.warning_source
                && !self.warning_broken
                && mode == Mode::Auto
                && cfg.kind(&a.uuid) == Kind::Live
        });
        let unsure = on_live
            .clone()
            .filter(|a| !self.warning_hidden.contains(&a.uuid));
        let live = on_live.filter(|_| verdict == Some(Verdict::Good));
        let calm = self.calm_since.is_some_and(|t| now >= t + WARNING_HIDE_MS);
        let want = match &self.warning_on {
            None => live.filter(|_| self.health.bad_ms >= WARNING_SHOW_MS),
            Some(on) => live.filter(|a| a == on && !calm),
        };
        let cmd = match (&self.warning_on, want) {
            (Some(on), want) => {
                (want.as_ref() != Some(on)).then(|| Cmd::Warning(on.clone(), false))
            }
            (None, Some(scene)) => Some(Cmd::Warning(scene, true)),
            (None, None) => unsure.map(|scene| Cmd::Warning(scene, false)),
        };
        if let Some(cmd) = cmd.filter(|_| self.obs.parked.is_none()) {
            if let Cmd::Warning(scene, true) = &cmd {
                self.warning_hidden.remove(&scene.uuid);
            }
            return self.issue(cmd, out);
        }
        // Ends a broadcast: only on evidence of no video, never while blind
        // or while the ingest may still have to say that the video is back.
        let evidence =
            verdict == Some(Verdict::Gone) && self.health.proof && self.health.up_to_date(now);
        let stop_mode = matches!(mode, Mode::Auto | Mode::Paused);
        if evidence && stop_mode && self.auto_stop_at().is_some_and(|at| now >= at) {
            self.issue(Cmd::Stop, out);
        }
    }

    pub(super) fn auto_stop_at(&self) -> Option<u64> {
        let minutes = self.cfg.as_ref()?.auto_stop_minutes.filter(|m| *m > 0)?;
        let at = self.gone_since? + i64::from(minutes) * 60_000;
        (!self.stop_done).then_some(at.max(0) as u64)
    }

    pub(super) fn stream_stopped(&mut self, now: u64) {
        self.stop_done = true;
        self.owed_at = None;
        let scene = self.obs.actual.clone();
        self.report(scene.clone(), scene, Reason::AutoStop, None, now);
    }

    /// The chat notice for a switch, and the all-clear debt.
    pub(super) fn chat_for(&mut self, reason: Reason, from: Kind, now: u64) -> Option<ChatNotice> {
        let notice = match reason {
            Reason::AutoFallback if from == Kind::Live => {
                self.owed_at = Some(now);
                Some(ChatNotice::Degraded)
            }
            // The streamer pressed stop: no "signal lost", nothing owed.
            Reason::AutoOffline if self.health.stopped => {
                self.owed_at = None;
                None
            }
            Reason::AutoOffline => {
                self.owed_at = Some(now);
                Some(ChatNotice::Offline)
            }
            Reason::AutoRecover => {
                let owed = self
                    .owed_at
                    .take()
                    .is_some_and(|t| now <= t + ALL_CLEAR_TTL_MS);
                owed.then_some(ChatNotice::Recovered)
            }
            _ => None,
        };
        notice.filter(|_| self.cfg.as_ref().is_some_and(|c| c.chat_notices))
    }

    /// A switch at `now`, with the watched session and its numbers as the
    /// last sample named them.
    pub(super) fn transition(
        &self,
        from: Option<SceneRef>,
        to: Option<SceneRef>,
        reason: Reason,
        chat: Option<ChatNotice>,
        now: u64,
    ) -> Transition {
        let s = self.last_sample.as_ref();
        Transition {
            at_ms: now,
            from,
            to,
            reason,
            chat,
            stream_key_id: s.and_then(|s| s.stream_key_id.clone()),
            session_id: s.map(|s| s.session_id.clone()),
            label: s.and_then(|s| s.label.clone()),
            kbps: s.and_then(|s| s.kbps),
            rtt_ms: s.and_then(|s| s.rtt_ms),
            drop_pct: s.and_then(|s| s.drop_pct),
        }
    }

    pub(super) fn report(
        &mut self,
        from: Option<SceneRef>,
        to: Option<SceneRef>,
        reason: Reason,
        chat: Option<ChatNotice>,
        now: u64,
    ) {
        let transition = self.transition(from, to, reason, chat, now);
        let id = self.alloc_id();
        self.reports
            .push(id, Report::Transition(Box::new(transition)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outbox_stays_bounded_and_keeps_the_report_in_flight() {
        let mut ob = Outbox::default();
        ob.push(1, Report::ClearHold);
        let mut out = Vec::new();
        ob.flush(0, &mut out);
        assert_eq!(out, vec![Effect::ClearHold { id: 1 }]);
        for id in 2..200 {
            ob.push(id, Report::ClearHold);
        }
        assert_eq!(ob.len(), OUTBOX_MAX);
        ob.done(1, true, 0); // the answer of the one in flight still lands
        assert_eq!(ob.len(), OUTBOX_MAX - 1);
    }

    #[test]
    fn a_lost_answer_times_out_and_is_retried() {
        let mut ob = Outbox::default();
        ob.push(7, Report::ClearHold);
        let mut out = Vec::new();
        ob.flush(0, &mut out);
        assert_eq!(ob.next_at(), Some(ANSWER_TIMEOUT_MS));
        ob.flush(ANSWER_TIMEOUT_MS, &mut out);
        assert_eq!(ob.next_at(), Some(ANSWER_TIMEOUT_MS + 1_000));
        ob.flush(ANSWER_TIMEOUT_MS + 1_000, &mut out);
        assert_eq!(out.len(), 2, "sent again, same id");
        ob.done(7, true, 0);
        assert_eq!(ob.len(), 0);
    }
}
