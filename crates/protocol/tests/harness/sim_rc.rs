// SPDX-License-Identifier: MIT
use super::*;

impl Sim {
    // ----- bitrate control (SWIRL-44) -----

    /// Frame type of a sent frame (ground truth, for lost frames of
    /// unknown type).
    pub(super) fn sent_type(&self, frame_seq: u32) -> Option<FrameType> {
        let first = self.rc.as_ref()?.first_frame_seq;
        let i = frame_seq.wrapping_sub(first) as usize;
        self.out.sent.get(i).map(|f| f.frame_type)
    }

    /// Hands a receiver event to the server controller and records the
    /// video timeline.
    pub(super) fn rc_playout(&mut self, t: u64, ev: &ReceiverEvent) {
        let now = Self::server_now(t);
        let (signal, marks): (PlayoutSignal, Vec<VideoMark>) = match ev {
            ReceiverEvent::Frame(f) => {
                let mark = match f.frame_type {
                    FrameType::VideoKey => vec![VideoMark::Key],
                    FrameType::VideoDelta => vec![VideoMark::Delta],
                    _ => Vec::new(),
                };
                (
                    PlayoutSignal::Released {
                        frame_type: f.frame_type,
                        capture_ts: f.capture_ts,
                        len: f.data.len(),
                    },
                    mark,
                )
            }
            ReceiverEvent::Late { frame_type, .. } => (
                PlayoutSignal::Late {
                    frame_type: *frame_type,
                },
                if frame_type.is_video() {
                    vec![VideoMark::Dropped]
                } else {
                    Vec::new()
                },
            ),
            ReceiverEvent::Lost {
                first_frame_seq,
                count,
                frame_type,
                ..
            } => {
                let video = (0..*count)
                    .filter(|&k| {
                        self.sent_type(first_frame_seq.wrapping_add(k))
                            .is_some_and(|ft| ft.is_video())
                    })
                    .map(|_| VideoMark::Dropped)
                    .collect();
                (
                    PlayoutSignal::Lost {
                        count: *count,
                        frame_type: *frame_type,
                    },
                    video,
                )
            }
            ReceiverEvent::KeyframeNeeded { .. } => return,
        };
        let rc = self.rc.as_mut().expect("rc");
        rc.out.video.extend(marks.into_iter().map(|m| (t, m)));
        rc.setup.server.on_playout(now, &signal, &self.receiver);
    }

    /// Server controller poll: sends a `FEEDBACK` when it decides so, or
    /// when a keyframe request is due.
    pub(super) fn rc_tick(&mut self, t: u64) {
        let now = Self::server_now(t);
        let rc = self.rc.as_mut().expect("rc");
        let decision = rc.setup.server.poll(now, &self.receiver);
        let keyframe = rc.setup.keyframe_requests
            && rc.keyframe_wanted
            && rc
                .last_keyframe_request
                .is_none_or(|l| t >= l + KEYFRAME_REQUEST_INTERVAL_US);
        if keyframe {
            rc.keyframe_wanted = false;
            rc.last_keyframe_request = Some(t);
            rc.out.keyframe_requests_sent += 1;
            rc.out.keyframe_request_at.push(t);
        }
        let tick = rc.setup.tick_us;
        if decision.is_some() || keyframe {
            let links = decision.map_or_else(Vec::new, |d| {
                vec![LinkStats {
                    link_id: 0,
                    rtt_us: self.receiver.rtt().srtt_us().min(u64::from(u32::MAX)) as u32,
                    loss_permyriad: d.loss_permyriad.min(10_000),
                    recv_rate_kbps: d.recv_rate_kbps,
                }]
            });
            let fb = Feedback {
                target_bitrate_kbps: decision.map_or(0, |d| d.target_kbps),
                keyframe_request: keyframe,
                links,
                fec_parity_pct: None,
                latency_ms: None,
            };
            let d = Self::seal(&self.server_keys.sealer, Body::Feedback(fb));
            let rc = self.rc.as_mut().expect("rc");
            rc.out.feedback_sent += 1;
            rc.out.feedback_bytes += d.len() as u64;
            self.send_down(t, d);
        }
        self.push(t + tick, Kind::RcTick);
    }

    /// One video frame with bitrate control: the phone fallback, the
    /// encoder target in effect, forced keyframes.
    pub(super) fn rc_video_frame(&mut self, t: u64) {
        let now = self.phone_now(t);
        let unacked_bytes = self.sender.buffered_bytes();
        let srtt_us = self.sender.rtt().srtt_us();
        // One feed here: any broken chain asks for a keyframe.
        let phone_key = std::iter::from_fn(|| self.sender.take_keyframe_needed()).count() > 0;
        let rc = self.rc.as_mut().expect("rc");
        let view = PhoneView {
            now_us: now,
            since_feedback_us: rc.last_feedback_at.map(|a| t - a),
            since_ack_us: rc.last_ack_at.map(|a| t - a),
            unacked_bytes,
            srtt_us,
            server_target_kbps: rc.server_target_kbps,
            encoder_kbps: rc.requested_kbps,
        };
        if let Some(kbps) = rc.setup.phone.on_frame(&view) {
            rc.request(t, kbps, true);
        }
        rc.apply_due(t);
        let (fps, gop, kf) = (self.sc.video_fps, self.sc.gop_frames, self.sc.key_factor);
        let key = rc.gop_pos.is_multiple_of(gop) || rc.force_key || phone_key;
        if !rc.gop_pos.is_multiple_of(gop) {
            // A keyframe both asked for counts as the phone's.
            if phone_key {
                rc.out.phone_forced_keyframes += 1;
                rc.out.phone_forced_key_at.push(t);
            } else if rc.force_key {
                rc.out.forced_keyframes += 1;
                rc.out.forced_key_at.push(t);
            }
        }
        rc.force_key = false;
        rc.gop_pos = if key { 1 } else { rc.gop_pos + 1 };
        let gop_bytes = u64::from(rc.applied_kbps) * 1000 / 8 * gop / fps;
        let delta_mean = gop_bytes / (kf + gop - 1);
        let mean = if key { delta_mean * kf } else { delta_mean };
        let len = self.rng.between(mean * 8 / 10, mean * 12 / 10).max(1) as usize;
        let ft = if key {
            FrameType::VideoKey
        } else {
            FrameType::VideoDelta
        };
        self.send_frame(t, ft, len);
    }

    // ----- main loop -----

    pub(super) fn run(mut self) -> Outcome {
        let duration = self.sc.duration_us;
        let (fps, gop, kf) = (self.sc.video_fps, self.sc.gop_frames, self.sc.key_factor);
        let gop_bytes = self.sc.video_bps / 8 * gop / fps;
        let delta_mean = gop_bytes / (kf + gop - 1);
        if self.sc.hello {
            self.push(0, Kind::Hello);
        }
        self.push(0, Kind::Video(0));
        self.push(0, Kind::Audio(0));
        self.push(0, Kind::WakeServer);
        self.wake_server = Some(0);
        if self.rc.is_some() {
            self.push(0, Kind::RcTick);
        }
        let end = duration + self.sc.config.latency_us + 2_000_000;
        let mut last_t = 0;
        let mut same_t = 0u32;
        while let Some(ev) = self.queue.pop() {
            let t = ev.at;
            if t > end {
                break;
            }
            assert!(t >= last_t, "time went backwards");
            if t == last_t {
                same_t += 1;
                assert!(same_t < 100_000, "stuck at t = {t}");
            } else {
                same_t = 0;
                last_t = t;
            }
            match ev.kind {
                Kind::Video(n) if self.rc.is_some() => {
                    if t < duration {
                        self.rc_video_frame(t);
                        let next = (n + 1) * 1_000_000 / fps;
                        self.push(next, Kind::Video(n + 1));
                    }
                }
                Kind::Video(n) => {
                    if t < duration {
                        let key = n % gop == 0;
                        let mean = if key { delta_mean * kf } else { delta_mean };
                        let len = self.rng.between(mean * 8 / 10, mean * 12 / 10) as usize;
                        let ft = if key {
                            FrameType::VideoKey
                        } else {
                            FrameType::VideoDelta
                        };
                        self.send_frame(t, ft, len);
                        let next = (n + 1) * 1_000_000 / fps;
                        self.push(next, Kind::Video(n + 1));
                    }
                }
                Kind::Audio(n) => {
                    if t < duration {
                        let len = self.rng.between(AUDIO_BYTES - 30, AUDIO_BYTES + 30) as usize;
                        self.send_frame(t, FrameType::Audio, len);
                        let next = (n + 1) * AUDIO_FRAME_NUM / AUDIO_FRAME_DEN;
                        self.push(next, Kind::Audio(n + 1));
                    }
                }
                Kind::Hello => self.send_hello(t),
                Kind::ToServer(d) => self.server_rx(t, d),
                Kind::ToPhone(d) => self.phone_rx(t, d),
                Kind::WakeServer => {
                    if self.wake_server == Some(t) {
                        self.wake_server = None;
                        self.server_step(t);
                    }
                }
                Kind::WakePhone => {
                    if self.wake_phone == Some(t) {
                        self.wake_phone = None;
                        self.phone_step(t);
                    }
                }
                Kind::RcTick => self.rc_tick(t),
                Kind::AudioCopy(body) => self.fec_audio_copy(t, &body),
            }
        }
        self.out.sender = self.sender.stats();
        self.out.receiver = self.receiver.stats();
        let (b_sent, b_dropped) = self.up2.as_ref().map_or((0, 0), |b| (b.sent, b.dropped));
        self.out.up_sent = self.up.sent + b_sent;
        self.out.up_dropped = self.up.dropped + b_dropped;
        self.out.second_sent = b_sent;
        self.out.second_dropped = b_dropped;
        self.out.final_reorder_window_us = self.receiver.reorder_window_us();
        self.out.down_sent = self.down.sent;
        self.out.down_dropped = self.down.dropped;
        // SWIRL-281: no scenario without FEC set would have turned it on.
        // Not checked with an uplink queue (bottleneck, delay spikes): the
        // ingest ignores loss while its bitrate controller is congested,
        // and the plain simulation has no controller to say so.
        let queued = self.sc.up.bottleneck.is_some() || !self.sc.up.delay_spikes.is_empty();
        if self.sc.fec.is_none() && !queued {
            assert_eq!(
                self.out.fec.max_pct, 0,
                "{}: FEC would turn on",
                self.sc.name
            );
        }
        self.out.sender_srtt_us = self.sender.rtt().srtt_us();
        self.out.receiver_srtt_us = self.receiver.rtt().srtt_us();
        // offset = server_local - capture_ts = (SERVER_EPOCH + t_arr) -
        // (PHONE_EPOCH + t_cap + drift(t_cap)): remove the epochs and the
        // phone drift at the end of the run to get sim time.
        let off = self.receiver.clock().offset_us().unwrap_or(0);
        let drift = self.out.sent.last().map_or(0, |f| {
            f.capture_ts as i64 - PHONE_EPOCH_US as i64 - f.capture_sim_us as i64
        });
        self.out.final_offset_sim_us = off + PHONE_EPOCH_US as i64 + drift - SERVER_EPOCH_US as i64;
        let end = duration;
        let truth = self.phone_now(end).wrapping_sub(Self::server_now(end)) as i64;
        self.out.server_sync = self
            .receiver
            .clock_sync()
            .estimate(Self::server_now(end))
            .map(|e| (e.offset_us.wrapping_sub(truth), e.uncertainty_us));
        self.out.phone_sync = self
            .sender
            .clock_sync()
            .estimate(self.phone_now(end))
            .map(|e| (e.offset_us.wrapping_add(truth), e.uncertainty_us));
        if let Some(rc) = self.rc.take() {
            let mut out = rc.out;
            out.up_queue_drops = self.up.queue.drops;
            out.up_peak_queue_us = self.up.queue.peak_delay_us;
            out.up_queue_trace = std::mem::take(&mut self.up.queue.trace);
            self.out.rc = Some(out);
        }
        self.out
    }
}
