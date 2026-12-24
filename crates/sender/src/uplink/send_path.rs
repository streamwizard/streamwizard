use super::*;

impl Uplink {
    /// The next `DATA` datagram allowed to go now, sealed: a retransmit
    /// first, else the next fragment of the frame in flight, else the first
    /// fragment of the next waiting frame. `None` when nothing waits, the
    /// pacer says wait ([`Self::next_send_us`]) or every link is blocked
    /// ([`Self::on_refused`]). Hand it to the socket right
    /// away (its `tx_counter` is its wire order). Stale waiting frames are
    /// dropped here ([`Self::poll_dropped`]).
    pub fn poll_send(&mut self, now_us: u64) -> Result<Option<Outgoing>, SealError> {
        // The further copies of the packet just handed out: they took its
        // token (each link sees at most the pacer's speed).
        if let Some(o) = self.ready.pop_front() {
            return Ok(Some(o));
        }
        if self.stall.stall_state() {
            self.update_stall(now_us);
        }
        self.drop_stale(now_us);
        self.drop_stale_repairs(now_us);
        if self.current.is_none()
            && self.waiting.is_empty()
            && !self.resend_pending()
            && !self.fec_due(now_us)
        {
            self.resend_est = 0;
            self.resend_peak = 0;
            self.pacer.on_repair_idle(now_us);
            return Ok(None);
        }
        if self.update_held(now_us) || !self.pacer.ready(now_us) {
            return Ok(None);
        }
        // Retransmits before new media; a stale one is skipped here. Under
        // the repair back-off they also wait for their own bucket, and FEC
        // repairs and new media go meanwhile (SWIRL-337).
        let rtx = self.pacer.retransmit_ready(now_us);
        while rtx && let Some(p) = self.sender.poll_retransmit(now_us) {
            if self.stalled.is_some()
                && matches!(
                    p.header.frame_type,
                    FrameType::VideoKey | FrameType::VideoDelta
                )
            {
                self.resend_est = self.resend_est.saturating_sub(1);
                self.stats.stall_retransmits_skipped += 1;
                continue;
            }
            // The buffer owns the payload; re-seal from a copy.
            let (header, payload) = (p.header, p.payload.to_vec());
            let p = MediaPacket {
                header,
                payload: &payload,
            };
            let set = self.route(PacketClass::Retransmit, now_us);
            let o = self.seal_data(&p, true, set, None, None, None)?;
            self.pacer
                .on_retransmit_sent(header.seq, set.0, self.resend_peak, now_us);
            self.resend_est = self.resend_est.saturating_sub(1);
            return Ok(Some(o));
        }
        // The retransmit queue is empty (also when only their own token
        // was missing).
        if rtx || !self.sender.retransmits_queued() {
            self.resend_est = 0;
            self.resend_peak = 0;
            self.pacer.on_repair_idle(now_us);
        }
        // FEC repairs of the frame just sent and due audio copies: after
        // retransmits, before new media (SWIRL-281).
        if self.fec_due(now_us)
            && let Some(o) = self.poll_fec(now_us)?
        {
            return Ok(Some(o));
        }
        let mut started = None;
        if self.current.is_none() {
            let Some(w) = self
                .next_waiting(now_us)
                .and_then(|i| self.waiting.remove(i))
            else {
                return Ok(None);
            };
            started = Some(w.data.len());
            self.start(w);
        }
        let Some(mut cur) = self.current.take() else {
            return Ok(None);
        };
        let p = cur.packet();
        let mark = cur.mark();
        let set = self.route(PacketClass::Original(cur.info.frame_type), now_us);
        if self.stall.stall_state()
            && matches!(
                cur.info.frame_type,
                FrameType::VideoKey | FrameType::VideoDelta
            )
        {
            self.video_slot = set.iter().next();
        }
        let o = match self.seal_data(&p, false, set, Some(cur.frame_index), started, Some(mark)) {
            Ok(o) => o,
            Err(e) => {
                self.current = Some(cur);
                return Err(e);
            }
        };
        if self.stall.ack_stall_us.is_some() {
            if self.sent_high <= self.ack_high {
                // Nothing was un-ACKed: the ACK clock starts now.
                self.progress_ref_us = Some(now_us);
            }
            self.sent_high = self.sent_high.max(self.seq_offset(p.header.seq) + 1);
        }
        self.sender.on_data_sent(&p, now_us);
        self.note_audio_sent(&p, set.len(), now_us);
        if self.stall.inflight_cap_ms.is_some() {
            let off = self.seq_offset(p.header.seq);
            let len = p.payload.len() as u64;
            for slot in set.iter() {
                let s = usize::from(slot);
                self.inflight[s].push_back((off, len, p.header.capture_ts));
                self.inflight_bytes[s] += len;
            }
        }
        self.flight.record(p.header.seq, set, o.bytes.len(), now_us);
        if cur.info.frame_type.is_video() && cur.info.frame_type != FrameType::VideoConfig {
            self.video_originals += 1;
            self.fec_note_video(now_us, o.bytes.len());
            // Every copy has the same size (SWIRL-37's per-link limit).
            for slot in set.iter() {
                if let Some(l) = self.link_mut(slot) {
                    l.video_w.push(now_us, o.bytes.len() as u64);
                }
            }
        }
        self.pacer.on_sent(now_us);
        self.waiting_packets -= 1;
        cur.next += 1;
        if cur.next < cur.frag_count {
            self.current = Some(cur);
        } else {
            self.queue_repairs(&cur);
        }
        Ok(Some(o))
    }

    /// Gives a waiting frame its seqs and `frame_seq` and makes it the frame
    /// in flight.
    pub(super) fn start(&mut self, w: Waiting) {
        let frame_seq = *self.next_frame_seq.entry(w.feed_id).or_insert(0);
        let info = FrameInfo {
            pts_offset: 0,
            feed_id: w.feed_id,
            frame_seq,
            capture_ts: w.capture_ts,
            frame_type: w.frame_type,
            priority: priority(w.frame_type),
        };
        let mut next_seq = self.next_seq;
        // Checked in `queue_frame`, so this cannot fail.
        let Ok(frags) = fragment_with_size(info, &w.data, &mut next_seq, w.frag_size) else {
            self.waiting_packets -= w.frags;
            return;
        };
        let (first_seq, frag_count) = (frags.first_seq(), frags.frag_count());
        debug_assert_eq!(u64::from(frag_count), w.frags);
        self.next_seq = next_seq;
        self.next_frame_seq
            .insert(w.feed_id, frame_seq.wrapping_add(1));
        let frame_index = self.stats.frames;
        self.stats.frames += 1;
        self.current = Some(InFlight {
            info,
            data: w.data,
            first_seq,
            frag_count,
            next: 0,
            frame_index,
            queued_us: w.queued_us,
            frag_size: w.frag_size,
        });
    }

    /// Seals one copy per link of `set`, in slot order, each with its own
    /// counter; returns the first and queues the others in `ready`.
    pub(super) fn seal_data(
        &mut self,
        p: &MediaPacket<'_>,
        retransmit: bool,
        set: LinkSet,
        frame_index: Option<u64>,
        frame_started: Option<usize>,
        frame: Option<FrameMark>,
    ) -> Result<Outgoing, SealError> {
        let video = matches!(
            p.header.frame_type,
            FrameType::VideoKey | FrameType::VideoDelta
        );
        let n = set.len();
        let mut first = None;
        for (i, slot) in set.iter().enumerate() {
            let id = self.link(slot).map_or(0, |l| l.id);
            let bytes = self.seal(id, Body::Data(*p))?;
            if i > 0 {
                self.stats.duplicates += 1;
            } else if retransmit {
                self.stats.retransmits += 1;
            } else {
                self.stats.data_sent += 1;
            }
            if let Some(l) = self.link_mut(slot) {
                if retransmit {
                    l.stats.retransmits += 1;
                } else {
                    l.stats.data_sent += 1;
                    l.sent_w += u64::from(n == 1);
                    if video {
                        l.stats.video_sent += 1;
                    }
                    if i > 0 && p.header.frame_type == FrameType::Audio {
                        l.stats.audio_copies += 1;
                    }
                }
            }
            let o = Outgoing {
                bytes,
                packet_type: PacketType::Data,
                seq: Some(p.header.seq),
                retransmit,
                frame_index,
                frame_started: if i == 0 { frame_started } else { None },
                frame,
                link_id: id,
                duplicate: i > 0,
                last_copy: i + 1 == n,
            };
            if i == 0 {
                first = Some(o);
            } else {
                self.ready.push_back(o);
            }
        }
        // `set` is never empty (`route` falls back to the primary link).
        first.ok_or(SealError::CounterExhausted)
    }
}
