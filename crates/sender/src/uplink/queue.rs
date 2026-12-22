use super::*;

impl Uplink {
    // -- Sealing ----------------------------------------------------------

    pub(super) fn seal(&self, link_id: u8, body: Body<'_>) -> Result<Vec<u8>, SealError> {
        let packet = Packet {
            link_id,
            session_id: self.session_id,
            tx_counter: 0,
            body,
        };
        // Zeroizing: the plaintext body is written here before encryption.
        let mut buf = Zeroizing::new([0u8; MAX_DATAGRAM]);
        let sealed = self.sealer.seal(&packet, &mut buf[..])?;
        Ok(buf[..sealed.len].to_vec())
    }

    /// A sealed `LINK_HELLO`, with the session's first media seq so the
    /// receiver can NACK `DATA` lost before the first packet it sees.
    /// On the first link.
    pub fn hello(&mut self, now_us: u64) -> Result<Outgoing, SealError> {
        let slot = self.first_slot();
        self.hello_slot(slot, now_us)
    }

    /// A sealed `LINK_HELLO` for one link (its `link_kind`); `None` for an
    /// unknown link.
    pub fn hello_on(&mut self, link_id: u8, now_us: u64) -> Result<Option<Outgoing>, SealError> {
        match self.slot_of(link_id) {
            Some(slot) => self.hello_slot(slot, now_us).map(Some),
            None => Ok(None),
        }
    }

    pub(super) fn hello_slot(&mut self, slot: u8, now_us: u64) -> Result<Outgoing, SealError> {
        let (id, kind) = self
            .link(slot)
            .map_or((0, LinkKind::Other), |l| (l.id, l.kind));
        let bytes = self.seal(
            id,
            Body::LinkHello(LinkHello {
                link_kind: kind,
                client_version: self.client_version,
                send_ts: now_us,
                first_seq: self.first_seq,
            }),
        )?;
        self.stats.control_sent += 1;
        Ok(Outgoing::control(bytes, PacketType::LinkHello, id))
    }

    /// A sealed `CONTROL` [`CMD_SESSION_END`] for one link; `None` for an
    /// unknown link.
    pub fn session_end_on(&mut self, link_id: u8) -> Result<Option<Outgoing>, SealError> {
        self.command_on(link_id, CMD_SESSION_END, &[])
    }

    /// A sealed `CONTROL` [`CMD_LATENCY_RESET`] for one link, for the
    /// ingest delay `seen_ms` the phone last got; `None` for an unknown
    /// link.
    pub fn latency_reset_on(
        &mut self,
        link_id: u8,
        seen_ms: u16,
    ) -> Result<Option<Outgoing>, SealError> {
        self.command_on(link_id, CMD_LATENCY_RESET, &seen_ms.to_be_bytes())
    }

    /// A sealed `CONTROL` [`CMD_PRIVACY`] for one link (SWIRL-441); `None`
    /// for an unknown link.
    pub fn privacy_on(
        &mut self,
        link_id: u8,
        cmd: &PrivacyCmd,
    ) -> Result<Option<Outgoing>, SealError> {
        self.command_on(link_id, CMD_PRIVACY, &cmd.payload())
    }

    /// A sealed `CONTROL` `command`.
    fn command_on(
        &mut self,
        link_id: u8,
        command: u16,
        payload: &[u8],
    ) -> Result<Option<Outgoing>, SealError> {
        if self.slot_of(link_id).is_none() {
            return Ok(None);
        }
        let c = Control { command, payload };
        let bytes = self.seal(link_id, Body::Control(c))?;
        self.stats.control_sent += 1;
        Ok(Some(Outgoing::control(bytes, PacketType::Control, link_id)))
    }

    /// Queues one frame for [`Self::poll_send`]. `capture_ts` must be on the
    /// clock of `now_us`; it is sent as given. `now_us` is when the frame
    /// was handed over: its age counts from there. Frames of one feed must
    /// come in capture order. A delta frame after a stale video frame is
    /// dropped here until a keyframe is queued ([`Self::poll_dropped`]).
    pub fn queue_frame(
        &mut self,
        feed_id: u8,
        frame_type: FrameType,
        capture_ts: u64,
        data: Vec<u8>,
        now_us: u64,
    ) -> Result<(), FragmentError> {
        if data.is_empty() {
            return Err(FragmentError::EmptyFrame);
        }
        if data.len() > MAX_FRAME_SIZE {
            return Err(FragmentError::FrameTooLarge {
                len: data.len(),
                max: MAX_FRAME_SIZE,
            });
        }
        if self.stall.stall_state() {
            self.update_stall(now_us);
            if self.stalled.is_some()
                && matches!(frame_type, FrameType::VideoKey | FrameType::VideoDelta)
            {
                self.video_gate = true;
                self.stats.frames_dropped_stalled += 1;
                self.dropped.push_back(DroppedFrame {
                    frame_type,
                    capture_ts,
                    len: data.len(),
                    reason: DropReason::Stalled,
                    needs_keyframe: false,
                });
                return Ok(());
            }
        }
        match frame_type {
            FrameType::VideoKey => self.video_gate = false,
            FrameType::VideoDelta if self.video_gate => {
                self.stats.frames_dropped_gated += 1;
                self.dropped.push_back(DroppedFrame {
                    frame_type,
                    capture_ts,
                    len: data.len(),
                    reason: DropReason::Gated,
                    needs_keyframe: false,
                });
                return Ok(());
            }
            _ => {}
        }
        let frag_size = self.frag_size(frame_type, data.len());
        let frags = data.len().div_ceil(frag_size) as u64;
        self.waiting.push_back(Waiting {
            feed_id,
            frame_type,
            capture_ts,
            data,
            queued_us: now_us,
            frags,
            frag_size,
        });
        self.waiting_packets += frags;
        self.pacer
            .on_backlog(self.waiting_packets, self.resend_est, now_us);
        Ok(())
    }

    /// Next frame dropped before it started sending.
    pub fn poll_dropped(&mut self) -> Option<DroppedFrame> {
        self.dropped.pop_front()
    }

    /// Drops every waiting frame (not the one in flight, which was already
    /// handed out in part): `(frames, bytes)` dropped. For a stop.
    pub fn clear_waiting(&mut self) -> (usize, usize) {
        self.clear_waiting_with(|_| {})
    }

    /// [`Self::clear_waiting`], handing each dropped frame to `f` first
    /// (reason [`DropReason::Stale`], for the frame trace).
    pub fn clear_waiting_with(&mut self, mut f: impl FnMut(&DroppedFrame)) -> (usize, usize) {
        let frames = self.waiting.len();
        let bytes = self.waiting.iter().map(|w| w.data.len()).sum();
        for w in self.waiting.drain(..) {
            self.waiting_packets -= w.frags;
            f(&DroppedFrame {
                frame_type: w.frame_type,
                capture_ts: w.capture_ts,
                len: w.data.len(),
                reason: DropReason::Stale,
                needs_keyframe: false,
            });
        }
        (frames, bytes)
    }

    /// Drops waiting frames older than the age limit (see the module docs).
    pub(super) fn drop_stale(&mut self, now_us: u64) {
        if let Some(audio_us) = self.stall.audio_max_wait_us {
            self.drop_stale_by_type(now_us, audio_us);
            return;
        }
        while let Some(front) = self.waiting.front() {
            if now_us.saturating_sub(front.queued_us) <= self.max_wait_us {
                return;
            }
            let Some(w) = self.waiting.pop_front() else {
                return;
            };
            self.waiting_packets -= w.frags;
            self.stats.frames_dropped_stale += 1;
            let video = matches!(w.frame_type, FrameType::VideoKey | FrameType::VideoDelta);
            let first = self.dropped.len();
            self.dropped.push_back(DroppedFrame {
                frame_type: w.frame_type,
                capture_ts: w.capture_ts,
                len: w.data.len(),
                reason: DropReason::Stale,
                needs_keyframe: false,
            });
            if !video {
                continue;
            }
            // The rest of the video up to the next waiting keyframe cannot
            // decode without this frame. Config frames stay: the next
            // keyframe needs them.
            let mut keyframe_waiting = false;
            let mut kept = VecDeque::with_capacity(self.waiting.len());
            for f in self.waiting.drain(..) {
                if !keyframe_waiting {
                    match f.frame_type {
                        FrameType::VideoKey => keyframe_waiting = true,
                        FrameType::VideoDelta => {
                            self.waiting_packets -= f.frags;
                            self.stats.frames_dropped_stale += 1;
                            self.dropped.push_back(DroppedFrame {
                                frame_type: f.frame_type,
                                capture_ts: f.capture_ts,
                                len: f.data.len(),
                                reason: DropReason::Stale,
                                needs_keyframe: false,
                            });
                            continue;
                        }
                        _ => {}
                    }
                }
                kept.push_back(f);
            }
            self.waiting = kept;
            if !keyframe_waiting {
                self.video_gate = true;
                self.dropped[first].needs_keyframe = true;
            }
        }
    }

    /// [`Self::drop_stale`] with its own age limit for audio and audio
    /// config frames (D): any waiting frame over its limit goes, wherever
    /// it waits, with the same video rule.
    pub(super) fn drop_stale_by_type(&mut self, now_us: u64, audio_us: u64) {
        let video_us = self.max_wait_us;
        let limit = |t: FrameType| {
            if matches!(t, FrameType::Audio | FrameType::AudioConfig) {
                audio_us
            } else {
                video_us
            }
        };
        let mut i = 0;
        while i < self.waiting.len() {
            let w = &self.waiting[i];
            if now_us.saturating_sub(w.queued_us) <= limit(w.frame_type) {
                i += 1;
                continue;
            }
            let Some(w) = self.waiting.remove(i) else {
                return;
            };
            self.waiting_packets -= w.frags;
            self.stats.frames_dropped_stale += 1;
            let video = matches!(w.frame_type, FrameType::VideoKey | FrameType::VideoDelta);
            let first = self.dropped.len();
            self.dropped.push_back(DroppedFrame {
                frame_type: w.frame_type,
                capture_ts: w.capture_ts,
                len: w.data.len(),
                reason: DropReason::Stale,
                needs_keyframe: false,
            });
            if !video {
                continue;
            }
            let mut keyframe_waiting = false;
            let mut j = i;
            while j < self.waiting.len() {
                match self.waiting[j].frame_type {
                    FrameType::VideoKey => {
                        keyframe_waiting = true;
                        break;
                    }
                    FrameType::VideoDelta => {
                        if let Some(f) = self.waiting.remove(j) {
                            self.waiting_packets -= f.frags;
                            self.stats.frames_dropped_stale += 1;
                            self.dropped.push_back(DroppedFrame {
                                frame_type: f.frame_type,
                                capture_ts: f.capture_ts,
                                len: f.data.len(),
                                reason: DropReason::Stale,
                                needs_keyframe: false,
                            });
                        }
                    }
                    _ => j += 1,
                }
            }
            if !keyframe_waiting {
                self.video_gate = true;
                self.dropped[first].needs_keyframe = true;
            }
        }
    }

    /// Whether the reliability sender may have retransmits queued.
    /// `resend_est` is never below its real queue length (it counts every
    /// seq queued, and is cleared only once `poll_retransmit` found the
    /// queue empty), so `false` means none.
    pub(super) fn resend_pending(&self) -> bool {
        self.resend_est > 0
    }

    /// Counts retransmits the reliability sender queued since the last
    /// call, and resets the speed for them (new work).
    pub(super) fn note_resends(&mut self, now_us: u64) {
        let r = self.sender.stats().retransmit.retransmitted;
        let new = r.saturating_sub(self.resend_seen);
        self.resend_seen = r;
        if new > 0 {
            self.resend_est += new;
            self.resend_peak = self.resend_peak.max(self.resend_est);
            self.pacer
                .on_backlog(self.waiting_packets, self.resend_est, now_us);
        }
    }
}
