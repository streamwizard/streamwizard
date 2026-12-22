//! Plugin connections: OBS plugins dial out to `SWL_PLUGIN_LISTEN`
//! (default `127.0.0.1:7001`), subscribe to output keys and get the released
//! frames of the live sessions that carry them (architecture §5.3, §11).
//!
//! - [`dispatch`]: the plugin socket's dispatcher, in the phone socket's
//!   order since SWIRL-178: ids it holds (a connection, spent, a lookup in
//!   flight) skip the invalid-packet budget; other ids go to the
//!   [`dev_sessions`] file first (read again at most once per second,
//!   SWIRL-172), then to a rest-api lookup ([`lookup`], SWIRL-222).
//! - [`conn`]: one task per plugin session (`Role::PluginServer`): opens
//!   and seals, assembles `SUBSCRIBE_SET`, sends `FEED_STATE`, answers the
//!   heartbeat, passes `KEYFRAME_REQUEST`s on to the phone sessions and
//!   sends media through one reliability `Sender`. A looked-up connection
//!   is re-checked and ends at its expiry or when revoked (SWIRL-222).
//! - [`registry`]: output key → live session, subscriptions, slot states,
//!   fan-out targets (pure).
//! - [`gate`]: a slot's media starts at a keyframe with its configs.
//! - [`clock_map`]: when a connection sends `CLOCK_MAP` (the way from a
//!   re-stamped `capture_ts` back to the phone's, SWIRL-101).
//! - [`kf_pending`]: plugin keyframe requests already on their way to a
//!   phone are not sent again (dedupe per feed).
//! - [`audio`]: sample-continuous audio stamps for the feeds, with holes
//!   filled (SWIRL-165, SWIRL-183); a phone session hands its frames to a
//!   [`audio::PhonePluginFeed`].
//!
//! Phone sessions register their output keys with the [`PluginHub`] when
//! they start ([`PluginHub::register_feed`]) and hand every released frame
//! of feed 0 to their [`PluginFeed`]. The feed is live from its first
//! released frame until the session ends. A re-check that returns other
//! output keys changes the feed's keys in place ([`PluginFeed::set_keys`],
//! SWIRL-143). Frames go to each subscribed
//! connection through a bounded queue with `try_send`: a slow or dead
//! connection only loses its own frames (counted; its slots then wait for
//! the next keyframe) and never blocks the session or other connections.

pub(crate) mod audio;
pub(crate) mod clock_map;
pub mod conn;
pub mod dev_sessions;
pub mod dispatch;
pub(crate) mod gate;
mod hub;
pub(crate) mod kf_pending;
pub(crate) mod lookup;
pub(crate) mod registry;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use protocol::{Frame, FrameType, OutputKey, SlotStatus, Subscription};
use serde::Serialize;
use tokio::sync::{Notify, mpsc};
use tracing::{debug, info};

use crate::server::{inc, lock};
use crate::session::SessionId;
use crate::srt_out::RouteOwner;
use kf_pending::KeyframePending;
use registry::{ConnId, ConnKeysChange, FeedHandle, Registry};

pub use audio::PluginAudioMode;
pub use dev_sessions::{DevSession, DevSessionsError};

/// A plugin keyframe request is pending at most the phone session's
/// latency budget plus this without a keyframe.
const KEYFRAME_PENDING_SLACK: Duration = Duration::from_secs(1);
pub use dispatch::PluginListener;

macro_rules! conn_counters {
    ($( $(#[$doc:meta])* $name:ident, )*) => {
        /// Counters of one plugin connection (atomics, readable while it
        /// runs).
        #[derive(Debug, Default)]
        pub struct ConnStats {
            $( $(#[$doc])* pub $name: AtomicU64, )*
            timing: Mutex<MediaTiming>,
        }

        /// A copy of [`ConnStats`] at one moment.
        #[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
        pub struct ConnSnapshot {
            $( $(#[$doc])* pub $name: u64, )*
        }

        impl ConnStats {
            pub fn snapshot(&self) -> ConnSnapshot {
                ConnSnapshot {
                    $( $name: self.$name.load(Ordering::Relaxed), )*
                }
            }
        }
    };
}

conn_counters! {
    /// Datagrams the dispatcher handed to the connection.
    datagrams_in,
    bytes_in,
    /// Datagrams sent (all types).
    datagrams_out,
    bytes_out,
    send_failed,
    opened,
    auth_failed,
    replayed,
    too_old,
    /// Header or length check failed after dispatch.
    malformed,
    /// Authentic, but the body or the CONTROL payload did not decode.
    decode_errors,
    /// Authentic packets of a type or command a plugin connection ignores.
    ignored,
    /// `PROBE` requests (heartbeats) received.
    probes_in,
    /// `PROBE` replies sent.
    probe_replies_out,
    /// `PROBE` requests the server's `Sender` sent (only while media flows).
    probes_out,
    /// `FEED_STATE` messages sent.
    feed_states_out,
    /// `SUBSCRIBE_SET` parts received.
    subscribe_parts_in,
    /// Subscription sets applied.
    subscribe_sets_applied,
    /// Parts or sets rejected by the assembler.
    subscribe_rejected,
    /// `KEYFRAME_REQUEST`s received (authentic and well-formed).
    keyframe_requests_in,
    /// Live feeds those requests asked for a keyframe (each then goes out
    /// through its session's 1 s limit).
    keyframe_requests_forwarded,
    /// Live feeds not asked again because a request for them was already
    /// on its way to the phone (pending, or its keyframe on its way here).
    keyframe_requests_deduped,
    acks_in,
    nacks_in,
    /// Frames sent (first sends; one per slot).
    frames_out,
    /// `DATA` packets sent for the first time.
    data_packets_out,
    /// `DATA` packets resent (NACK or tail-loss probe).
    retransmits,
    /// Frames not sent while a slot waited for a keyframe.
    frames_gated,
    /// Frames for this connection dropped because its queue was full.
    media_dropped,
    /// Frames that could not be fragmented (empty or too large).
    frames_invalid,
    /// Largest time from a frame's release in the session task to the
    /// send of its first fragment, in microseconds.
    max_forward_delay_us,
    /// The connection was forgotten after the idle timeout.
    idle_resets,
    /// `CLOCK_MAP` messages sent (SWIRL-101).
    clock_maps_out,
    /// Entries in them (new, changed and repeated).
    clock_map_entries_out,
    /// Gauge: the connection's latency budget in milliseconds, from its
    /// credentials or `SWL_PLUGIN_LATENCY_MS` (SWIRL-133).
    latency_ms,
    /// Authentic packets dropped unserved while a looked-up connection
    /// that came back from idle waited for its re-check (SWIRL-222).
    unserved,
}

/// When the first media went out (in-process tests compare it with the
/// arrival at the plugin).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MediaTiming {
    /// Release of the first forwarded frame in its session task.
    pub first_release: Option<Instant>,
    /// Send of that frame's first fragment.
    pub first_send: Option<Instant>,
}

impl ConnStats {
    pub fn timing(&self) -> MediaTiming {
        *lock(&self.timing)
    }

    pub(crate) fn note_forward(&self, released: Instant, sent: Instant) {
        let us = sent.saturating_duration_since(released).as_micros() as u64;
        self.max_forward_delay_us.fetch_max(us, Ordering::Relaxed);
        let mut t = lock(&self.timing);
        if t.first_release.is_none() {
            t.first_release = Some(released);
            t.first_send = Some(sent);
        }
    }
}

/// When a frame was captured, on the ingest's monotonic clock: the phone's
/// `capture_ts` converted with the session's phone-clock estimate
/// (SWIRL-101, §4.8).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CaptureTime {
    pub at: Instant,
    /// Error bound of the phone-clock estimate (half the RTT of the probe
    /// replies it trusts). Not on the wire: `CLOCK_MAP` has no field for
    /// it, so the plugin only knows its own link's uncertainty.
    #[allow(dead_code)]
    pub uncertainty: Duration,
}

/// Media for one connection.
#[derive(Debug)]
pub(crate) enum MediaMsg {
    Frame {
        feed: FeedHandle,
        /// The feed's output keys: the connection checks each slot's key
        /// against them (its subscriptions may have changed meanwhile).
        keys: Arc<[OutputKey]>,
        slots: Vec<u8>,
        frame: Arc<Frame>,
        /// Scheduled release on the session's playout clock.
        release_at: Instant,
        /// When the session task released it.
        released: Instant,
        /// When the phone captured it, once the session's phone clock is
        /// synced (`None` before). The original `capture_ts` is in
        /// `frame`. The connection turns both into its `CLOCK_MAP`.
        captured: Option<CaptureTime>,
    },
    /// A video frame was lost upstream: wait for the next keyframe.
    Gap {
        keys: Arc<[OutputKey]>,
        slots: Vec<u8>,
    },
}

/// The session-facing side of one connection.
#[derive(Debug, Clone)]
struct ConnSink {
    media: mpsc::Sender<MediaMsg>,
    state_changed: Arc<Notify>,
    /// Set when a frame for this connection was dropped.
    overflow: Arc<AtomicBool>,
    stats: Arc<ConnStats>,
    /// Set when a feed lost a key of this account: re-check now (SWIRL-474).
    recheck: Arc<AtomicBool>,
}

/// A live phone session's keyframe path for plugin requests.
#[derive(Debug)]
struct FeedKeyframe {
    /// Wakes the session to take [`Self::wishes`].
    notify: Arc<Notify>,
    /// A plugin request stays pending at most this long without a keyframe:
    /// the session's latency budget + 1 s ([`kf_pending`]).
    timeout: Duration,
    wishes: KeyframeWishes,
}

/// Why plugins want a keyframe of a feed, since the session last looked
/// ([`PluginFeed::take_keyframe_wishes`]): the session spends a join of
/// its join budget per key, a repair costs none (SWIRL-144).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct KeyframeWishes {
    /// Keys a new subscriber joined on (each once).
    pub joins: Vec<OutputKey>,
    /// A plugin's `KEYFRAME_REQUEST` (loss on the ingest → plugin link).
    pub repair: bool,
}

#[derive(Debug)]
struct HubInner {
    registry: Registry,
    sinks: HashMap<ConnId, ConnSink>,
    keyframe: HashMap<FeedHandle, FeedKeyframe>,
    kf_pending: KeyframePending,
    /// Per feed: set when a connection's account lost one of its keys
    /// (SWIRL-474, [`PluginFeed::recheck_wanted`]).
    feed_recheck: HashMap<FeedHandle, Arc<AtomicBool>>,
}

impl HubInner {
    fn notify(&self, conns: &BTreeSet<ConnId>) {
        for c in conns {
            if let Some(s) = self.sinks.get(c) {
                s.state_changed.notify_one();
            }
        }
    }

    /// New subscribers of live feeds: a join wish per key (SWIRL-144).
    fn wish_joins(&mut self, joins: BTreeMap<FeedHandle, Vec<OutputKey>>) {
        for (f, keys) in joins {
            if let Some(k) = self.keyframe.get_mut(&f) {
                for key in keys {
                    if !k.wishes.joins.contains(&key) {
                        k.wishes.joins.push(key);
                    }
                }
                k.notify.notify_one();
            }
        }
    }
}

/// Shared between phone sessions and plugin connections.
#[derive(Debug)]
pub struct PluginHub {
    inner: Mutex<HubInner>,
    stats: Mutex<HashMap<ConnId, Arc<ConnStats>>>,
    /// Frames that may wait per connection.
    queue: usize,
}

/// The receiving end of one connection, created with the hub.
pub(crate) struct ConnSetup {
    pub session: DevSession,
    pub media: mpsc::Receiver<MediaMsg>,
    pub state_changed: Arc<Notify>,
    pub overflow: Arc<AtomicBool>,
    pub stats: Arc<ConnStats>,
    /// A feed lost a key of this account: re-check now (SWIRL-474; the
    /// hub also wakes `state_changed`).
    pub recheck: Arc<AtomicBool>,
}

/// The keys a plugin feed carries: the valid ones (invalid ones are left
/// out, never an error).
pub(crate) fn valid_keys(keys: &[String]) -> Vec<OutputKey> {
    keys.iter()
        .filter_map(|k| OutputKey::new(k.as_str()).ok())
        .collect()
}

/// Feed id → output key of a looked-up plugin session's account
/// (SWIRL-228). Pairs with an id or key that is not valid are left out.
pub(crate) type FeedKeys = HashMap<OutputKey, OutputKey>;

pub(crate) fn feed_keys(feeds: &[crate::session::FeedRef]) -> FeedKeys {
    feeds
        .iter()
        .filter_map(|f| {
            Some((
                OutputKey::new(f.id.as_str()).ok()?,
                OutputKey::new(f.output_key.as_str()).ok()?,
            ))
        })
        .collect()
}

/// A subscription set as the registry takes it: a feed id of the account
/// becomes its output key, anything else is taken as an output key (and
/// must be one of the account's to be served).
pub(crate) fn resolve(feeds: &FeedKeys, entries: &[Subscription]) -> Vec<Subscription> {
    entries
        .iter()
        .map(|s| Subscription {
            slot: s.slot,
            key: feeds.get(&s.key).unwrap_or(&s.key).clone(),
        })
        .collect()
}

/// What [`PluginFeed::set_keys`] changed: numbers of keys only.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct FeedKeyChange {
    pub added: usize,
    pub removed: usize,
    /// The feed is live and an added key gave it a subscriber: the session
    /// should ask the phone for a keyframe.
    pub keyframe: bool,
}

/// A phone session's side: hands released frames to the subscribed
/// connections. Dropping it (session end) makes the feed offline.
#[derive(Debug)]
pub(crate) struct PluginFeed {
    hub: Arc<PluginHub>,
    session: RouteOwner,
    handle: FeedHandle,
    keys: Arc<[OutputKey]>,
    keyframe: Arc<Notify>,
    recheck: Arc<AtomicBool>,
    live: bool,
}

impl PluginFeed {
    /// Notified when a new subscriber joins while the feed is live, or a
    /// subscribed plugin asks for a keyframe: the session should request
    /// one ([`Self::take_keyframe_wishes`] says which).
    pub(crate) fn keyframe_wanted(&self) -> Arc<Notify> {
        self.keyframe.clone()
    }

    /// Set when a plugin connection's account lost one of the feed's keys
    /// (a rotation the connection's re-check saw first): the session
    /// should re-check now, and clear it when it does (SWIRL-474).
    pub(crate) fn recheck_wanted(&self) -> Arc<AtomicBool> {
        self.recheck.clone()
    }

    /// A re-check gave the session other output keys (SWIRL-143): the feed
    /// carries the valid ones of `keys` from now on (the same set in any
    /// order is no change: nothing happens). Slots of a removed key get no
    /// more frames of this feed, go offline (or to the feed below in the
    /// key's stack) and wait for a keyframe again; slots of an added key
    /// take this feed's frames at once, from a keyframe. Connections whose
    /// slot states may have changed are told. Slots of kept keys see
    /// nothing.
    pub(crate) fn set_keys(&mut self, keys: &[String]) -> FeedKeyChange {
        let keys = valid_keys(keys);
        let inner = &mut *lock(&self.hub.inner);
        let change = inner.registry.set_feed_keys(self.handle, &keys);
        if change.is_empty() {
            return FeedKeyChange::default();
        }
        self.keys = inner.registry.feed_keys(self.handle).into();
        // A cut slot's gate closes after the frames already queued for it,
        // so it starts at a keyframe should the key come back to this
        // feed.
        let removed: Arc<[OutputKey]> = change.removed.clone().into();
        for (conn, slots) in change.cut {
            if let Some(sink) = inner.sinks.get(&conn) {
                let msg = MediaMsg::Gap {
                    keys: removed.clone(),
                    slots,
                };
                if sink.media.try_send(msg).is_err() {
                    sink.overflow.store(true, Ordering::Relaxed);
                }
            }
        }
        inner.notify(&change.changed);
        for conn in &change.recheck_conns {
            if let Some(sink) = inner.sinks.get(conn) {
                sink.recheck.store(true, Ordering::Relaxed);
                sink.state_changed.notify_one();
            }
        }
        FeedKeyChange {
            added: change.added.len(),
            removed: change.removed.len(),
            keyframe: change.keyframe,
        }
    }

    /// The plugins' keyframe wishes since the last call.
    pub(crate) fn take_keyframe_wishes(&self) -> KeyframeWishes {
        lock(&self.hub.inner)
            .keyframe
            .get_mut(&self.handle)
            .map(|k| std::mem::take(&mut k.wishes))
            .unwrap_or_default()
    }

    /// A frame the session released. Only feed 0 goes to plugins.
    /// `release_at`: its stamp, which the connections send as its
    /// `capture_ts` (the scheduled release; audio gets a sample-continuous
    /// stamp instead, [`audio`]). `captured`: the
    /// frame's capture time on the ingest clock, if the phone clock is
    /// synced.
    pub(crate) fn on_frame(
        &mut self,
        frame: &Frame,
        release_at: Instant,
        released: Instant,
        captured: Option<CaptureTime>,
    ) {
        if frame.feed_id != 0 {
            return;
        }
        let inner = &mut *lock(&self.hub.inner);
        if frame.frame_type == FrameType::VideoKey {
            inner.kf_pending.released(self.handle, released);
        }
        if !self.live {
            self.live = true;
            let changed = inner.registry.set_live(self.handle);
            inner.notify(&changed);
            info!(session = %self.session, subscribers = changed.len(), "plugin feed live");
        }
        let targets = inner.registry.targets(self.handle);
        if targets.is_empty() {
            return;
        }
        let frame = Arc::new(frame.clone());
        for (conn, slots) in targets {
            let Some(sink) = inner.sinks.get(&conn) else {
                continue;
            };
            let msg = MediaMsg::Frame {
                feed: self.handle,
                keys: self.keys.clone(),
                slots,
                frame: frame.clone(),
                release_at,
                released,
                captured,
            };
            if sink.media.try_send(msg).is_err() {
                inc(&sink.stats.media_dropped);
                sink.overflow.store(true, Ordering::Relaxed);
            }
        }
    }

    /// A newer feed took one of this feed's keys (SWIRL-485).
    pub(crate) fn is_superseded(&self) -> bool {
        lock(&self.hub.inner).registry.is_superseded(self.handle)
    }

    /// The session's outage state changed (SWIRL-40): its slots' states
    /// follow, and the connections send `FEED_STATE`.
    pub(crate) fn set_health(&self, health: crate::outage::FeedHealth) {
        let inner = &mut *lock(&self.hub.inner);
        let changed = inner.registry.set_health(self.handle, health);
        inner.notify(&changed);
    }

    /// The session's latency budget changed (SWIRL-394): plugin keyframe
    /// requests stay pending at most `latency` + 1 s from now on. A grow
    /// also extends a request already pending (its keyframe arrives later),
    /// a shrink leaves its deadline.
    pub(crate) fn set_latency(&self, latency: Duration) {
        let mut inner = lock(&self.hub.inner);
        let Some(k) = inner.keyframe.get_mut(&self.handle) else {
            return;
        };
        let timeout = latency + KEYFRAME_PENDING_SLACK;
        let grew = timeout.checked_sub(k.timeout);
        k.timeout = timeout;
        if let Some(by) = grew {
            inner.kf_pending.extend(self.handle, by);
        }
    }

    /// A video frame of feed 0 was lost or late: subscribers wait for the
    /// next keyframe.
    pub(crate) fn video_gap(&self) {
        let inner = lock(&self.hub.inner);
        for (conn, slots) in inner.registry.targets(self.handle) {
            if let Some(sink) = inner.sinks.get(&conn) {
                let msg = MediaMsg::Gap {
                    keys: self.keys.clone(),
                    slots,
                };
                if sink.media.try_send(msg).is_err() {
                    sink.overflow.store(true, Ordering::Relaxed);
                }
            }
        }
    }
}

impl Drop for PluginFeed {
    fn drop(&mut self) {
        let mut inner = lock(&self.hub.inner);
        if inner.registry.is_superseded(self.handle) {
            debug!(
                feed = self.handle,
                "plugin feed of a superseded session ends"
            );
        }
        let changed = inner.registry.unregister_feed(self.handle);
        inner.keyframe.remove(&self.handle);
        inner.feed_recheck.remove(&self.handle);
        inner.kf_pending.remove(self.handle);
        inner.notify(&changed);
    }
}
