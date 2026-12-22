//! Dev credentials for plugin connections (`SWL_PLUGIN_DEV_SESSIONS`,
//! architecture §11.2). Local only, until the real exchange through
//! rest-api.
//!
//! The variable names a JSON file the test harness writes, with a fresh
//! random session per plugin run (one-shot, §4.3):
//!
//! ```json
//! [{"session_id": "<16 lowercase hex>",
//!   "secret": "<32 bytes, base64url without padding>",
//!   "output_keys": ["<key>", ...],
//!   "latency_ms": 300,
//!   "created_at": "2026-11-23T21:04:05.123Z"}]
//! ```
//!
//! `output_keys` are the keys this plugin may subscribe to (its account's
//! keys, as the real exchange will scope them): any other key is reported
//! as unknown. `latency_ms` (optional, 100..=2000, SWIRL-133) is the
//! connection's latency budget; the harness writes the same value into the
//! plugin's `dev-connection.json`, so both ends use one budget. Without it
//! the connection uses `SWL_PLUGIN_LATENCY_MS`. The real plugin credential
//! exchange (SWIRL-146) will carry the field the same way. Up to
//! [`MAX_DEV_SESSIONS`] entries, ids unique.
//!
//! **Restarts** (SWIRL-172, the SWIRL-132 rule of §4.3). The keys of a
//! plugin session hold the server → plugin transmit counter. A restarted
//! ingest that derived them again from the same file would start that
//! counter at 0 again: AEAD nonce reuse (and the plugin's replay window
//! drops every packet). So `created_at` (RFC 3339, UTC, ms, parsed like a
//! phone session's) is when the harness wrote the entry, and only entries
//! created **at or after** this process started (the key ring's recorded
//! start, `process_start`) get keys. An entry without `created_at`, or an
//! older one, is refused like a spent id: logged once (id and times, never
//! a secret), counted (`plugin_sessions_before_start`), never derived in
//! this process, and its datagrams get no answer. An id that got keys
//! keeps them for the process and is never derived again either.
//!
//! **Reading** ([`DevSessionSource`]): once when the plugin socket binds
//! (entries already eligible get their connection then), and again when a
//! datagram arrives for a plugin session id that has no connection, at
//! most once per [`REREAD_INTERVAL`] (never per datagram; a refused or used
//! id causes no read). A new eligible entry with that id gets its keys and
//! its connection at once; so `plugin-test-stack.sh session` needs no
//! ingest restart. The other eligible entries of the last read stay in
//! memory (secrets in their zeroizing boxes) until their id comes, is
//! refused, or the next read replaces them, so an id that was in the file
//! at the last read is served even when unknown ids took the re-read
//! (SWIRL-503). The read is synchronous on the dispatcher: at most once a
//! second, of a small local file (at most 1 MiB). The file is read into a
//! zeroizing buffer; the secret is decoded straight into its zeroizing box
//! and only an eligible entry's keys are derived, then the secret is
//! dropped. On unix a file that group
//! or others can read or write is refused (`chmod 600`). Errors name the
//! file and the entry, never a secret or a key (JSON errors carry only line
//! and column).

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use protocol::reliability::{PLUGIN_MAX_LATENCY_US, PLUGIN_MIN_LATENCY_US};
use protocol::{OutputKey, Role, SESSION_SECRET_LEN, SessionKeys};
use secrecy::{ExposeSecret, SecretBox};
use serde::Deserialize;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tracing::{debug, info, warn};
use zeroize::Zeroizing;

use crate::server::{ServerStats, inc};
use crate::session::{SecretField, SessionId};

/// Entries per file at most.
pub const MAX_DEV_SESSIONS: usize = 256;
/// File size limit.
const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// The file is read again at most this often (for an unknown id).
pub const REREAD_INTERVAL: Duration = Duration::from_secs(1);

/// One plugin session: its keys (`Role::PluginServer`) and account keys.
pub struct DevSession {
    pub id: SessionId,
    pub keys: SessionKeys,
    pub output_keys: Vec<OutputKey>,
    /// The connection's latency budget (100..=2000 ms), or `None` for
    /// `SWL_PLUGIN_LATENCY_MS`.
    pub latency_ms: Option<u32>,
    /// The plugin's build: what `FEED_STATE` may carry (SWIRL-327).
    pub client_build: protocol::ClientVersion,
}

impl fmt::Debug for DevSession {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DevSession")
            .field("id", &self.id)
            .field("output_keys", &self.output_keys.len())
            .field("latency_ms", &self.latency_ms)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, thiserror::Error)]
pub enum DevSessionsError {
    #[error("cannot read plugin dev sessions file {path}")]
    Read {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error(
        "plugin dev sessions file {path} is accessible by group or others (mode {mode:o}); chmod 600 it"
    )]
    Permissions { path: PathBuf, mode: u32 },
    #[error("plugin dev sessions file {path} is larger than 1 MiB")]
    TooLarge { path: PathBuf },
    #[error(
        "plugin dev sessions file {path} is not valid JSON for the format (line {line}, column {column})"
    )]
    Json {
        path: PathBuf,
        line: usize,
        column: usize,
    },
    #[error("plugin dev sessions file {path} has more than {MAX_DEV_SESSIONS} entries")]
    TooMany { path: PathBuf },
    #[error("plugin dev sessions file {path}, entry {index}: {reason}")]
    Entry {
        path: PathBuf,
        index: usize,
        reason: &'static str,
    },
}

/// A checked entry of the file, keys not derived yet.
pub struct DevEntry {
    pub id: SessionId,
    secret: SecretBox<[u8; SESSION_SECRET_LEN]>,
    pub output_keys: Vec<OutputKey>,
    pub latency_ms: Option<u32>,
    /// When the harness wrote it; `None` when the field is missing.
    pub created_at: Option<OffsetDateTime>,
}

impl fmt::Debug for DevEntry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DevEntry")
            .field("id", &self.id)
            .field("output_keys", &self.output_keys.len())
            .field("latency_ms", &self.latency_ms)
            .field("created_at", &self.created_at)
            .finish_non_exhaustive()
    }
}

impl DevEntry {
    /// Derives the keys (`Role::PluginServer`) and drops the secret. At
    /// most once per id per process ([`DevSessionSource`]).
    fn derive(self) -> DevSession {
        let keys = SessionKeys::derive(
            self.secret.expose_secret(),
            self.id.get(),
            Role::PluginServer,
        );
        DevSession {
            id: self.id,
            keys,
            output_keys: self.output_keys,
            latency_ms: self.latency_ms,
            // Made by this ingest for its own dev plugin: same build.
            client_build: crate::features::own_build(),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Wire {
    session_id: String,
    secret: SecretField,
    output_keys: Vec<String>,
    #[serde(default)]
    latency_ms: Option<u32>,
    #[serde(default)]
    created_at: Option<String>,
}

/// Reads and checks the file. See the module docs.
pub fn load(path: &Path) -> Result<Vec<DevEntry>, DevSessionsError> {
    let read_err = |source| DevSessionsError::Read {
        path: path.to_owned(),
        source,
    };
    let meta = std::fs::metadata(path).map_err(read_err)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = meta.permissions().mode() & 0o777;
        if mode & 0o077 != 0 {
            return Err(DevSessionsError::Permissions {
                path: path.to_owned(),
                mode,
            });
        }
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err(DevSessionsError::TooLarge {
            path: path.to_owned(),
        });
    }
    let bytes = Zeroizing::new(std::fs::read(path).map_err(read_err)?);
    parse(path, &bytes)
}

fn parse(path: &Path, bytes: &[u8]) -> Result<Vec<DevEntry>, DevSessionsError> {
    let wire: Vec<Wire> = serde_json::from_slice(bytes).map_err(|e| DevSessionsError::Json {
        path: path.to_owned(),
        line: e.line(),
        column: e.column(),
    })?;
    if wire.len() > MAX_DEV_SESSIONS {
        return Err(DevSessionsError::TooMany {
            path: path.to_owned(),
        });
    }
    let mut out: Vec<DevEntry> = Vec::with_capacity(wire.len());
    for (index, w) in wire.into_iter().enumerate() {
        let entry = |reason| DevSessionsError::Entry {
            path: path.to_owned(),
            index,
            reason,
        };
        let id: SessionId = w
            .session_id
            .parse()
            .map_err(|_| entry("session_id must be 16 lowercase hex characters, not all zero"))?;
        if out.iter().any(|s| s.id == id) {
            return Err(entry("duplicate session_id"));
        }
        let secret = w
            .secret
            .0
            .map_err(|_| entry("secret must be 32 bytes as base64url without padding"))?;
        let output_keys = w
            .output_keys
            .into_iter()
            .map(OutputKey::new)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| entry("output keys must be 1..=128 printable ASCII characters"))?;
        if let Some(ms) = w.latency_ms
            && !(PLUGIN_MIN_LATENCY_US..=PLUGIN_MAX_LATENCY_US).contains(&(u64::from(ms) * 1000))
        {
            return Err(entry("latency_ms must be 100..=2000"));
        }
        // The same parsing as a phone session's created_at (session.rs).
        let created_at = w
            .created_at
            .map(|c| OffsetDateTime::parse(&c, &Rfc3339))
            .transpose()
            .map_err(|_| entry("created_at must be an RFC 3339 time"))?;
        out.push(DevEntry {
            id,
            secret,
            output_keys,
            latency_ms: w.latency_ms,
            created_at,
        });
    }
    Ok(out)
}

/// What [`DevSessionSource::lookup`] found for an id without a connection.
#[derive(Debug)]
pub enum Lookup {
    /// A new eligible entry: its keys, derived now. Give it a connection.
    Found(Box<DevSession>),
    /// Refused (created before this process, no `created_at`) or already
    /// used in this process. No read.
    Spent,
    /// Not read: the last read was less than [`REREAD_INTERVAL`] ago.
    RateLimited,
    /// Read, and the file has no eligible entry with this id (or the file
    /// could not be read; logged).
    NotFound,
}

/// The dev sessions file with what this process did with its ids. See the
/// module docs.
pub struct DevSessionSource {
    path: PathBuf,
    /// This process's start (the key ring's `not_before`).
    not_before: OffsetDateTime,
    stats: Arc<ServerStats>,
    /// Ids that got keys in this process.
    used: HashSet<SessionId>,
    /// Ids refused: created before `not_before`, or without `created_at`.
    refused: HashSet<SessionId>,
    /// Eligible entries of the last read not used yet (module docs).
    pending: HashMap<SessionId, DevEntry>,
    last_read: Option<Instant>,
    /// The last read failed (logged once until a read works again).
    failing: bool,
}

impl fmt::Debug for DevSessionSource {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DevSessionSource")
            .field("path", &self.path)
            .field("not_before", &self.not_before)
            .field("used", &self.used.len())
            .field("refused", &self.refused.len())
            .finish_non_exhaustive()
    }
}

impl DevSessionSource {
    pub fn new(path: PathBuf, not_before: OffsetDateTime, stats: Arc<ServerStats>) -> Self {
        Self {
            path,
            not_before,
            stats,
            used: HashSet::new(),
            refused: HashSet::new(),
            pending: HashMap::new(),
            last_read: None,
            failing: false,
        }
    }

    /// At startup: reads the file (errors are fatal, as before SWIRL-172)
    /// and derives every eligible entry. Not counted for the re-read limit:
    /// the first unknown id reads at once.
    pub fn load_all(&mut self) -> Result<Vec<DevSession>, DevSessionsError> {
        let entries = load(&self.path)?;
        Ok(self
            .eligible(entries)
            .into_iter()
            .map(|e| self.take(e))
            .collect())
    }

    /// Whether `id` got keys in this process or was refused (no read): it
    /// is never derived again, and needs no rest-api lookup (SWIRL-222).
    pub fn is_spent(&self, id: SessionId) -> bool {
        self.used.contains(&id) || self.refused.contains(&id)
    }

    /// A datagram for `id`, which has no connection: re-reads the file (at
    /// most once per [`REREAD_INTERVAL`]) and derives the entry for `id` if
    /// it is new and eligible. Blocking file I/O (a small local file).
    pub fn lookup(&mut self, id: SessionId, now: Instant) -> Lookup {
        if self.used.contains(&id) || self.refused.contains(&id) {
            return Lookup::Spent;
        }
        if let Some(e) = self.pending.remove(&id) {
            return self.found(e);
        }
        if self
            .last_read
            .is_some_and(|t| now.saturating_duration_since(t) < REREAD_INTERVAL)
        {
            return Lookup::RateLimited;
        }
        self.last_read = Some(now);
        inc(&self.stats.plugin_dev_rereads);
        let entries = match load(&self.path) {
            Ok(e) => {
                self.failing = false;
                e
            }
            Err(e) => {
                if !std::mem::replace(&mut self.failing, true) {
                    warn!(error = %crate::error_chain(&e), "plugin dev sessions file not read again");
                }
                return Lookup::NotFound;
            }
        };
        // The other new entries wait in memory for their own datagrams.
        self.pending = self
            .eligible(entries)
            .into_iter()
            .map(|e| (e.id, e))
            .collect();
        match self.pending.remove(&id) {
            Some(e) => self.found(e),
            None => {
                if self.refused.contains(&id) {
                    Lookup::Spent
                } else {
                    debug!(plugin = %id, "no such plugin dev session");
                    Lookup::NotFound
                }
            }
        }
    }

    /// The new entries created at or after the process start; refuses
    /// (once, logged and counted) the others.
    fn eligible(&mut self, entries: Vec<DevEntry>) -> Vec<DevEntry> {
        let mut out = Vec::new();
        for e in entries {
            if self.used.contains(&e.id) || self.refused.contains(&e.id) {
                continue;
            }
            let fmt = |t: OffsetDateTime| t.format(&Rfc3339).unwrap_or_default();
            match e.created_at {
                Some(c) if c >= self.not_before => out.push(e),
                created_at => {
                    self.refused.insert(e.id);
                    inc(&self.stats.plugin_sessions_before_start);
                    warn!(
                        plugin = %e.id,
                        created_at = %created_at.map_or_else(|| "missing".to_owned(), fmt),
                        process_start = %fmt(self.not_before),
                        "plugin dev session refused: not created after this ingest process \
                         started (an earlier process may have used its keys); write a new one \
                         (plugin-test-stack.sh session)"
                    );
                }
            }
        }
        out
    }

    fn found(&mut self, e: DevEntry) -> Lookup {
        let session = self.take(e);
        info!(
            plugin = %session.id,
            latency_ms = ?session.latency_ms,
            "plugin dev session picked up (local development only)"
        );
        Lookup::Found(Box::new(session))
    }

    fn take(&mut self, e: DevEntry) -> DevSession {
        self.used.insert(e.id);
        e.derive()
    }
}

#[cfg(test)]
mod tests;
