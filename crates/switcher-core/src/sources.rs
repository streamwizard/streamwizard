//! Which camera the switcher watches (§17.3): tracked by stream key, not by
//! session, so a stream back under a new session id is the same stream.
//! The pinned key, else the newest key with a fresh sample. A session that
//! ended or was followed by a newer one is retired: its late samples are
//! ignored.

use std::collections::{BTreeMap, VecDeque};

use crate::health::BLIND_AFTER_MS;
use crate::signals::Sample;

/// Keys kept; the one silent longest goes first. Never by time alone: after a
/// long feed outage the phone is still live under the same session.
const KEYS_MAX: usize = 32;
/// Retired session ids kept.
const RETIRED_MAX: usize = 32;

#[derive(Debug, Clone, Default)]
pub(crate) struct Sources {
    keys: BTreeMap<String, Key>,
    watched: Option<String>,
    retired: VecDeque<String>,
}

#[derive(Debug, Clone)]
struct Key {
    session: String,
    started: u64,
    last: u64,
    ended: bool,
}

/// What a sample is to the watched stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Watch {
    /// Another camera's.
    Other,
    /// The watched camera's.
    Same,
    /// The watched camera changed to this sample's.
    New,
}

impl Sources {
    pub fn sample(&mut self, s: &Sample, now: u64, pin: Option<&str>) -> Watch {
        if self.retired.contains(&s.session_id) {
            return Watch::Other;
        }
        if self.keys.len() == KEYS_MAX && !self.keys.contains_key(s.key()) {
            let oldest = self.keys.iter().min_by_key(|(_, k)| k.last);
            if let Some(id) = oldest.map(|(id, _)| id.clone()) {
                self.keys.remove(&id);
            }
        }
        let key = self.keys.entry(s.key().to_owned()).or_insert_with(|| Key {
            session: s.session_id.clone(),
            started: now,
            last: now,
            ended: false,
        });
        let mut old = None;
        if key.session != s.session_id {
            old = Some(std::mem::replace(&mut key.session, s.session_id.clone()));
            key.started = now;
        }
        key.last = now;
        key.ended = false;
        if let Some(old) = old {
            self.retire(old);
        }

        let pick = self
            .keys
            .iter()
            .filter(|(id, k)| {
                pin.is_none_or(|p| p == id.as_str()) && !k.ended && now < k.last + BLIND_AFTER_MS
            })
            .max_by_key(|(_, k)| k.started)
            .map(|(id, _)| id.as_str());
        if pick != Some(s.key()) {
            return Watch::Other;
        }
        if self.watched.as_deref() == Some(s.key()) {
            Watch::Same
        } else {
            self.watched = Some(s.key().to_owned());
            Watch::New
        }
    }

    /// Retires a session; true when it was the watched camera's current one
    /// and it ended (a `replaced` session's stream goes on under the next).
    pub fn ended(&mut self, session_id: &str, replaced: bool) -> bool {
        self.retire(session_id.to_owned());
        let Some((id, key)) = self.keys.iter_mut().find(|(_, k)| k.session == session_id) else {
            return false;
        };
        if replaced {
            return false;
        }
        key.ended = true;
        self.watched.as_deref() == Some(id.as_str())
    }

    /// `camera` was watched when the last run of the switcher stopped.
    pub fn watch(&mut self, camera: String) {
        self.watched = Some(camera);
    }

    /// The next sample of the chosen camera starts it afresh.
    pub fn unwatch(&mut self) {
        self.watched = None;
    }

    fn retire(&mut self, session: String) {
        if !self.retired.contains(&session) {
            if self.retired.len() == RETIRED_MAX {
                self.retired.pop_front();
            }
            self.retired.push_back(session);
        }
    }

    pub fn watched(&self) -> Option<&str> {
        self.watched.as_deref()
    }

    /// The watched camera's session has not ended.
    pub fn watched_running(&self) -> bool {
        self.watched
            .as_ref()
            .and_then(|w| self.keys.get(w))
            .is_some_and(|k| !k.ended)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(session: &str, key: &str) -> Sample {
        Sample {
            session_id: session.into(),
            stream_key_id: Some(key.into()),
            ..Default::default()
        }
    }

    #[test]
    fn new_session_same_key_is_the_same_stream() {
        let mut src = Sources::default();
        assert_eq!(src.sample(&s("a", "k"), 0, None), Watch::New);
        assert_eq!(src.sample(&s("b", "k"), 1000, None), Watch::Same);
        assert_eq!(
            src.sample(&s("a", "k"), 1500, None),
            Watch::Other,
            "late sample of a replaced session"
        );
        assert!(
            !src.ended("a", false),
            "an old session's end is not the watched one's"
        );
        assert!(!src.ended("b", true), "replaced: the stream goes on");
        assert_eq!(
            src.sample(&s("b", "k"), 2000, None),
            Watch::Other,
            "retired"
        );
        assert_eq!(src.sample(&s("c", "k"), 2500, None), Watch::Same);
        assert!(src.ended("c", false));
    }

    #[test]
    fn keys_stay_bounded_and_the_active_one_is_kept() {
        let mut src = Sources::default();
        for i in 0..100 {
            src.sample(&s("a", "k"), i * 1000, Some("k"));
            src.sample(&s(&format!("s{i}"), &format!("k{i}")), i * 1000, Some("k"));
        }
        assert_eq!(src.keys.len(), KEYS_MAX);
        assert_eq!(src.sample(&s("a", "k"), 100_000, Some("k")), Watch::Same);
    }

    #[test]
    fn newest_fresh_key_wins_unless_pinned() {
        let mut src = Sources::default();
        src.sample(&s("a", "k1"), 0, None);
        assert_eq!(src.sample(&s("b", "k2"), 500, None), Watch::New);
        assert_eq!(src.sample(&s("a", "k1"), 1000, None), Watch::Other);

        let mut pinned = Sources::default();
        pinned.sample(&s("a", "k1"), 0, Some("k1"));
        assert_eq!(pinned.sample(&s("b", "k2"), 500, Some("k1")), Watch::Other);
        assert_eq!(pinned.watched(), Some("k1"));
    }
}
