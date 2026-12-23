// SPDX-License-Identifier: MIT
//! Plugin end of a plugin connection, sans-IO (architecture §5.3, §11):
//! datagrams in, sealed datagrams and events out. Time is a parameter.
//!
//! - **Keys:** `Role::PluginClient` (§4.3).
//! - **Heartbeat:** a `PROBE` every [`DownlinkConfig::heartbeat_us`]
//!   (5 s), the first at once. The ingest answers each with a `PROBE`
//!   reply and a `FEED_STATE`.
//! - **Fast probing** (SWIRL-172): a probe that gets no authentic answer
//!   within [`DownlinkConfig::fast_probe_us`] (1 s) is followed by the
//!   next one, and so on every second until an authentic datagram
//!   arrives; then the 5 s heartbeat goes on from the last probe. While
//!   media flows, 1 s without an authentic datagram also sends a probe at
//!   once (a phone that stopped sending is not a lost ingest: the ingest
//!   answers the probe). A healthy idle connection sends nothing extra.
//! - **Subscriptions:** [`Downlink::set_subscriptions`] makes a new
//!   `SUBSCRIBE_SET` version (all its parts go out at once) and resends it
//!   until a `FEED_STATE` echoes that version: after
//!   [`DownlinkConfig::resend_us`] (500 ms), doubling up to the heartbeat
//!   interval. Once echoed nothing is resent. A `FEED_STATE` with another
//!   version (0 or older after the ingest forgot an idle connection)
//!   makes the set pending again and resends it at once.
//! - **Feed state:** only a `FEED_STATE` of the current version is used;
//!   each slot whose state changed becomes an [`Event::State`].
//! - **Another key on a slot** starts the slot over: its state is unknown
//!   until the next `FEED_STATE`, and its clock map, keyframe gate and
//!   keyframe request go. Frames of the old feed that are still held are
//!   dropped, told apart by their `capture_ts` (the ingest's send time, so
//!   only once the clocks are synced); so are frames of a slot that left.
//! - **Media:** a reliability [`Receiver`] (plugin profile, 300 ms: ACK,
//!   NACK, and RTT probes only while media flows) releases frames per slot
//!   (`feed_id` = slot) as [`Event::Frame`], in order per slot. Every set
//!   carries [`DownlinkConfig::caps`], by default [`CAP_PTS_OFFSET`]
//!   (SWIRL-174): video of an SRT sender with
//!   B-frames comes in decode order, `capture_ts` its decode time and
//!   [`Frame::pts_offset`] the way to its presentation time, which the
//!   consumer must give its decoder. After a
//!   lost video frame the slot drops delta frames until the next keyframe,
//!   so a decoder never gets a broken group of pictures.
//! - **Keyframe requests:** a slot wants a keyframe when it starts dropping
//!   deltas after a lost video frame, or when the plugin asks
//!   ([`Downlink::request_keyframe`], e.g. after a decode error). While any
//!   live, subscribed slot wants one, a `KEYFRAME_REQUEST` goes out with
//!   every such slot that is due, and again for a slot at most every
//!   [`DownlinkConfig::keyframe_request_us`] (1 s) while it still waits
//!   (a lost request repairs itself). A slot stops wanting when a keyframe
//!   for it is released, when it leaves the subscription set and when its
//!   state is no longer live (the ingest starts a slot that goes live again
//!   at a keyframe anyway).
//! - **Clock** (SWIRL-101): the [`Receiver`]'s clock sync estimates the
//!   ingest's connection clock from its RTT probes (only within 1 s of
//!   `DATA`) and from the heartbeat replies (matched here: id and
//!   `echo_ts`), so it exists before the first media (after four
//!   heartbeats on an idle connection). `CLOCK_MAP` entries are kept per
//!   subscribed slot ([`crate::clock_map`]); each released frame gets its
//!   [`FrameClock`]: the phone's original `capture_ts` and, with the
//!   phone clock synced at the ingest and the ingest clock synced here,
//!   when the phone captured it on the local clock, both of its
//!   presentation time (`capture_ts` + `pts_offset`). A slot's entries are
//!   dropped when it leaves the set or is not live, all of them when the
//!   connection is lost.
//! - **Connection:** [`Connection::Connecting`] until the first authentic
//!   datagram, then `Connected`. [`Connection::Lost`] (SWIRL-172): the
//!   plugin should give the session up, after
//!   [`DownlinkConfig::lost_timeout_us`] (5 s) of silence. The silence is
//!   counted from the last authentic datagram while media was flowing at
//!   it, else from the first probe that has no answer (idle: at most about
//!   10 s after the last answer, a heartbeat interval plus the timeout;
//!   also from the start, so a session the ingest refuses from the start
//!   is lost too). One event per silent period; the next authentic
//!   datagram brings `Connected` back. Probing goes on in every state.
//!
//! An idle connection with an echoed set sends nothing but the heartbeat.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use protocol::{
    Body, CAP_PTS_OFFSET, CMD_CLOCK_MAP, CMD_FEED_STATE, CMD_KEYFRAME_REQUEST, CMD_SUBSCRIBE_SET,
    ClockEstimate, ClockMap, ConfigError, Control, FeedState, Frame, FrameType, Invalid,
    KeyframeRequest, MAX_CONTROL_PAYLOAD, MAX_DATAGRAM, OpenError, Opener, Packet, Probe,
    ProbeSample, Receiver, ReceiverEvent, ReliabilityConfig, Role, SealError, Sealer, SessionKeys,
    SlotState, SubscribeSet, Subscription,
};
use zeroize::Zeroizing;

use crate::clock_map::SlotMaps;

mod receive;
mod timers;

/// Heartbeat probes carry this bit in `probe_id`, so their replies are not
/// mistaken for the receiver's RTT probes, and only they get a `FEED_STATE`.
const HEARTBEAT_ID_BIT: u32 = protocol::HEARTBEAT_PROBE_BIT;
/// Heartbeats whose reply is still matched for a clock sample (20 s).
const HEARTBEATS_REMEMBERED: usize = 4;

/// Settings of a [`Downlink`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DownlinkConfig {
    /// Must match the ingest's (`SWL_PLUGIN_LATENCY_MS`). Default
    /// [`ReliabilityConfig::plugin`].
    pub reliability: ReliabilityConfig,
    /// Heartbeat `PROBE` interval. Default 5 s.
    pub heartbeat_us: u64,
    /// First resend of an unechoed `SUBSCRIBE_SET`; doubles up to the
    /// heartbeat interval. Default 500 ms.
    pub resend_us: u64,
    /// A probe without an authentic answer for this long is followed by
    /// the next one, at this interval until one is answered (also the
    /// silence after media before the first probe). Default 1 s.
    pub fast_probe_us: u64,
    /// [`Connection::Lost`] after this much silence (see the module docs
    /// for where it is counted from). Default 5 s.
    pub lost_timeout_us: u64,
    /// A slot that still waits for a keyframe is requested again after
    /// this long. Default 1 s (the ingest's own limit per phone session).
    pub keyframe_request_us: u64,
    /// The caps every `SUBSCRIBE_SET` announces. Default
    /// [`CAP_PTS_OFFSET`]: the consumer handles [`Frame::pts_offset`]
    /// (SWIRL-174). 0 acts as a plugin before it (tests).
    pub caps: u8,
}

impl Default for DownlinkConfig {
    fn default() -> Self {
        Self {
            reliability: ReliabilityConfig::plugin(),
            heartbeat_us: 5_000_000,
            resend_us: 500_000,
            fast_probe_us: 1_000_000,
            lost_timeout_us: 5_000_000,
            keyframe_request_us: 1_000_000,
            caps: CAP_PTS_OFFSET,
        }
    }
}

/// Connection state. The `u8` values are the C codes (`SWIRL_CONNECTING`,
/// `SWIRL_CONNECTED`, `SWIRL_CONN_LOST`). 2 was `Disconnected` (15 s of
/// silence) before SWIRL-172; `Lost` replaced it and the value is not
/// used again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(u8)]
pub enum Connection {
    /// No authentic datagram yet.
    #[default]
    Connecting = 0,
    Connected = 1,
    /// Silent for [`DownlinkConfig::lost_timeout_us`]: the plugin should
    /// look for a new session (SWIRL-172). Probing goes on, and an
    /// authentic datagram brings `Connected` back.
    Lost = 3,
}

/// What the plugin gets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Connection(Connection),
    /// A slot's state changed (also its first state after subscribing).
    State {
        slot: u8,
        state: SlotState,
    },
    /// A released frame; `feed_id` is the slot, `capture_ts` the ingest's
    /// release clock in µs (the same clock for every slot, §5.3), with its
    /// timing (SWIRL-101).
    Frame(Frame, FrameClock),
}

/// A released frame's timing (SWIRL-101), from the slot's `CLOCK_MAP`
/// entry and the estimate of the ingest's clock.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FrameClock {
    /// The phone's original `capture_ts` (phone clock, µs), when the slot
    /// has a mapping for this frame.
    pub original_capture_ts: Option<u64>,
    /// When the phone captured the frame, on the `now_us` clock of the
    /// [`Downlink`] (negative: before its epoch). Needs a mapping with the
    /// phone clock (the ingest has the phone in sync) and this end's sync
    /// with the ingest clock.
    pub captured_local_us: Option<i64>,
    /// Error bound of this end's estimate of the ingest clock (µs), with
    /// `captured_local_us`. The ingest's bound for the phone clock is not
    /// on the wire, so the total error can be larger.
    pub sync_uncertainty_us: Option<u64>,
}

impl FrameClock {
    /// Time since the phone captured the frame at local time `now_us`, in
    /// µs. Signed and not clamped: a negative age means the clock error is
    /// larger than the age.
    pub fn capture_age_us(&self, now_us: u64) -> Option<i64> {
        Some((now_us as i64).wrapping_sub(self.captured_local_us?))
    }
}

/// Counters since creation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DownlinkStats {
    pub datagrams_in: u64,
    pub bytes_in: u64,
    pub datagrams_out: u64,
    pub bytes_out: u64,
    /// Datagrams that failed to open (wrong key or session, replayed,
    /// malformed).
    pub open_errors: u64,
    /// Heartbeat `PROBE`s sent, fast probes included.
    pub heartbeats: u64,
    /// Of `heartbeats`: sent early because the last probe had no answer
    /// after 1 s, or because media stopped (SWIRL-172).
    pub fast_probes: u64,
    /// Times the connection became [`Connection::Lost`].
    pub losses: u64,
    pub heartbeat_replies: u64,
    pub feed_states: u64,
    /// `SUBSCRIBE_SET` parts sent (first sends and resends).
    pub subscribe_parts_sent: u64,
    pub data_packets: u64,
    pub frames: u64,
    pub frame_bytes: u64,
    /// Frames lost or late in the receiver.
    pub frames_lost: u64,
    /// Delta frames dropped after a lost video frame.
    pub frames_gated: u64,
    /// Frames dropped because their slot left or got another key.
    pub frames_old_feed: u64,
    pub acks_sent: u64,
    /// `NACK`s sent (retransmit requests).
    pub nacks_sent: u64,
    pub probes_sent: u64,
    /// `KEYFRAME_REQUEST`s sent (one may cover several slots).
    pub keyframe_requests: u64,
    /// `FEED_STATE` or `CLOCK_MAP` payloads that did not decode.
    pub decode_errors: u64,
    /// `CLOCK_MAP`s received (SWIRL-101).
    pub clock_maps: u64,
    /// `CLOCK_MAP` entries ignored: older than the slot's newest, or for a
    /// slot outside the set.
    pub clock_map_entries_ignored: u64,
    /// Heartbeat replies used as clock samples.
    pub heartbeat_clock_samples: u64,
    /// Whether this end has the ingest clock in sync (state, not a counter).
    pub clock_synced: bool,
    /// Error bound of that estimate in µs (0 while not synced).
    pub clock_uncertainty_us: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum DownlinkError {
    #[error(transparent)]
    Seal(#[from] SealError),
}

/// See the module docs.
#[derive(Debug)]
pub struct Downlink {
    session_id: u64,
    config: DownlinkConfig,
    sealer: Sealer,
    opener: Opener,
    receiver: Receiver,
    connection: Connection,
    last_rx_us: Option<u64>,
    /// The last authentic `DATA`.
    last_data_us: Option<u64>,
    /// The last probe sent.
    last_probe_us: Option<u64>,
    /// When the first probe without an authentic answer went out (none
    /// since then).
    unanswered_since_us: Option<u64>,
    next_heartbeat_us: u64,
    heartbeat_id: u32,
    /// Recent heartbeats `(probe_id, send_ts)`, oldest first.
    heartbeats_out: VecDeque<(u32, u64)>,
    /// `CLOCK_MAP` entries per slot.
    clock_maps: SlotMaps,
    /// Slots whose feed ended: their map is dropped at this time (one
    /// latency on), so the tail plays out mapped (SWIRL-137).
    ended_maps: BTreeMap<u8, u64>,
    /// The latest `now_us` seen (for the stats' clock estimate).
    last_now_us: u64,
    /// The wanted set; `None` before the first `set_subscriptions`.
    desired: Option<SubscribeSet>,
    next_version: u32,
    /// The desired set is not echoed yet: resend at `next_resend_us`.
    pending: bool,
    next_resend_us: u64,
    resend_interval_us: u64,
    states: BTreeMap<u8, SlotState>,
    /// Slots that got a (new) key → frames the ingest sent before this
    /// local time are of the feed they had before.
    old_feed_until: BTreeMap<u8, u64>,
    /// Slots waiting for a keyframe after a lost video frame.
    gated: BTreeSet<u8>,
    /// Slots that want a keyframe → when to (re)send their request.
    keyframe_wanted: BTreeMap<u8, u64>,
    events: VecDeque<Event>,
    stats: DownlinkStats,
}

impl Downlink {
    /// Derives the plugin keys. A secret is one-shot (§4.3): never create a
    /// second `Downlink` for the same secret.
    pub fn new(
        session_id: u64,
        secret: &[u8; 32],
        config: DownlinkConfig,
    ) -> Result<Self, ConfigError> {
        let keys = SessionKeys::derive(secret, session_id, Role::PluginClient);
        Ok(Self {
            session_id,
            receiver: Receiver::new(config.reliability)?,
            sealer: keys.sealer,
            opener: keys.opener,
            connection: Connection::Connecting,
            last_rx_us: None,
            last_data_us: None,
            last_probe_us: None,
            unanswered_since_us: None,
            next_heartbeat_us: 0,
            heartbeat_id: 0,
            heartbeats_out: VecDeque::new(),
            clock_maps: SlotMaps::default(),
            ended_maps: BTreeMap::new(),
            last_now_us: 0,
            desired: None,
            next_version: 1,
            pending: false,
            next_resend_us: 0,
            resend_interval_us: config.resend_us,
            states: BTreeMap::new(),
            old_feed_until: BTreeMap::new(),
            gated: BTreeSet::new(),
            keyframe_wanted: BTreeMap::new(),
            events: VecDeque::new(),
            stats: DownlinkStats::default(),
            config,
        })
    }

    pub fn stats(&self) -> DownlinkStats {
        let mut s = self.stats;
        let est = self.clock_estimate(self.last_now_us);
        s.clock_synced = est.is_some();
        s.clock_uncertainty_us = est.map_or(0, |e| e.uncertainty_us);
        s
    }

    /// This end's estimate of the ingest's connection clock at `now_us`
    /// (`ingest ≈ local + offset`), once synced.
    pub fn clock_estimate(&self, now_us: u64) -> Option<ClockEstimate> {
        self.receiver.clock_sync().estimate(now_us)
    }

    /// How far a time on the ingest's clock may be off here; 0 before the
    /// clocks are synced.
    fn clock_uncertainty_us(&self, now_us: u64) -> u64 {
        self.clock_estimate(now_us).map_or(0, |e| e.uncertainty_us)
    }

    pub fn connection(&self) -> Connection {
        self.connection
    }

    /// The version of the current set, and whether the ingest echoed it.
    pub fn subscription_version(&self) -> Option<(u32, bool)> {
        self.desired.as_ref().map(|s| (s.version, !self.pending))
    }

    fn is_subscribed(&self, slot: u8) -> bool {
        self.desired
            .as_ref()
            .is_some_and(|d| d.entries.iter().any(|e| e.slot == slot))
    }

    /// Last known state per subscribed slot; none yet for a slot that just
    /// got its key.
    pub fn slot_states(&self) -> &BTreeMap<u8, SlotState> {
        &self.states
    }

    pub fn srtt_us(&self) -> u64 {
        self.receiver.rtt().srtt_us()
    }

    /// Replaces the subscriptions (any slot order; slots unique, at most 64,
    /// keys valid). Returns the new version; the set goes out at the next
    /// [`Self::poll`]. The same set as now changes nothing.
    pub fn set_subscriptions(
        &mut self,
        mut entries: Vec<Subscription>,
        now_us: u64,
    ) -> Result<u32, Invalid> {
        entries.sort_by_key(|e| e.slot);
        if let Some(d) = &self.desired
            && d.entries == entries
        {
            return Ok(d.version);
        }
        let set = SubscribeSet {
            version: self.next_version,
            entries,
            caps: self.config.caps,
        };
        set.validate()?;
        self.next_version = self.next_version.wrapping_add(1).max(1);
        let before = self.desired.as_ref().map_or(&[][..], |d| &d.entries);
        // Slots that keep their feed; every other one starts over.
        let kept: BTreeSet<u8> = set
            .entries
            .iter()
            .filter(|e| before.contains(e))
            .map(|e| e.slot)
            .collect();
        self.states.retain(|s, _| kept.contains(s));
        self.clock_maps.retain(|s| kept.contains(&s));
        self.ended_maps.retain(|s, _| kept.contains(s));
        self.gated.retain(|s| kept.contains(s));
        // A slot that joins again must gate on its next lost video frame.
        for e in before.iter().filter(|e| !kept.contains(&e.slot)) {
            self.receiver.clear_keyframe_needed(e.slot);
        }
        self.keyframe_wanted.retain(|s, _| kept.contains(s));
        self.old_feed_until.retain(|s, _| kept.contains(s));
        let sent_before = now_us.saturating_sub(self.clock_uncertainty_us(now_us));
        for e in set.entries.iter().filter(|e| !kept.contains(&e.slot)) {
            self.old_feed_until.insert(e.slot, sent_before);
        }
        let version = set.version;
        self.desired = Some(set);
        self.pending = true;
        self.resend_interval_us = self.config.resend_us;
        self.next_resend_us = now_us;
        Ok(version)
    }

    /// Asks the ingest for a keyframe on `slot` (e.g. after a decode
    /// error); the request goes out at the next [`Self::poll`] and is
    /// repeated every second until a keyframe for the slot is released.
    /// Ignored (`false`) unless the slot is subscribed and live. A slot
    /// that already waits keeps its schedule.
    pub fn request_keyframe(&mut self, slot: u8, now_us: u64) -> bool {
        if !self.is_subscribed(slot) || !self.states.get(&slot).is_some_and(|s| s.has_session()) {
            return false;
        }
        self.keyframe_wanted.entry(slot).or_insert(now_us);
        true
    }

    /// Slots that want a keyframe, ascending.
    pub fn keyframe_wanted(&self) -> impl Iterator<Item = u8> + '_ {
        self.keyframe_wanted.keys().copied()
    }

    fn seal(&mut self, body: Body<'_>, out: &mut Vec<Vec<u8>>) -> Result<(), SealError> {
        let packet = Packet {
            link_id: 0,
            session_id: self.session_id,
            tx_counter: 0,
            body,
        };
        let mut buf = Zeroizing::new([0u8; MAX_DATAGRAM]);
        let sealed = self.sealer.seal(&packet, &mut buf[..])?;
        self.stats.datagrams_out += 1;
        self.stats.bytes_out += sealed.len as u64;
        out.push(buf[..sealed.len].to_vec());
        Ok(())
    }
}

#[cfg(test)]
mod tests;
