// SPDX-License-Identifier: MIT
use super::*;

/// `sender::links::DEFAULT_LINK_TIMEOUT_US`, `LINK_PROBE_INTERVAL_US` and
/// the uplink's default idle timeout (the sender crate is not a dependency
/// here).
const LINK_TIMEOUT_US: u64 = 300_000;
const LINK_PROBE_US: u64 = 100_000;
const IDLE_TIMEOUT_US: u64 = 3_000_000;

impl Sim {
    pub(super) fn new(sc: Scenario) -> Self {
        let mut rng = Rng::new(sc.seed);
        let up = Link::new(sc.up.clone(), Rng::new(rng.next_u64()));
        let down = Link::new(sc.down.clone(), Rng::new(rng.next_u64()));
        // Drawn after the others, so scenarios without it keep their runs.
        let up2 = sc
            .second_up
            .as_ref()
            .map(|spec| Link::new(spec.clone(), Rng::new(rng.next_u64())));
        let sender = Sender::new(sc.config).expect("valid config");
        let mut receiver = Receiver::new(sc.config).expect("valid config");
        if let Some(estimate) = sc.gap_deadline {
            receiver.set_gap_deadline(estimate);
        }
        Self {
            queue: BinaryHeap::new(),
            order: 0,
            rng,
            up,
            up2,
            split_credit: 0.0,
            copies: HashMap::new(),
            down,
            phone_keys: SessionKeys::derive(&SECRET, SESSION_ID, Role::Phone),
            server_keys: SessionKeys::derive(&SECRET, SESSION_ID, Role::Server),
            sender,
            receiver,
            first_seq: FIRST_SEQ,
            next_seq: FIRST_SEQ,
            next_frame_seq: 0xFFFF_FFF0,
            phone_acked: false,
            wake_phone: None,
            wake_server: None,
            out: Outcome {
                sent: Vec::new(),
                released: Vec::new(),
                lost_events: Vec::new(),
                late_events: Vec::new(),
                keyframe_events: 0,
                replays_rejected: 0,
                open_errors: 0,
                min_data_owd_us: u64::MAX,
                sender: SenderStats::default(),
                receiver: ReceiverStats::default(),
                up_sent: 0,
                up_dropped: 0,
                second_sent: 0,
                second_dropped: 0,
                spurious_retransmits: 0,
                redundant_retransmits: 0,
                final_reorder_window_us: 0,
                recovery_us: Vec::new(),
                up_data_dropped: 0,
                forced_data_drops: 0,
                hellos_sent: 0,
                hellos_received: 0,
                down_sent: 0,
                down_dropped: 0,
                sender_srtt_us: 0,
                receiver_srtt_us: 0,
                final_offset_sim_us: 0,
                server_sync: None,
                phone_sync: None,
                rc: None,
                retransmit_wire_bytes: 0,
                nacks_at_phone: Vec::new(),
                keyframe_needed_at: Vec::new(),
                give_up_at: Vec::new(),
                retransmitted: Vec::new(),
                fec: FecOutcome::default(),
            },
            rc: None,
            fec: fec::FecState::default(),
            sc,
        }
    }

    pub(super) fn push(&mut self, at: u64, kind: Kind) {
        self.order += 1;
        self.queue.push(Event {
            at,
            order: self.order,
            kind,
        });
    }

    pub(super) fn phone_now(&self, t: u64) -> u64 {
        let drift = i128::from(t) * i128::from(self.sc.phone_drift_ppm) / 1_000_000;
        (i128::from(PHONE_EPOCH_US) + i128::from(t) + drift) as u64
    }

    /// Earliest sim time at which the phone clock reads at least `local`.
    pub(super) fn phone_sim(&self, local: u64) -> u64 {
        let rel = local.saturating_sub(PHONE_EPOCH_US) as i128;
        let mut t =
            (rel * 1_000_000 / (1_000_000 + i128::from(self.sc.phone_drift_ppm))).max(0) as u64;
        while self.phone_now(t) < local {
            t += 1;
        }
        while t > 0 && self.phone_now(t - 1) >= local {
            t -= 1;
        }
        t
    }

    pub(super) fn server_now(t: u64) -> u64 {
        SERVER_EPOCH_US + t
    }

    pub(super) fn server_sim(local: u64) -> u64 {
        local.saturating_sub(SERVER_EPOCH_US)
    }

    pub(super) fn seal(sealer: &Sealer, body: Body<'_>) -> Vec<u8> {
        Self::seal_on(sealer, body, 0)
    }

    /// [`Self::seal`] for link `link_id` (path B: 1).
    pub(super) fn seal_on(sealer: &Sealer, body: Body<'_>, link_id: u8) -> Vec<u8> {
        let packet = Packet {
            link_id,
            session_id: SESSION_ID,
            tx_counter: 0,
            body,
        };
        let mut buf = vec![0u8; MAX_DATAGRAM];
        let sealed = sealer.seal(&packet, &mut buf).expect("seal");
        buf.truncate(sealed.len);
        buf
    }

    /// Sends on path A, or on path B if `second` (and there is one).
    /// Returns whether the link delivers it.
    pub(super) fn send_up(
        &mut self,
        t: u64,
        datagram: Vec<u8>,
        is_data: bool,
        second: bool,
    ) -> bool {
        let link = match &mut self.up2 {
            Some(b) if second => b,
            _ => &mut self.up,
        };
        let arrivals = link.arrivals(t, datagram.len());
        let delivered = !arrivals.is_empty();
        if is_data && !delivered {
            self.out.up_data_dropped += 1;
        }
        for at in arrivals {
            self.push(at, Kind::ToServer(datagram.clone()));
        }
        delivered
    }

    /// Path for the next original `DATA` packet (weighted round robin over
    /// the paths in use at `t`).
    pub(super) fn next_path_is_second(&mut self, t: u64) -> bool {
        if !self.second_in_use(t) {
            return false;
        }
        self.split_credit += self.sc.second_share;
        if self.split_credit >= 1.0 {
            self.split_credit -= 1.0;
            true
        } else {
            false
        }
    }

    /// The sender uses path B at `t`: not parked, and alive by the real
    /// sender's rule (`alive_slot` in `sender/src/uplink/link_ctl.rs`): a
    /// round trip over B less than [`LINK_TIMEOUT_US`] old, or less than
    /// [`IDLE_TIMEOUT_US`] while B has the newest round trip of the two
    /// paths (A wins a tie). Path A is always used.
    pub(super) fn second_in_use(&self, t: u64) -> bool {
        let Some(b) = &self.sc.second_up else {
            return false;
        };
        if self.sc.second_parked_from.is_some_and(|p| t >= p) {
            return false;
        }
        let Some(pb) = self.proof(b, t) else {
            return false;
        };
        let age = t.saturating_sub(pb);
        age < LINK_TIMEOUT_US
            || (age < IDLE_TIMEOUT_US && self.proof(&self.sc.up, t).is_none_or(|pa| pb > pa))
    }

    /// When a round trip last proved the path `spec` as of `t` (`None`:
    /// not within [`IDLE_TIMEOUT_US`]). Its probes go every
    /// [`LINK_PROBE_US`] (at whole multiples) and get through when it has
    /// no outage at their send time; the reply takes the mean delays. A
    /// path counts as proven at the start.
    // shortcut: probes are not packets (no random loss, no down outages);
    // model them as packets if a test needs that.
    fn proof(&self, spec: &LinkSpec, t: u64) -> Option<u64> {
        let rtt = spec.delay_us + self.sc.down.delay_us;
        let newest = t.saturating_sub(rtt) / LINK_PROBE_US * LINK_PROBE_US;
        (0..=IDLE_TIMEOUT_US / LINK_PROBE_US)
            .filter_map(|i| newest.checked_sub(i * LINK_PROBE_US))
            .find(|&p| !spec.outages.iter().any(|&(s, e)| (s..e).contains(&p)))
            .map(|p| p + rtt)
    }

    pub(super) fn send_down(&mut self, t: u64, datagram: Vec<u8>) {
        let arrivals = self.down.arrivals(t, datagram.len());
        for at in arrivals {
            self.push(at, Kind::ToPhone(datagram.clone()));
        }
    }

    // ----- phone -----

    pub(super) fn send_frame(&mut self, t: u64, frame_type: FrameType, len: usize) {
        let now = self.phone_now(t);
        let frame_seq = self.next_frame_seq;
        self.next_frame_seq = self.next_frame_seq.wrapping_add(1);
        let data = frame_data(frame_seq, len);
        self.out.sent.push(SentFrame {
            frame_seq,
            capture_sim_us: t,
            capture_ts: now,
            frame_type,
            len,
            hash: hash(&data),
        });
        let info = FrameInfo {
            pts_offset: 0,
            feed_id: 0,
            frame_seq,
            capture_ts: now,
            frame_type,
            priority: if frame_type == FrameType::VideoDelta {
                1
            } else {
                2
            },
        };
        // (seq, datagram, path B)
        let mut datagrams = Vec::new();
        let pct = self.fec_phone_pct(t);
        let size = fec_fragment_size(frame_type, info.pts_offset, len, pct);
        let protect = pct > 0 && size == FEC_FRAGMENT_PAYLOAD;
        let first_seq = self.next_seq;
        let mut bodies = Vec::new();
        for pkt in fragment_with_size(info, &data, &mut self.next_seq, size).expect("fragment") {
            let seq = pkt.header.seq;
            if protect {
                bodies.push(fec::data_body(&pkt));
            } else if pct > 0 && frame_type == FrameType::Audio {
                self.fec_queue_audio_copy(t, fec::data_body(&pkt));
            }
            let second = self.next_path_is_second(t);
            let sealed = Self::seal_on(&self.phone_keys.sealer, Body::Data(pkt), second.into());
            if self.out.forced_data_drops < self.sc.drop_first_data {
                self.out.forced_data_drops += 1;
                self.copies.entry(seq).or_default().sent_at = t;
            } else {
                datagrams.push((seq, sealed, second));
            }
            if self.rng.chance(self.sc.duplicate_sends) {
                // A duplicate goes on the other path, if there is one.
                let copy =
                    Self::seal_on(&self.phone_keys.sealer, Body::Data(pkt), (!second).into());
                datagrams.push((seq, copy, !second));
            }
            self.sender.on_data_sent(&pkt, now);
        }
        for (seq, d, second) in datagrams {
            if let Some(rc) = self.rc.as_mut() {
                rc.out.data_wire_bytes += d.len() as u64;
            }
            let delivered = self.send_up(t, d, true, second);
            let c = self.copies.entry(seq).or_default();
            c.sent_at = t;
            c.unasked |= delivered;
        }
        if protect {
            self.fec_send_repairs(t, first_seq, &bodies, pct);
        }
        self.phone_step(t);
    }

    pub(super) fn send_hello(&mut self, t: u64) {
        if self.phone_acked {
            return;
        }
        let hello = Body::LinkHello(LinkHello {
            link_kind: LinkKind::Cellular,
            client_version: ClientVersion {
                major: 0,
                minor: 1,
                patch: 0,
            },
            send_ts: self.phone_now(t),
            first_seq: self.first_seq,
        });
        let d = Self::seal(&self.phone_keys.sealer, hello);
        self.out.hellos_sent += 1;
        if self.out.hellos_sent > self.sc.drop_first_hellos {
            self.send_up(t, d, false, false);
        }
        self.push(t + HELLO_RETRY_US, Kind::Hello);
    }

    pub(super) fn phone_rx(&mut self, t: u64, mut datagram: Vec<u8>) {
        let now = self.phone_now(t);
        match self.phone_keys.opener.open(&mut datagram) {
            Ok(p) => match &p.body {
                Body::Ack(a) => {
                    self.phone_acked = true;
                    self.fec_phone_ack(t);
                    self.sender.on_ack(a);
                    if let Some(rc) = self.rc.as_mut() {
                        rc.last_ack_at = Some(t);
                    }
                }
                Body::Nack(n) => {
                    let before = self.sender.stats().retransmit;
                    self.sender.on_nack(n, now);
                    let after = self.sender.stats().retransmit;
                    self.out.nacks_at_phone.push(NackAtPhone {
                        at_sim_us: t,
                        seqs: n.ranges.iter().map(|r| u64::from(r.count)).sum(),
                        resent: after.retransmitted - before.retransmitted,
                        not_found: after.not_found - before.not_found,
                        expired: after.expired - before.expired,
                        suppressed: after.suppressed - before.suppressed,
                        buffered_after: self.sender.buffered_packets(),
                    });
                    // Seqs the phone will not resend (SWIRL-284).
                    if let Some(g) = self.sender.take_gone() {
                        let payload = g.gone_payload();
                        let body = Body::Control(Control {
                            command: CMD_GONE,
                            payload: &payload,
                        });
                        let d = Self::seal(&self.phone_keys.sealer, body);
                        self.send_up(t, d, false, false);
                    }
                }
                Body::Probe(pr) => self.sender.on_probe(pr, now),
                Body::Feedback(fb) if self.rc.is_none() => self.fec_phone_feedback(t, fb),
                Body::Feedback(fb) if self.rc.is_some() => {
                    self.fec_phone_feedback(t, fb);
                    let rc = self.rc.as_mut().expect("rc");
                    rc.last_feedback_at = Some(t);
                    rc.out.feedback_received += 1;
                    if fb.keyframe_request && rc.setup.keyframe_requests {
                        rc.force_key = true;
                    }
                    if fb.target_bitrate_kbps != 0 {
                        rc.server_target_kbps = fb.target_bitrate_kbps;
                        // The driver reports only a changed target; the
                        // phone applies it even after a fallback request.
                        rc.request(t, fb.target_bitrate_kbps, false);
                    }
                }
                other => panic!("unexpected body at phone: {other:?}"),
            },
            Err(OpenError::Replayed) => self.out.replays_rejected += 1,
            Err(_) => self.out.open_errors += 1,
        }
        self.phone_step(t);
    }

    pub(super) fn phone_step(&mut self, t: u64) {
        let now = self.phone_now(t);
        self.sender.poll(now);
        // (datagram, seq of a retransmit)
        let mut out = Vec::new();
        while let Some(p) = self.sender.poll_retransmit(now) {
            let seq = p.header.seq;
            let h = p.header;
            self.out.retransmitted.push((t, h.frame_seq, h.frame_type));
            out.push((
                Self::seal(&self.phone_keys.sealer, Body::Data(p)),
                Some(seq),
            ));
        }
        while let Some(b) = self.sender.poll_transmit() {
            out.push((Self::seal(&self.phone_keys.sealer, b), None));
        }
        for (d, retransmit) in out {
            if retransmit.is_some() {
                self.out.retransmit_wire_bytes += d.len() as u64;
            }
            if let (Some(rc), Some(_)) = (self.rc.as_mut(), retransmit) {
                rc.out.data_wire_bytes += d.len() as u64;
                rc.out.retransmit_wire_bytes += d.len() as u64;
            }
            let delivered = self.send_up(t, d, retransmit.is_some(), false);
            if let Some(seq) = retransmit {
                let c = self.copies.entry(seq).or_default();
                if c.unasked {
                    self.out.spurious_retransmits += 1;
                } else if c.retransmit {
                    self.out.redundant_retransmits += 1;
                }
                c.retransmit |= delivered;
            }
        }
        if let Some(local) = self.sender.next_timeout() {
            let at = self.phone_sim(local).max(t);
            if self.wake_phone.is_none_or(|w| at < w) {
                self.wake_phone = Some(at);
                self.push(at, Kind::WakePhone);
            }
        }
    }

    // ----- server -----

    pub(super) fn server_rx(&mut self, t: u64, mut datagram: Vec<u8>) {
        let now = Self::server_now(t);
        let wire_len = datagram.len();
        match self.server_keys.opener.open(&mut datagram) {
            Ok(p) => match &p.body {
                Body::Data(m) => {
                    let captured = self.phone_sim(m.header.capture_ts);
                    self.out.min_data_owd_us = self.out.min_data_owd_us.min(t - captured);
                    if let Some(c) = self.copies.get_mut(&m.header.seq)
                        && !c.unasked
                        && !c.recovered
                    {
                        c.recovered = true;
                        self.out.recovery_us.push(t - c.sent_at);
                    }
                    let before = self.receiver.stats().gaps;
                    self.receiver.on_data(m, p.tx_counter, now);
                    self.fec_server_data(now, p.link_id, m.header.seq, p.tx_counter, before);
                    if let Some(rc) = self.rc.as_mut() {
                        let arrival = DataArrival {
                            now_us: now,
                            header: m.header,
                            payload_len: m.payload.len(),
                            wire_len,
                            tx_counter: p.tx_counter,
                        };
                        rc.setup.server.on_data(&arrival, &self.receiver);
                    }
                }
                Body::Probe(pr) => self.receiver.on_probe(pr, now),
                Body::FecRepair(r) => self.receiver.on_fec_repair(r, p.tx_counter, now),
                Body::LinkHello(h) => {
                    self.out.hellos_received += 1;
                    self.receiver.on_link_hello(h, now);
                }
                Body::Control(c) if c.command == CMD_GONE => {
                    let given_up = self.receiver.stats().gaps.given_up;
                    self.receiver.on_gone(c.payload);
                    if self.receiver.stats().gaps.given_up > given_up {
                        self.out.give_up_at.push(t);
                    }
                }
                other => panic!("unexpected body at server: {other:?}"),
            },
            Err(OpenError::Replayed) => self.out.replays_rejected += 1,
            Err(_) => self.out.open_errors += 1,
        }
        self.server_step(t);
    }

    pub(super) fn server_step(&mut self, t: u64) {
        let now = Self::server_now(t);
        let given_up = self.receiver.stats().gaps.given_up;
        self.fec_server_step(t);
        self.receiver.poll(now);
        if self.receiver.stats().gaps.given_up > given_up {
            self.out.give_up_at.push(t);
        }
        let mut out = Vec::new();
        while let Some(b) = self.receiver.poll_transmit() {
            if let (Some(rc), Body::Nack(n)) = (self.rc.as_mut(), &b) {
                let seqs = n.ranges.iter().map(|r| u32::from(r.count)).sum();
                rc.setup.server.on_nack(now, seqs);
            }
            out.push(Self::seal(&self.server_keys.sealer, b));
        }
        for d in out {
            self.send_down(t, d);
        }
        while let Some(ev) = self.receiver.poll_event() {
            if self.rc.is_some() {
                self.rc_playout(t, &ev);
            }
            match ev {
                ReceiverEvent::Frame(f) => {
                    let due = self.receiver.release_at(f.capture_ts).expect("clock set");
                    self.out.released.push(Released {
                        frame_seq: f.frame_seq,
                        at_sim_us: t,
                        capture_ts: f.capture_ts,
                        frame_type: f.frame_type,
                        len: f.data.len(),
                        hash: hash(&f.data),
                        lateness_us: now as i64 - due as i64,
                    });
                }
                ReceiverEvent::Lost {
                    first_frame_seq,
                    count,
                    frame_type,
                    ..
                } => self
                    .out
                    .lost_events
                    .push((first_frame_seq, count, frame_type)),
                ReceiverEvent::Late { frame_seq, .. } => self.out.late_events.push(frame_seq),
                ReceiverEvent::KeyframeNeeded { feed_id } => {
                    if let Some(rc) = self.rc.as_mut() {
                        rc.keyframe_wanted = true;
                    }
                    self.out.keyframe_events += 1;
                    self.out.keyframe_needed_at.push(t);
                    // Pretend the request went out (SWIRL-19).
                    self.receiver.clear_keyframe_needed(feed_id);
                }
            }
        }
        if let Some(local) = self.receiver.next_timeout() {
            let at = Self::server_sim(local).max(t);
            if self.wake_server.is_none_or(|w| at < w) {
                self.wake_server = Some(at);
                self.push(at, Kind::WakeServer);
            }
        }
    }
}
