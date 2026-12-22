//! The decision log (§17.12): switches that failed, were skipped, or only
//! ran in dry run go to rest-api's `POST users/:userId/decisions`, best
//! effort. One worker task sends them in order. The queue is bounded and
//! a full one drops (the runner never waits), nothing is retried, and a
//! user posts at most one per outcome and reason per 10 s. Confirmed
//! switches are not posted here: rest-api logs them from `/transitions`.
//! Nothing secret is in a body: scene names, the switch reason, the
//! session id, the stream's numbers and our own error words.

use serde_json::{Value, json};
use switcher_core::{CmdError, Reason, Transition};
use tokio::sync::mpsc;
use tracing::debug;

use super::effects::{cut, detail, name, reason};
use crate::rest::Rest;

/// Decisions waiting for the worker, over all users.
pub(super) const QUEUE: usize = 64;
/// One per user, outcome and reason this often at most.
const MIN_GAP_MS: u64 = 10_000;
/// rest-api's bound on every string of the body.
const MAX_STR: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Outcome {
    /// OBS refused the switch or gave no answer.
    Failed,
    /// Health asked for a switch the engine did not make.
    Skipped,
    /// The switch the engine made, in dry run (OBS was not touched).
    DryRun,
}

impl Outcome {
    fn as_str(self) -> &'static str {
        match self {
            Self::Failed => "failed",
            Self::Skipped => "skipped",
            Self::DryRun => "dry_run",
        }
    }
}

/// The sending side of the worker; the worker ends when it is dropped.
#[derive(Debug)]
pub(super) struct Decisions {
    tx: mpsc::Sender<(String, Value)>,
}

impl Decisions {
    /// Starts the worker (needs a Tokio runtime).
    pub(super) fn start(rest: Rest, queue: usize) -> Self {
        let (tx, mut rx) = mpsc::channel::<(String, Value)>(queue);
        tokio::spawn(async move {
            while let Some((user, body)) = rx.recv().await {
                if let Err(e) = rest.decision(&user, &body).await {
                    debug!(user, error = %e, "decision not logged");
                }
            }
        });
        Self { tx }
    }

    /// Queues one; `false`: dropped (queue full, or the worker is gone).
    pub(super) fn post(&self, user: &str, body: Value) -> bool {
        let sent = self.tx.try_send((user.to_owned(), body)).is_ok();
        if !sent {
            debug!(user, "decision log queue full; dropped");
        }
        sent
    }
}

/// One user's rate limit: when each (outcome, reason) was last posted.
/// At most 3 × 5 entries.
#[derive(Debug, Default)]
pub(super) struct Limit(Vec<(Outcome, Reason, u64)>);

impl Limit {
    pub(super) fn allow(&mut self, outcome: Outcome, reason: Reason, now: u64) -> bool {
        match self.0.iter_mut().find(|e| e.0 == outcome && e.1 == reason) {
            Some(e) if now < e.2 + MIN_GAP_MS => false,
            Some(e) => {
                e.2 = now;
                true
            }
            None => {
                self.0.push((outcome, reason, now));
                true
            }
        }
    }
}

/// Our word for a failed command (never the node's raw answer).
pub(super) fn cmd_error(e: CmdError) -> &'static str {
    match e {
        CmdError::ObsNotRunning => "obs_not_running",
        CmdError::Unreachable => "unreachable",
        CmdError::Missing => "scene_missing",
        CmdError::NotStreaming => "not_streaming",
        CmdError::Unknown => "no_answer",
        CmdError::SceneGuard => "scene_guard",
    }
}

/// The body of `POST users/:userId/decisions`. `why`: what kept a skipped
/// switch from being made, first in `detail`.
pub(super) fn body(
    outcome: Outcome,
    t: &Transition,
    at: i64,
    why: Option<&str>,
    error: Option<&str>,
) -> Value {
    let d = detail(t);
    let detail = why.map_or(d.clone(), |w| format!("{w}; {d}"));
    let c = |s: &str| cut(s, MAX_STR);
    let mut b = json!({
        "at": at.max(1),
        "outcome": outcome.as_str(),
        "from_scene": t.from.as_ref().map(|s| c(&name(s))),
        "to_scene": t.to.as_ref().map(|s| c(&name(s))),
        "reason": reason(t),
        "detail": c(&detail),
        "session_id": t.session_id.as_deref().map(c),
        "error": error,
    });
    // rest-api's schema is strict: an absent field is left out, never null
    // or empty (strings are 1 to 200 characters).
    if let Value::Object(m) = &mut b {
        m.retain(|_, v| !v.is_null() && v.as_str() != Some(""));
    }
    b
}

#[cfg(test)]
mod tests;
