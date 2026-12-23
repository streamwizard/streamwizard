// SPDX-License-Identifier: MIT
use super::*;

impl Downlink {
    /// Handles one received datagram. Errors are counted and change
    /// nothing.
    pub fn on_datagram(&mut self, datagram: &mut [u8], now_us: u64) -> Result<(), OpenError> {
        self.stats.datagrams_in += 1;
        self.stats.bytes_in += datagram.len() as u64;
        self.last_now_us = self.last_now_us.max(now_us);
        let packet = match self.opener.open(datagram) {
            Ok(p) => p,
            Err(e) => {
                self.stats.open_errors += 1;
                return Err(e);
            }
        };
        self.last_rx_us = Some(now_us);
        if self.unanswered_since_us.take().is_some() {
            // Answered: the normal heartbeat goes on from the last probe.
            let last = self.last_probe_us.unwrap_or(now_us);
            self.next_heartbeat_us = last.saturating_add(self.config.heartbeat_us);
        }
        if matches!(packet.body, Body::Data(_)) {
            self.last_data_us = Some(now_us);
        }
        if self.connection != Connection::Connected {
            self.connection = Connection::Connected;
            self.events
                .push_back(Event::Connection(Connection::Connected));
        }
        match &packet.body {
            Body::Data(m) => {
                self.stats.data_packets += 1;
                self.receiver.on_data(m, packet.tx_counter, now_us);
            }
            Body::Probe(p) if p.is_reply && p.probe_id & HEARTBEAT_ID_BIT != 0 => {
                self.stats.heartbeat_replies += 1;
                self.on_heartbeat_reply(p, now_us);
            }
            Body::Probe(p) => self.receiver.on_probe(p, now_us),
            Body::Control(c) if c.command == CMD_FEED_STATE => match FeedState::decode(c) {
                Ok(fs) => {
                    self.stats.feed_states += 1;
                    self.on_feed_state(fs, now_us);
                }
                Err(_) => self.stats.decode_errors += 1,
            },
            Body::Control(c) if c.command == CMD_CLOCK_MAP => match ClockMap::decode(c) {
                Ok(map) => self.on_clock_map(map),
                Err(_) => self.stats.decode_errors += 1,
            },
            _ => {}
        }
        Ok(())
    }

    /// A heartbeat reply is a probe round trip like the receiver's own: a
    /// clock sample, if it answers one of the recent heartbeats exactly
    /// once.
    pub(super) fn on_heartbeat_reply(&mut self, p: &Probe, now_us: u64) {
        let Some(i) = self
            .heartbeats_out
            .iter()
            .position(|&(id, ts)| id == p.probe_id && ts == p.echo_ts)
        else {
            return;
        };
        self.heartbeats_out.remove(i);
        if now_us < p.echo_ts {
            return;
        }
        self.receiver.on_clock_sample(&ProbeSample {
            sent_us: p.echo_ts,
            peer_us: p.send_ts,
            received_us: now_us,
        });
        self.stats.heartbeat_clock_samples += 1;
    }

    pub(super) fn on_clock_map(&mut self, map: ClockMap) {
        self.stats.clock_maps += 1;
        for e in map.entries {
            if !self.is_subscribed(e.slot) || !self.clock_maps.apply(e) {
                self.stats.clock_map_entries_ignored += 1;
            }
        }
    }

    pub(super) fn on_feed_state(&mut self, fs: FeedState, now_us: u64) {
        let Some(desired) = &self.desired else {
            return;
        };
        if fs.version != desired.version {
            // An older set, or version 0 after the ingest forgot us: ours
            // is not applied. Resend now (unless one just went out).
            if !self.pending {
                self.pending = true;
                self.resend_interval_us = self.config.resend_us;
                self.next_resend_us = now_us;
            }
            return;
        }
        self.pending = false;
        // About when the ingest sent this.
        let sent_us = now_us.saturating_sub(self.clock_uncertainty_us(now_us));
        for s in fs.slots {
            if !s.state.has_session()
                && !self.states.contains_key(&s.slot)
                && let Some(until) = self.old_feed_until.get_mut(&s.slot)
            {
                // The new feed isn't live: all it sent so far is the old one's.
                *until = sent_us.max(*until);
            }
            if !s.state.has_session() {
                self.keyframe_wanted.remove(&s.slot);
                // Frames already held still play out with their map.
                let at = now_us + self.config.reliability.latency_us;
                self.ended_maps.entry(s.slot).or_insert(at);
            } else if self.ended_maps.remove(&s.slot).is_some() {
                self.clock_maps.remove(s.slot);
            }
            if self.states.insert(s.slot, s.state) != Some(s.state) {
                self.events.push_back(Event::State {
                    slot: s.slot,
                    state: s.state,
                });
            }
        }
    }
}
