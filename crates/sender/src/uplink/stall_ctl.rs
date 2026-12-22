use super::*;

impl Uplink {
    // -- Stall reactions (SWIRL-208 spike) --------------------------------

    /// Sets the stall reactions ([`StallConfig`]; default all off).
    pub fn set_stall_config(&mut self, stall: StallConfig) {
        self.stall = stall;
        if !stall.stall_state() {
            self.stalled = None;
        }
    }

    pub fn stall_config(&self) -> &StallConfig {
        &self.stall
    }

    /// In the stall state ([`StallConfig`]).
    pub fn stalled(&self) -> bool {
        self.stalled.is_some()
    }

    /// The media (video) bitrate the in-flight cap is measured in
    /// ([`StallConfig::inflight_cap_ms`]); unused otherwise.
    pub fn set_media_rate_kbps(&mut self, kbps: u32) {
        self.media_rate_kbps = kbps;
    }

    /// Whether the encoder should make a keyframe although no dropped
    /// frame said so: the stall state ended with the video gated, or a
    /// `NACK` asked for video of a chain whose start is no longer held
    /// (SWIRL-182). Clears the flag.
    pub fn take_keyframe_wanted(&mut self) -> bool {
        std::mem::take(&mut self.keyframe_wanted)
    }

    /// C: the ingest's view of `link_id`: no `DATA` arrived on it for a
    /// while (`no_data`), or it arrives again. Not a wire message yet (the
    /// spike hands it in out of band); ignored unless
    /// [`StallConfig::ingest_reports`] is on.
    pub fn on_ingest_report(&mut self, link_id: u8, no_data: bool, now_us: u64) {
        if !self.stall.ingest_reports {
            return;
        }
        if let Some(slot) = self.slot_of(link_id) {
            self.ingest_no_data[usize::from(slot)] = no_data;
        }
        self.update_stall(now_us);
    }

    /// Another link than the video link is alive (the failover can move
    /// the video there).
    pub(super) fn other_link_alive(&self, primary: u8, now_us: u64) -> bool {
        let latest = self.latest_slot();
        (0..MAX_LINKS as u8)
            .filter(|&s| s != primary && self.link(s).is_some())
            .any(|s| self.alive_slot(s, latest, now_us))
    }

    /// Enters or leaves the stall state.
    pub(super) fn update_stall(&mut self, now_us: u64) {
        if !self.stall.stall_state() {
            return;
        }
        // The link the last video original went on (asking the scheduler
        // here would change its timing).
        let primary = self.video_slot.unwrap_or_else(|| self.first_slot());
        let other = self.other_link_alive(primary, now_us);
        if self.stall_slot != Some(primary) {
            // The video moved (or this is the first check): its link gets
            // a fresh ACK clock, and a stall of the old one is over.
            self.stall_slot = Some(primary);
            if self.progress_ref_us.is_some() {
                self.progress_ref_us = Some(now_us);
            }
            if self.stalled.is_some() {
                self.end_stall();
            }
        }
        if self.stalled.is_some() {
            let ingest_clear = self.stalled == Some(StallSource::Ingest)
                && !self.ingest_no_data[usize::from(primary)];
            if other || ingest_clear {
                self.end_stall();
            }
            return;
        }
        if other {
            return;
        }
        let by_acks = self.stall.ack_stall_us.is_some_and(|n| {
            self.sent_high > self.ack_high
                && self
                    .progress_ref_us
                    .is_some_and(|t| now_us.saturating_sub(t) >= n)
        });
        let by_ingest = self.stall.ingest_reports && self.ingest_no_data[usize::from(primary)];
        if by_acks || by_ingest {
            self.stalled = Some(if by_acks {
                StallSource::Acks
            } else {
                StallSource::Ingest
            });
            self.stats.stalls += 1;
            self.drop_waiting_video();
        }
    }

    pub(super) fn end_stall(&mut self) {
        self.stalled = None;
        if self.video_gate {
            self.keyframe_wanted = true;
        }
    }

    /// The stall state's drop: every waiting key and delta frame.
    pub(super) fn drop_waiting_video(&mut self) {
        let mut kept = VecDeque::with_capacity(self.waiting.len());
        for w in self.waiting.drain(..) {
            if matches!(w.frame_type, FrameType::VideoKey | FrameType::VideoDelta) {
                self.waiting_packets -= w.frags;
                self.stats.frames_dropped_stalled += 1;
                self.video_gate = true;
                self.dropped.push_back(DroppedFrame {
                    frame_type: w.frame_type,
                    capture_ts: w.capture_ts,
                    len: w.data.len(),
                    reason: DropReason::Stalled,
                    needs_keyframe: false,
                });
            } else {
                kept.push_back(w);
            }
        }
        self.waiting = kept;
    }

    /// B: whether `ack` covers a seq above every earlier `ACK` (new data
    /// arrived), whatever the retransmit buffer still holds: packets that
    /// expired on the phone while stuck in the path count too.
    pub(super) fn ack_progress(&mut self, ack: &protocol::Ack) -> bool {
        // Offsets past the newest original sent are not ours.
        let valid = |o: u64| o <= self.sent_high;
        let high = std::iter::once(self.seq_offset(ack.next_expected))
            .chain(
                ack.ranges
                    .iter()
                    .map(|r| self.seq_offset(r.start) + u64::from(r.count)),
            )
            .filter(|&o| valid(o))
            .max()
            .unwrap_or(0);
        if high > self.ack_high {
            self.ack_high = high;
            true
        } else {
            false
        }
    }

    /// E: audio starts over the cap now.
    pub(super) fn audio_exempt(&self) -> bool {
        self.stall.inflight_audio_exempt
            || (self.stall.inflight_audio_exempt_in_stall && self.stalled.is_some())
    }

    /// E: the cap in bytes.
    pub(super) fn inflight_cap_bytes(&self) -> Option<u64> {
        let ms = self.stall.inflight_cap_ms?;
        let rate = u64::from(self.media_rate_kbps) * 1000 / 8;
        Some((rate * ms / 1000).max(self.stall.inflight_floor_bytes))
    }

    pub(super) fn seq_offset(&self, seq: u32) -> u64 {
        u64::from(seq.wrapping_sub(self.first_seq))
    }

    /// E: forgets in-flight originals that can no longer arrive in time.
    pub(super) fn expire_inflight(&mut self, now_us: u64) {
        let latency = self.sender.config().latency_us;
        for (q, bytes) in self.inflight.iter_mut().zip(&mut self.inflight_bytes) {
            while q
                .front()
                .is_some_and(|&(_, _, c)| c.saturating_add(latency) < now_us)
            {
                if let Some((_, len, _)) = q.pop_front() {
                    *bytes -= len;
                }
            }
        }
    }

    /// E: an `ACK` removes what it covers from every link's in-flight
    /// originals.
    pub(super) fn ack_inflight(&mut self, ack: &protocol::Ack) {
        let next = self.seq_offset(ack.next_expected);
        let ranges: Vec<(u64, u64)> = ack
            .ranges
            .iter()
            .map(|r| {
                let s = self.seq_offset(r.start);
                (s, s + u64::from(r.count))
            })
            .collect();
        for (q, bytes) in self.inflight.iter_mut().zip(&mut self.inflight_bytes) {
            q.retain(|&(off, len, _)| {
                let acked = off < next || ranges.iter().any(|&(s, e)| off >= s && off < e);
                if acked {
                    *bytes -= len;
                }
                !acked
            });
        }
    }

    /// E: the video link is over its cap.
    pub(super) fn over_cap(&mut self, now_us: u64) -> bool {
        let Some(cap) = self.inflight_cap_bytes() else {
            return false;
        };
        self.expire_inflight(now_us);
        self.cap_slot = usize::from(self.primary_slot(now_us));
        self.inflight_bytes[self.cap_slot] > cap
    }

    /// Index of the waiting frame to start next; `None`: none may start.
    pub(super) fn next_waiting(&mut self, now_us: u64) -> Option<usize> {
        if self.waiting.is_empty() {
            return None;
        }
        if !self.stall.audio_first && self.stall.inflight_cap_ms.is_none() {
            return Some(0);
        }
        let over = self.over_cap(now_us);
        let first_audio = self
            .waiting
            .iter()
            .position(|w| matches!(w.frame_type, FrameType::Audio | FrameType::AudioConfig));
        if over {
            return if self.audio_exempt() {
                first_audio
            } else {
                None
            };
        }
        if self.stall.audio_first {
            return Some(first_audio.unwrap_or(0));
        }
        Some(0)
    }

    /// E: whether the cap holds back every waiting frame now (so the
    /// pacer's token is not a reason to wake).
    pub(super) fn start_blocked(&self) -> bool {
        let Some(cap) = self.inflight_cap_bytes() else {
            return false;
        };
        // The video link of the last check; expiry is applied at the next
        // send attempt.
        if self.inflight_bytes[self.cap_slot] <= cap {
            return false;
        }
        !(self.audio_exempt()
            && self
                .waiting
                .iter()
                .any(|w| matches!(w.frame_type, FrameType::Audio | FrameType::AudioConfig)))
    }
}
