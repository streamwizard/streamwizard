//! Feed recording for `switcher-replay` (SWIRL-484): with
//! `SWITCHER_FEED_LOG` set to a file path, every stats and session-end frame
//! is appended as one JSON line in the replay's input format (header of
//! `switcher-core/examples/switcher-replay.rs`), `t_ms` = wall clock at
//! receipt. Unset or empty: off. Lines carry the session and stream key ids
//! but never the user id.
//!
//! shortcut: one file for every user on the socket; fine for a walk with one
//! test account, split per user if a shared stack records.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::sync::{Mutex, OnceLock};

use serde_json::{Value, json};

static LOG: OnceLock<Option<Mutex<File>>> = OnceLock::new();

/// Appends `raw` when recording is on and it is a frame the replay reads.
pub fn record(raw: &str) {
    let Some(file) = LOG.get_or_init(open) else {
        return;
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let Some(line) = line(raw, now) else {
        return;
    };
    if let Ok(mut f) = file.lock()
        && let Err(e) = writeln!(f, "{line}")
    {
        tracing::warn!(error = %e, "feed recording write failed");
    }
}

fn open() -> Option<Mutex<File>> {
    let path = std::env::var_os("SWITCHER_FEED_LOG").filter(|p| !p.is_empty())?;
    match OpenOptions::new().create(true).append(true).open(&path) {
        Ok(f) => {
            tracing::info!(path = ?path, "recording the feed for switcher-replay");
            Some(Mutex::new(f))
        }
        Err(e) => {
            tracing::warn!(path = ?path, error = %e, "SWITCHER_FEED_LOG cannot be opened; not recording");
            None
        }
    }
}

/// The replay line for one consumer frame, or `None` for other frames.
fn line(raw: &str, t_ms: u64) -> Option<String> {
    let v: Value = serde_json::from_str(raw).ok()?;
    let mut p = v.get("payload")?.as_object()?.clone();
    match v.get("type")?.as_str()? {
        "streamwizard.ingest_stats" => {}
        "streamwizard.ingest_stats_now" => {
            p.insert("now".into(), true.into());
        }
        "streamwizard.ingest_session_ended" => {
            let reason = p.get("reason").cloned().unwrap_or(Value::Null);
            return Some(
                json!({"t_ms": t_ms, "end": reason, "session_id": p.get("session_id")?})
                    .to_string(),
            );
        }
        _ => return None,
    }
    p.insert("t_ms".into(), t_ms.into());
    Some(Value::Object(p).to_string())
}

#[cfg(test)]
mod tests;
