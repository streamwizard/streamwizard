use super::*;

impl Live {
    pub(super) fn on_event(&mut self, ev: ReceiverEvent) {
        match ev {
            ReceiverEvent::Frame(mut frame) => {
                if self.jump_gate_holds(&frame) {
                    return;
                }
                // Phones send no pts_offset (no B-frames in v1, §4.4): one
                // a phone flags anyway is dropped here, where every frame
                // (FEC-rebuilt ones too) comes out, so it never reaches a
                // plugin (SWIRL-174).
                frame.pts_offset = 0;
                inc(&self.stats.frames_released);
                self.counters.frames += 1;
                if matches!(
                    frame.frame_type,
                    protocol::FrameType::VideoKey | protocol::FrameType::VideoDelta
                ) {
                    let verdict = self.judge_video(&frame);
                    let key = frame.frame_type == protocol::FrameType::VideoKey;
                    if frame.feed_id == 0 {
                        let interval = self.continuity.entry(0).or_default().interval_us();
                        self.video.frame(
                            Instant::now(),
                            frame.capture_ts,
                            key,
                            verdict == VideoVerdict::Video,
                            interval,
                        );
                        // The keyframe interval is measured on feed 0, and
                        // its keyframe serves the outputs' wishes.
                        self.keyframes.video_frame(Instant::now(), key);
                        self.obs_keyframe_wanted &= !key;
                    }
                    if let Some(hook) = &self.config.video_hook {
                        (hook.0)(frame.feed_id, VideoEvent::Frame { key });
                    }
                }
                // Scheduled release (session clock): the SRT output's
                // release-clock timestamps and the plugin's presentation.
                let release_us = self.receiver.release_at(frame.capture_ts);
                if self.trace.is_some() {
                    let now_us = self.now_us(Instant::now());
                    if let Some(t) = self.trace.as_mut() {
                        t.frame(&FrameEvent::Release {
                            feed: frame.feed_id,
                            frame_type: frame_type_name(frame.frame_type),
                            capture_ts: frame.capture_ts,
                            frame_seq: frame.frame_seq,
                            size: frame.data.len(),
                            now_us,
                            release_us,
                        });
                    }
                }
                // Feed 0 only, like the plugin feed's live mark.
                if frame.feed_id == 0
                    && let Some((_, registration)) = self.obs.as_mut()
                {
                    registration.supersede_older();
                }
                if let Some((out, _)) = self.obs.as_mut()
                    && out.on_frame(&frame, release_us)
                {
                    // Video is back after an outage without a keyframe;
                    // callers that attached during it wait for one.
                    self.obs_keyframe_wanted = true;
                }
                let timing = self.frame_timing(frame.capture_ts);
                if let Some(t) = timing {
                    self.latency.record(t.latency_us);
                }
                // Plugins: the release time is every frame's stamp, except
                // audio's, which goes on a sample-continuous timeline held
                // to it (SWIRL-183, `plugin::audio`).
                if self.plugin.is_some() {
                    let now = Instant::now();
                    let release_at =
                        release_us.map_or(now, |us| self.epoch + Duration::from_micros(us));
                    let captured = timing.and_then(|t| {
                        Some(CaptureTime {
                            at: self.at_signed(t.captured_us)?,
                            uncertainty: Duration::from_micros(t.uncertainty_us),
                        })
                    });
                    if let Some(feed) = self.plugin.as_mut() {
                        feed.on_frame(&frame, release_at, now, captured);
                        if let Some(t) = self.trace.as_mut() {
                            for s in feed.drain_stamps() {
                                t.frame(&FrameEvent::PluginStamp {
                                    frame_type: frame_type_name(s.frame_type),
                                    capture_ts: s.capture_ts,
                                    pts: s.pts,
                                    stamp_us: s
                                        .stamp
                                        .saturating_duration_since(self.epoch)
                                        .as_micros()
                                        as u64,
                                    fill: s.fill,
                                    size: s.size,
                                });
                            }
                        }
                    }
                }
                // Last: the recording takes the frame. Never blocks.
                if let Some(rec) = self.recording.as_mut() {
                    rec.frame(frame);
                }
            }
            ReceiverEvent::Lost {
                feed_id,
                first_frame_seq,
                count,
                frame_type,
            } => {
                let now_us = self.now_us(Instant::now());
                if let Some(t) = self.bitrate_trace.as_mut() {
                    t.event(TraceEvent::Lost {
                        t: now_us,
                        n: count,
                    });
                }
                if let Some(t) = self.trace.as_mut() {
                    t.frame(&FrameEvent::Lost {
                        feed: feed_id,
                        first_frame_seq,
                        count,
                        frame_type: frame_type.map(frame_type_name),
                    });
                }
                add(&self.stats.frames_lost, u64::from(count));
                self.counters.lost += u64::from(count);
                debug!(session = %self.id, feed_id, first_frame_seq, count, ?frame_type, "frames lost");
                let c = self.continuity.entry(feed_id).or_default();
                match frame_type {
                    // Maybe video: decided at the next video frame.
                    None => {
                        c.unknown_loss();
                        if feed_id == 0 {
                            self.video.untyped_loss(count);
                        }
                    }
                    Some(t) if t.is_video() => {
                        c.video_loss();
                        if t != protocol::FrameType::VideoConfig {
                            if feed_id == 0 {
                                self.video.typed_loss();
                            }
                            self.video_gap(feed_id);
                        }
                    }
                    Some(_) => {}
                }
            }
            ReceiverEvent::Late {
                feed_id,
                frame_seq,
                frame_type,
            } => {
                let now_us = self.now_us(Instant::now());
                if let Some(t) = self.bitrate_trace.as_mut() {
                    t.event(TraceEvent::Late { t: now_us });
                }
                if let Some(t) = self.trace.as_mut() {
                    t.frame(&FrameEvent::Late {
                        feed: feed_id,
                        frame_seq,
                        frame_type: frame_type_name(frame_type),
                    });
                }
                inc(&self.stats.frames_late);
                self.counters.late += 1;
                debug!(session = %self.id, feed_id, frame_seq, ?frame_type, "frame late");
                if frame_type.is_video() {
                    self.continuity.entry(feed_id).or_default().video_loss();
                }
                if matches!(
                    frame_type,
                    protocol::FrameType::VideoKey | protocol::FrameType::VideoDelta
                ) {
                    if feed_id == 0 {
                        self.video.typed_loss();
                    }
                    self.video_gap(feed_id);
                }
            }
            ReceiverEvent::KeyframeNeeded { feed_id } => {
                self.keyframe_pending.insert(feed_id);
            }
        }
    }

    /// Before a released video frame goes to the outputs: settles a
    /// pending loss of unknown type (see [`crate::continuity`]). A video
    /// loss skips deltas until the next keyframe (the receiver already
    /// flagged the keyframe need); an audio-only loss cancels the keyframe
    /// request unless a real video loss needs one anyway.
    pub(super) fn judge_video(&mut self, frame: &protocol::Frame) -> VideoVerdict {
        let feed_id = frame.feed_id;
        let c = self.continuity.entry(feed_id).or_default();
        let key = frame.frame_type == protocol::FrameType::VideoKey;
        let verdict = c.on_video(frame.capture_ts, key);
        match verdict {
            VideoVerdict::Clean => {}
            VideoVerdict::Video => {
                debug!(session = %self.id, feed_id, "lost frames of unknown type were video");
                self.video_gap(feed_id);
            }
            VideoVerdict::NotVideo => {
                debug!(session = %self.id, feed_id, "lost frames of unknown type were not video");
                if !c.needs_keyframe() {
                    self.receiver.clear_keyframe_needed(feed_id);
                    self.keyframe_pending.remove(&feed_id);
                }
            }
        }
        verdict
    }

    /// A keyframe request is due: a feed needs one (and no loss of unknown
    /// type is still undecided for it), or an OBS caller is waiting.
    pub(super) fn keyframe_wanted(&self) -> bool {
        self.obs_keyframe_wanted || self.keyframe_pending.iter().any(|f| !self.undecided(*f))
    }

    pub(super) fn undecided(&self, feed_id: u8) -> bool {
        self.continuity
            .get(&feed_id)
            .is_some_and(VideoContinuity::pending)
    }

    pub(super) fn video_gap(&mut self, feed_id: u8) {
        if feed_id == 0 {
            // The samples' picture follows the outputs (SWIRL-485).
            self.video.video_gap();
        }
        if let Some(hook) = &self.config.video_hook {
            (hook.0)(feed_id, VideoEvent::Gap);
        }
        if let Some(rec) = self.recording.as_mut() {
            rec.video_gap(feed_id);
        }
        if let Some((out, _)) = self.obs.as_mut() {
            out.video_gap(feed_id);
        }
        if feed_id == 0 {
            self.keyframes.video_loss();
            if let Some(feed) = self.plugin.as_ref() {
                feed.video_gap();
            }
        }
    }

    /// A wish of the outputs (feed 0): a join on `join_key` raises it only
    /// within the key's join budget (SWIRL-144); a repair (`None`) always.
    pub(super) fn output_keyframe_wish(&mut self, join_key: Option<&str>) {
        if join_key.is_none_or(|k| self.keyframes.join(k, Instant::now())) {
            self.obs_keyframe_wanted = true;
        }
    }

    /// From a request to its keyframe's release: the budget plus the RTT.
    pub(super) fn keyframe_lag(&self) -> Lag {
        Lag {
            budget: Duration::from_micros(self.latency_us()),
            rtt: Duration::from_micros(self.receiver.rtt().srtt_us()),
        }
    }

    /// Every pending wish is for feed 0 (whose regular keyframe can serve
    /// it).
    pub(super) fn keyframe_main_only(&self) -> bool {
        self.keyframe_pending
            .iter()
            .all(|&f| f == 0 || self.undecided(f))
    }

    /// Whether a `FEEDBACK` keyframe request goes out now: one is pending (a
    /// feed needs one, or the outputs want one) and the policy lets it go
    /// out ([`KeyframePolicy::poll`]: one per keyframe interval, not when
    /// the regular keyframe comes first). `FEEDBACK` has no feed id, so one
    /// request covers every feed that needs a keyframe. A wish the policy
    /// holds stays pending until a keyframe is released (the receiver's
    /// flag, `obs_keyframe_wanted`) or it goes out.
    pub(super) fn keyframe_request(&mut self, now: Instant) -> bool {
        let receiver = &self.receiver;
        self.keyframe_pending
            .retain(|&f| receiver.keyframe_needed(f));
        let (wanted, main_only, lag) = (
            self.keyframe_wanted(),
            self.keyframe_main_only(),
            self.keyframe_lag(),
        );
        if !self.keyframes.poll(now, wanted, main_only, lag) {
            return false;
        }
        // Feeds with an undecided loss of unknown type wait for their next
        // video frame (at most one frame of delay).
        let ready: Vec<u8> = self
            .keyframe_pending
            .iter()
            .copied()
            .filter(|&f| !self.undecided(f))
            .collect();
        for f in ready {
            self.keyframe_pending.remove(&f);
            self.receiver.clear_keyframe_needed(f);
        }
        self.obs_keyframe_wanted = false;
        inc(&self.stats.keyframe_requests);
        self.counters.keyframe_requests += 1;
        debug!(session = %self.id, "keyframe requested");
        true
    }

    /// A `FEEDBACK` with `target_bitrate_kbps` (0: no target) and the link
    /// stats: one entry per alive link (at most [`MAX_FEEDBACK_LINKS`]),
    /// each with its own RTT and receive rate. Loss is the session's on
    /// every entry: `seq` is per session, so loss per link is not
    /// measurable without a wire change. A single-link session sends the
    /// entry it sent before (the session's receive rate).
    pub(super) fn feedback(
        &mut self,
        now_us: u64,
        target: u32,
        keyframe_request: bool,
    ) -> Feedback {
        let (recv_rate_kbps, loss_permyriad) = self.bitrate.link_stats(now_us);
        let rtt_us = |r: &RttEstimator| r.srtt_us().min(u64::from(u32::MAX)) as u32;
        let links = if self.links.len() <= 1 {
            self.reply_link
                .map(|link_id| LinkStats {
                    link_id,
                    rtt_us: rtt_us(self.receiver.rtt()),
                    loss_permyriad,
                    recv_rate_kbps,
                })
                .into_iter()
                .collect()
        } else {
            self.links
                .iter_mut()
                .filter(|(_, l)| l.alive)
                .take(MAX_FEEDBACK_LINKS)
                .map(|(&link_id, l)| LinkStats {
                    link_id,
                    rtt_us: rtt_us(&l.rtt),
                    loss_permyriad,
                    recv_rate_kbps: l.recv_kbps(now_us),
                })
                .collect()
        };
        Feedback {
            target_bitrate_kbps: target,
            keyframe_request,
            links,
            // Once FEC was on, in every FEEDBACK (0 too); before that not
            // at all, so an older phone gets the layout it knows. FEC goes
            // on only for a phone whose build has the field (`fec_step`).
            fec_parity_pct: self.fec.feedback_field(),
            // Auto-grow on and a phone build that knows the field (§4.10).
            latency_ms: (self.budget.max_us.is_some()
                && self.lease.client_build() >= crate::features::LATENCY_FEEDBACK_FIELD)
                .then(|| u16::try_from(self.latency_us() / 1000).unwrap_or(u16::MAX)),
        }
    }

    pub(super) async fn send_on(&mut self, link_id: u8, body: Body<'_>) {
        if let Some(addr) = self.links.get(&link_id).map(|l| l.addr) {
            self.send_to(link_id, addr, body).await;
        }
    }

    /// Sends on `link_id` to `addr`, which may not be the link's address
    /// yet (a path check).
    pub(super) async fn send_to(&mut self, link_id: u8, addr: SocketAddr, body: Body<'_>) {
        let packet = Packet {
            link_id,
            session_id: self.id.get(),
            tx_counter: 0,
            body,
        };
        let packet_type = packet.body.packet_type();
        let sealed = match self.lease.sealer().seal(&packet, &mut self.out_buf) {
            Ok(s) => s,
            Err(e) => {
                error!(session = %self.id, error = %e, "seal failed; ending session");
                self.fatal = true;
                return;
            }
        };
        let verdict = match self.socket.send_to(&self.out_buf[..sealed.len], addr).await {
            Ok(_) => {
                inc(&self.stats.datagrams_out);
                self.counters.sent += 1;
                if packet_type == PacketType::Feedback {
                    self.counters.feedback += 1;
                }
                Verdict::Ok
            }
            Err(e) => {
                inc(&self.stats.send_failed);
                self.counters.send_failed += 1;
                debug!(session = %self.id, addr = %addr, error = %e, "send failed");
                Verdict::SendFailed
            }
        };
        if let Some(trace) = self.trace.as_mut() {
            trace.record(&Record {
                dir: Dir::Out,
                link_id,
                addr,
                packet_type: type_name(packet_type),
                tx_counter: sealed.tx_counter,
                seq: None,
                size: sealed.len,
                verdict,
                media: None,
            });
        }
    }

    /// The packet trace; the recording writer flushes on its own.
    pub(super) fn flush(&mut self) {
        if let Some(t) = self.trace.as_mut() {
            t.flush();
        }
    }
}
