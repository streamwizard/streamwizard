//! The outage that is going on, kept outside the switcher (SW-830), so the
//! next run goes on with it: auto stop counts from when the stream was
//! gone, not from the restart.

use super::extras::{ANSWER_TIMEOUT_MS, Backoff};
use super::{Effect, Engine, State};

/// A stored outage older than this is not taken over: by then it is another
/// broadcast, whatever kept the switcher from clearing it.
const MAX_AGE_MS: i64 = 12 * 60 * 60_000;

/// A stream that is gone, on proof.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outage {
    /// Since when, on the engine's clock. Negative: before the clock began.
    pub since: i64,
    /// Its camera: the stream key, else the session.
    pub camera: String,
}

/// Keeps what is stored equal to what the engine knows. Only the newest
/// value matters, so nothing queues up while the store does not answer.
#[derive(Debug, Clone, Default)]
pub(crate) struct Stored {
    /// `None`: not known (a write got no good answer).
    value: Option<Option<Outage>>,
    /// (id, value, sent at)
    inflight: Option<(u64, Option<Outage>, u64)>,
    retry: Backoff,
}

impl Stored {
    pub fn none() -> Self {
        Self {
            value: Some(None),
            ..Self::default()
        }
    }

    pub fn done(&mut self, id: u64, ok: bool, now: u64) {
        let Some((_, value, _)) = self.inflight.take_if(|f| f.0 == id) else {
            return;
        };
        if ok {
            self.value = Some(value);
            self.retry = Backoff::default();
        } else {
            self.value = None;
            self.retry.fail(now);
        }
    }
}

impl Engine {
    /// An outage the last run of the switcher stored. Only for an engine
    /// that was just made and has its config; the store is brought up to
    /// date when it is not taken over.
    pub(super) fn resume(&mut self, o: Outage, now: u64) {
        self.stored.value = Some(Some(o.clone()));
        let Some(cfg) = &self.cfg else { return };
        let other_camera = cfg
            .pinned_stream_key_id
            .as_ref()
            .is_some_and(|p| *p != o.camera);
        if self.health.state != State::NoStream || other_camera || now as i64 - o.since > MAX_AGE_MS
        {
            return;
        }
        self.sources.watch(o.camera);
        self.health.resume_gone();
        self.screen_before = State::Gone;
        self.gone_since = Some(o.since);
        self.resumed = true;
        if let Some(kind) = self.kind_on_air() {
            self.judge_resumed(kind);
        }
    }

    /// The outage as it should be stored: nothing once the stream is back,
    /// auto stop is done, or the switcher is off for the user.
    fn outage(&self) -> Option<Outage> {
        if self.stop_done || !self.health.proof {
            return None;
        }
        Some(Outage {
            since: self.gone_since?,
            camera: self.sources.watched()?.to_owned(),
        })
    }

    pub(super) fn store_outage(&mut self, now: u64, out: &mut Vec<Effect>) {
        if let Some((id, _, sent)) = self.stored.inflight
            && now >= sent + ANSWER_TIMEOUT_MS
        {
            self.stored.done(id, false, now);
        }
        let outage = self.outage();
        if self.stored.inflight.is_some()
            || now < self.stored.retry.next_at
            || self.stored.value.as_ref() == Some(&outage)
        {
            return;
        }
        let id = self.alloc_id();
        self.stored.inflight = Some((id, outage.clone(), now));
        out.push(Effect::StoreOutage { id, outage });
    }

    pub(super) fn store_deadline(&self) -> Option<u64> {
        match &self.stored.inflight {
            Some((_, _, sent)) => Some(sent + ANSWER_TIMEOUT_MS),
            None => self
                .stored
                .value
                .is_none()
                .then_some(self.stored.retry.next_at),
        }
    }
}
