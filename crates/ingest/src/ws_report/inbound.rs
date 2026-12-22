//! Messages from ws-server on the node's socket (SWIRL-426): `pong`, and
//! `{"kind":"reset_latency","session_id":"<ingest_sessions id>"}`, routed
//! to that phone session's loop through [`Routes`]. Anything else, and a
//! reset for a session that is not here (or no longer runs), is dropped.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use tokio::sync::mpsc;
use tracing::debug;

use crate::server::lock;

/// A command for a phone session's loop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LiveCommand {
    /// Back to the start latency budget (auto-grow, §4.5).
    ResetLatency,
}

/// The node's phone sessions by their `ingest_sessions` id. Cheap to share.
#[derive(Debug, Clone, Default)]
pub(crate) struct Routes(Arc<Mutex<HashMap<String, mpsc::Sender<LiveCommand>>>>);

impl Routes {
    /// Routes commands for `session_id` to `tx` until the guard drops.
    pub(crate) fn register(&self, session_id: String, tx: mpsc::Sender<LiveCommand>) -> Route {
        lock(&self.0).insert(session_id.clone(), tx);
        Route {
            routes: self.clone(),
            session_id,
        }
    }

    /// Hands `cmd` to the session's loop. Never blocks: a full or closed
    /// channel, or an unknown id, drops it.
    pub(crate) fn send(&self, session_id: &str, cmd: LiveCommand) {
        let sent = lock(&self.0)
            .get(session_id)
            .map(|tx| tx.try_send(cmd).is_ok());
        if sent != Some(true) {
            debug!(ingest_session = %session_id, ?cmd, known = sent.is_some(), "ws-server command dropped");
        }
    }

    #[cfg(test)]
    pub(crate) fn is_empty(&self) -> bool {
        lock(&self.0).is_empty()
    }
}

/// A session's entry in [`Routes`]; removed on drop.
#[derive(Debug)]
pub(crate) struct Route {
    routes: Routes,
    session_id: String,
}

impl Drop for Route {
    fn drop(&mut self) {
        lock(&self.routes.0).remove(&self.session_id);
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Inbound {
    Pong,
    ResetLatency { session_id: String },
}

/// Handles one text frame; `true` for a pong.
pub(crate) fn on_text(routes: &Routes, text: &str) -> bool {
    match serde_json::from_str(text) {
        Ok(Inbound::Pong) => true,
        Ok(Inbound::ResetLatency { session_id }) => {
            routes.send(&session_id, LiveCommand::ResetLatency);
            false
        }
        Err(_) => false,
    }
}
