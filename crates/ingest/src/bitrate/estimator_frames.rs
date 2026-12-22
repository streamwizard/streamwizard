use super::*;

impl Estimator {
    /// A retransmit or reordered fragment completes its frame but is no
    /// dispersion sample.
    pub(super) fn on_late_fragment(&mut self, p: &DataPacket) {
        let Some(f) = self
            .frames
            .iter_mut()
            .rev()
            .find(|f| f.frame_seq == p.frame_seq)
        else {
            return;
        };
        f.clean = false;
        f.got += 1;
        if self.several {
            f.wire_bytes += p.wire_len as u64;
        }
        if !f.done && f.got >= f.frag_count {
            f.done = true;
            if self.several && f.frame_type == FrameType::VideoDelta {
                let b = f.wire_bytes;
                self.note_delta(b);
            }
        }
    }

    /// A delta frame of `bytes` (datagram bytes) is complete.
    pub(super) fn note_delta(&mut self, bytes: u64) {
        let b = bytes as f64;
        self.delta_bytes = if self.delta_bytes == 0.0 {
            b
        } else {
            0.95 * self.delta_bytes + 0.05 * b
        };
    }

    pub(super) fn on_fragment(&mut self, p: &DataPacket) {
        let now = p.arrival_us;
        let new = self
            .frames
            .back()
            .is_none_or(|f| f.frame_seq != p.frame_seq);
        if new {
            // The previous frame's burst is over. With several links its
            // slower link's fragments may still come: counted when it
            // completes instead (with them).
            if let Some(prev) = self.frames.back()
                && prev.frame_type == FrameType::VideoDelta
                && prev.done
                && !self.several
            {
                let b = prev.wire_bytes;
                self.note_delta(b);
            }
            if p.frame_type == FrameType::VideoKey {
                let q = self.queue_us(now).unwrap_or(0);
                self.last_key = Some((now, u64::from(p.frag_count) * 1200, q));
            }
            self.frames.push_back(FrameTrack {
                frame_seq: p.frame_seq,
                frame_type: p.frame_type,
                frag_count: p.frag_count,
                got: 0,
                clean: p.frag_index == 0,
                next_frag: p.frag_index,
                wire_bytes: 0,
                first_len: p.wire_len as u64,
                first_arrival: now,
                last_arrival: now,
                done: false,
            });
            if self.frames.len() > 32 {
                self.frames.pop_front();
            }
        }
        let f = self.frames.back_mut().expect("frame");
        if p.frag_index != f.next_frag {
            f.clean = false;
        }
        f.next_frag = p.frag_index + 1;
        f.got += 1;
        f.wire_bytes += p.wire_len as u64;
        f.last_arrival = now;
        if !f.done && f.got >= f.frag_count {
            f.done = true;
            if f.clean && f.frag_count >= 3 && f.last_arrival > f.first_arrival {
                self.disp_bytes.push(now, f.wire_bytes - f.first_len);
                self.disp_us.push(now, f.last_arrival - f.first_arrival);
            }
            if self.several && f.frame_type == FrameType::VideoDelta {
                let b = f.wire_bytes;
                self.note_delta(b);
            }
        }
    }

    /// Queue estimate (minimum excess delay over the queue window), µs,
    /// without corrections. `None` when nothing arrived in the window.
    /// With several links: the largest queue of the links that carried
    /// original video in the last two queue windows, else the smallest of
    /// all (see [`Estimator`]).
    pub fn queue_us(&mut self, now: u64) -> Option<i64> {
        let recent = 2 * self.queue_window_us;
        let (mut video, mut all) = (None::<i64>, None::<i64>);
        for l in &mut self.links {
            let Some(q) = l.qmin.get(now) else {
                continue;
            };
            all = Some(all.map_or(q, |a| a.min(q)));
            if l.last_video_us.is_some_and(|t| t + recent >= now) {
                video = Some(video.map_or(q, |v| v.max(q)));
            }
        }
        video.or(all)
    }

    /// A `FEC_REPAIR` datagram (SWIRL-281): wire bytes in the receive
    /// rates (the target is the wire rate); no delay or loss sample.
    pub fn on_repair(&mut self, now: u64, wire_len: usize) {
        self.recv.push(now, wire_len as u64);
        self.anchor_short.push(now, wire_len as u64);
        self.anchor_long.push(now, wire_len as u64);
    }

    /// Receive rate over 500 ms, bit/s (all `DATA` datagrams).
    pub fn recv_bps(&mut self, now: u64) -> f64 {
        self.recv.per_s(now) * 8.0
    }

    /// Receive rate over the cut anchor's short and long windows
    /// ([`Tuning::anchor_short_us`], [`Tuning::anchor_long_us`]; 200 ms and
    /// 500 ms by default), bit/s.
    pub fn anchor_rates_bps(&mut self, now: u64) -> (f64, f64) {
        (
            self.anchor_short.per_s(now) * 8.0,
            self.anchor_long.per_s(now) * 8.0,
        )
    }

    /// Offered rate (original bytes per capture time, last 500 ms of
    /// capture time), bit/s.
    pub fn offered_bps(&mut self) -> f64 {
        let newest = self.newest_capture;
        self.offered.per_s(newest) * 8.0
    }

    /// Original loss over the last second, 0..=1.
    pub fn loss(&self) -> f64 {
        let (e, m) = self
            .loss_buckets
            .iter()
            .fold((0, 0), |(e, m), &(_, be, bm)| (e + be, m + bm));
        if e == 0 {
            0.0
        } else {
            (m as f64 / e as f64).min(1.0)
        }
    }

    /// Bottleneck rate from frame burst dispersion over 2 s, bit/s.
    pub fn dispersion_bps(&mut self, now: u64) -> Option<f64> {
        let us = self.disp_us.sum(now);
        let bytes = self.disp_bytes.sum(now);
        (us >= 5_000).then(|| bytes as f64 * 8.0 * 1e6 / us as f64)
    }

    /// Time since the last `DATA`, µs (`None`: none yet).
    pub fn silence_us(&self, now: u64) -> Option<u64> {
        self.last_data_us.map(|t| now.saturating_sub(t))
    }

    /// `DATA` packets seen.
    pub fn data_packets(&self) -> u64 {
        self.data_packets
    }

    /// The queue estimate when the newest keyframe began to arrive, while
    /// its allowance runs (1.5 s), µs. A keyframe adds to the queue it
    /// finds; it does not explain that queue (SWIRL-159).
    pub fn keyframe_floor_us(&self, now: u64) -> Option<i64> {
        self.last_key
            .filter(|&(at, _, _)| now <= at + 1_500_000)
            .map(|(_, _, q)| q)
    }

    /// Queue delay still expected from the newest keyframe's extra bytes
    /// (above a delta frame), µs: they add `extra / C` at the bottleneck and
    /// drain at `C − R` (C: bottleneck rate estimate, R: offered rate).
    /// Zero after 1.5 s.
    pub fn keyframe_backlog_us(&mut self, now: u64) -> i64 {
        let Some((at, bytes, _)) = self.last_key else {
            return 0;
        };
        if now > at + 1_500_000 {
            return 0;
        }
        let recv = self.recv_bps(now);
        let c = self
            .dispersion_bps(now)
            .map_or(recv, |d| d.min(3.0 * recv.max(1.0)))
            .max(200_000.0);
        let r = self.offered_bps();
        let extra = (bytes as f64 - self.delta_bytes).max(0.0) * 8.0;
        let backlog0 = extra / c * 1e6;
        let drain = (1.0 - r / c).max(0.05);
        (backlog0 - (now - at) as f64 * drain).max(0.0) as i64
    }
}
