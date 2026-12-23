use super::*;

impl LinkDelay {
    pub(super) fn new(link_id: u8, queue_window_us: u64) -> Self {
        Self {
            link_id,
            base_buckets: VecDeque::new(),
            qmin: SlidingMin::new(queue_window_us),
            last_video_us: None,
            high_seq: None,
            first_send_us: None,
            first_send_gap_us: 0,
            jitter_us: 0.0,
            last_frame: None,
            sent: WindowSum::new(LINK_WINDOW_US),
            video: WindowSum::new(LINK_WINDOW_US),
            lost: WindowSum::new(LINK_WINDOW_US),
        }
    }

    /// A first send (an original or a copy) of `frame_seq` with delay
    /// `owd` arrived on this link: the jitter's input.
    pub(super) fn transit(&mut self, frame_seq: u32, owd: i64) {
        match self.last_frame {
            Some((f, _)) if f == frame_seq => return,
            Some((_, prev)) => {
                let d = (owd - prev).unsigned_abs() as f64;
                self.jitter_us += (d - self.jitter_us) / 16.0;
            }
            None => {}
        }
        self.last_frame = Some((frame_seq, owd));
    }

    /// A first send of `seq` arrived on this link (see `high_seq`).
    pub(super) fn first_send(&mut self, now: u64, seq: u32) {
        if self
            .high_seq
            .is_none_or(|h| (seq.wrapping_sub(h) as i32) > 0)
        {
            self.high_seq = Some(seq);
        }
        self.first_send_gap_us = self.first_send_us.map_or(0, |t| now.saturating_sub(t));
        self.first_send_us = Some(now);
    }

    pub(super) fn base(&self) -> Option<i64> {
        self.base_buckets.iter().map(|&(_, m)| m).min()
    }

    /// One delay sample: returns its excess over this link's base. It
    /// counts in the queue at most `cap`; `None`: not at all
    /// ([`Estimator::queue_cap`]).
    pub(super) fn sample(&mut self, now: u64, owd: i64, cap: Option<i64>) -> i64 {
        let sec = now / 1_000_000;
        match self.base_buckets.back_mut() {
            Some((s, m)) if *s == sec => *m = (*m).min(owd),
            _ => self.base_buckets.push_back((sec, owd)),
        }
        while self.base_buckets.len() > 30 {
            self.base_buckets.pop_front();
        }
        let excess = owd - self.base().expect("base");
        if let Some(cap) = cap {
            self.qmin.push(now, excess.min(cap));
        }
        excess
    }
}

impl Estimator {
    /// The default tuning with another queue window.
    pub fn new(queue_window_us: u64) -> Self {
        Self::with_tuning(&Tuning {
            queue_window_us,
            ..Tuning::default()
        })
    }

    /// An estimator with the windows and gaps of `tuning`.
    pub fn with_tuning(tuning: &Tuning) -> Self {
        Self {
            links: Vec::new(),
            queue_window_us: tuning.queue_window_us,
            last_excess_us: 0,
            video_queue_us: None,
            recv: WindowSum::new(RECV_WINDOW_US),
            anchor_short: WindowSum::new(tuning.anchor_short_us),
            anchor_long: WindowSum::new(tuning.anchor_long_us),
            offered: WindowSum::new(500_000),
            newest_capture: 0,
            max_seq: None,
            loss_buckets: VecDeque::new(),
            pending: VecDeque::new(),
            repaired: VecDeque::new(),
            frames: VecDeque::new(),
            disp_bytes: WindowSum::new(DISPERSION_WINDOW_US),
            disp_us: WindowSum::new(DISPERSION_WINDOW_US),
            last_key: None,
            last_data_us: None,
            data_packets: 0,
            last_stall: None,
            link_stall: None,
            delta_bytes: 0.0,
            several: false,
            stall_gap_us: tuning.stall_gap_us,
            outage_us: tuning.outage_us,
        }
    }

    pub(super) fn link(&mut self, link_id: u8) -> &mut LinkDelay {
        let i = match self.links.iter().position(|l| l.link_id == link_id) {
            Some(i) => i,
            None => {
                self.links
                    .push(LinkDelay::new(link_id, self.queue_window_us));
                self.links.len() - 1
            }
        };
        &mut self.links[i]
    }

    /// One authentic `DATA` packet (original, retransmit or duplicate) of
    /// a single-link session (link 0).
    pub fn on_data(&mut self, p: &DataPacket) {
        self.on_data_link(p, 0, false);
    }

    /// One authentic `DATA` packet that arrived on `link_id`. `duplicate`:
    /// the session already had this seq from another link (cross-link
    /// duplication, SWIRL-202). A duplicate only gives its link a delay
    /// sample (its baseline and queue); it does not count in the receive
    /// rates, the loss or the frame bursts, so duplicated audio and
    /// retransmits are not counted twice. A single-link session passes
    /// `false` for every packet, as before.
    ///
    /// A duplicate that is a first send (sealed before the newest seq, not
    /// a retransmit) counts in its link's video share, but does not make
    /// the link a video link for the session's queue (SWIRL-36): after a
    /// failover the moved-off link still delivers its backlog of old video,
    /// after the retransmits that went on every link, and that backlog's
    /// queue is not the stream's. The cost: a link queued past the reorder
    /// window that keeps getting video (a manual share too large for it)
    /// delivers only such late originals and its queue is not seen (§4.7
    /// "Two paths").
    pub fn on_data_link(&mut self, p: &DataPacket, link_id: u8, duplicate: bool) {
        let now = p.arrival_us;
        if duplicate {
            let owd = now as i64 - p.capture_ts as i64;
            // Sealed after the newest seq: a retransmit. The copies of one
            // packet are sealed one right after the other (§4.6), so a copy
            // of the newest seq itself is at most a few counters above it.
            let retransmit =
                self.max_seq
                    .is_some_and(|(m, c)| match p.seq.wrapping_sub(m) as i32 {
                        d if d < 0 => p.tx_counter > c,
                        0 => p.tx_counter > c + MAX_COPIES,
                        _ => false,
                    });
            let session_gap = self.last_data_us.map_or(0, |t| now.saturating_sub(t));
            let cap = self.queue_cap(p);
            let link = self.link(link_id);
            let excess = link.sample(now, owd, cap);
            if !retransmit {
                link.transit(p.frame_seq, owd);
                // A copy is a first send too: the link's seq order evidence.
                link.first_send(now, p.seq);
                // A first send whose retransmit came first was late, not
                // lost.
                if let Some(i) = self.repaired.iter().position(|&(s, _)| s == p.seq) {
                    self.repaired.remove(i);
                    let b = self.loss_bucket(now);
                    b.2 = b.2.saturating_sub(1);
                }
                self.note_link_stall(link_id, now, session_gap, excess);
                let link = self.link(link_id);
                if matches!(p.frame_type, FrameType::VideoKey | FrameType::VideoDelta) {
                    link.video.push(now, 1);
                }
            }
            if self.links.len() > 1 {
                self.several = true;
                self.confirm_lost(now);
            }
            return;
        }
        // Several links: loss is judged per link order (see the type docs).
        // A single-link session never has another link here.
        let several = self.links.iter().any(|l| l.link_id != link_id);
        self.several |= several;
        self.data_packets += 1;
        // A seq gap after an outage is not loss the sender caused.
        let after_outage = self.last_data_us.is_some_and(|t| now > t + self.outage_us);
        if after_outage {
            // The queue before the outage is no cap for the audio after it.
            self.video_queue_us = None;
        }
        let session_gap = self.last_data_us.map_or(0, |t| now.saturating_sub(t));
        if let Some(prev) = self.last_data_us
            && !after_outage
            && now > prev + self.stall_gap_us
        {
            self.last_stall = Some((now, now - prev));
        }
        self.last_data_us = Some(now);
        self.recv.push(now, p.wire_len as u64);
        self.anchor_short.push(now, p.wire_len as u64);
        self.anchor_long.push(now, p.wire_len as u64);
        // Behind the newest seq: a retransmit if sealed after it (a higher
        // counter), else an original that was reordered on the way.
        let behind = self
            .max_seq
            .filter(|&(m, _)| (p.seq.wrapping_sub(m) as i32) <= 0);
        let retransmit = behind.is_some_and(|(_, c)| p.tx_counter > c);
        let reordered = behind.is_some() && !retransmit;
        // Loss: originals missing at first sight (one link), or once every
        // active link passed them (several links).
        self.loss_bucket(now);
        if several {
            self.multi_link_loss(p, link_id, retransmit, reordered, after_outage);
        } else if reordered {
            // Counted missing when the gap was seen; it was not.
            let b = self.loss_buckets.back_mut().expect("bucket");
            b.2 = b.2.saturating_sub(1);
        } else if !retransmit {
            let advance = match self.max_seq {
                Some((m, _)) if !after_outage => u64::from(p.seq.wrapping_sub(m)),
                _ => 1,
            };
            let b = self.loss_buckets.back_mut().expect("bucket");
            b.1 += advance;
            b.2 += advance - 1;
            self.max_seq = Some((p.seq, p.tx_counter));
        }
        if retransmit {
            self.on_late_fragment(p);
            return;
        }
        // Delay, against this link's baseline.
        let owd = now as i64 - p.capture_ts as i64;
        let cap = self.queue_cap(p);
        let link = self.link(link_id);
        let excess = link.sample(now, owd, cap);
        link.transit(p.frame_seq, owd);
        link.sent.push(now, 1);
        if several {
            self.note_link_stall(link_id, now, session_gap, excess);
        }
        if matches!(p.frame_type, FrameType::VideoKey | FrameType::VideoDelta) {
            let link = self.link(link_id);
            link.last_video_us = Some(now);
            link.video.push(now, 1);
            // The session's queue (the largest of the video links), so audio
            // on another video link is not capped at this link's queue.
            self.video_queue_us = self.queue_us(now);
        }
        self.last_excess_us = excess;
        // Offered rate on the phone's clock. The window starts over on
        // another timeline, and when it is full (a capture time that stands
        // still never leaves it).
        if p.capture_ts.abs_diff(self.newest_capture) > CAPTURE_JUMP_US
            || self.offered.len() >= MAX_OFFERED
        {
            self.offered.clear();
            self.newest_capture = p.capture_ts;
        }
        self.newest_capture = self.newest_capture.max(p.capture_ts);
        self.offered.push(p.capture_ts, p.wire_len as u64);
        if reordered {
            self.on_late_fragment(p);
        } else {
            self.on_fragment(p);
        }
    }

    /// The most `p`'s excess delay counts in the queue (SWIRL-345). Audio
    /// that arrives [`VIDEO_GAP_US`] or more after the session's newest
    /// original video may have been held by the phone waiting for video
    /// (a camera flip): it counts at most the session's queue when that
    /// video arrived, so a standing queue stays seen (video gated after a
    /// drop) but the hold does not. Before any video, and after an outage
    /// until the first video: `None`, no queue sample (an audio-only
    /// session reads no queue and holds its target, harmless).
    pub(super) fn queue_cap(&self, p: &DataPacket) -> Option<i64> {
        let newest = self.links.iter().filter_map(|l| l.last_video_us).max();
        let audio = matches!(p.frame_type, FrameType::Audio | FrameType::AudioConfig);
        if audio && newest.is_none_or(|t| p.arrival_us >= t + VIDEO_GAP_US) {
            self.video_queue_us
        } else {
            Some(i64::MAX)
        }
    }

    /// Several links: a first send that ended a gap of at least the stall
    /// gap on a link that carried video before it, while the session kept
    /// receiving (a session gap is `last_stall`'s), is a stall of that
    /// link: its step (`excess`, at most the gap) is the controller's to
    /// discount, as for one link (SWIRL-36).
    pub(super) fn note_link_stall(&mut self, link_id: u8, now: u64, session_gap: u64, excess: i64) {
        let (gap_limit, recent) = (self.stall_gap_us, 2 * self.queue_window_us);
        let Some(l) = self.links.iter().find(|l| l.link_id == link_id) else {
            return;
        };
        let gap = l.first_send_gap_us;
        let carried_video = l.last_video_us.is_some_and(|t| t + gap + recent >= now);
        if gap >= gap_limit && session_gap < gap_limit && carried_video {
            self.link_stall = Some((now, excess.clamp(0, gap as i64)));
        }
    }

    /// The loss bucket of `now` (100 ms), the ones older than 1 s gone.
    pub(super) fn loss_bucket(&mut self, now: u64) -> &mut (u64, u64, u64) {
        let bucket = now / 100_000 * 100_000;
        if self
            .loss_buckets
            .back()
            .is_none_or(|&(b, _, _)| b != bucket)
        {
            self.loss_buckets.push_back((bucket, 0, 0));
        }
        while self
            .loss_buckets
            .front()
            .is_some_and(|&(b, _, _)| b + 1_000_000 <= now)
        {
            self.loss_buckets.pop_front();
        }
        self.loss_buckets.back_mut().expect("bucket")
    }

    /// Loss of a non-duplicate packet with several links (see the type
    /// docs).
    pub(super) fn multi_link_loss(
        &mut self,
        p: &DataPacket,
        link_id: u8,
        retransmit: bool,
        reordered: bool,
        after_outage: bool,
    ) {
        let now = p.arrival_us;
        if !retransmit {
            self.link(link_id).first_send(now, p.seq);
        }
        if after_outage {
            // A gap across an outage is not loss the sender caused.
            self.pending.clear();
        }
        if retransmit || reordered {
            match self.pending.iter().position(|&s| s == p.seq) {
                Some(i) => {
                    self.pending.remove(i);
                    // A retransmit repaired it: the first send was lost (or
                    // is late; see `repaired`).
                    if retransmit {
                        self.loss_bucket(now).2 += 1;
                        self.attribute_lost(now, 1);
                        while self
                            .repaired
                            .front()
                            .is_some_and(|&(_, t)| t + 4 * LINK_SILENT_US < now)
                            || self.repaired.len() >= MAX_PENDING
                        {
                            self.repaired.pop_front();
                        }
                        self.repaired.push_back((p.seq, now));
                    }
                }
                // Counted lost already, but it arrived after all.
                None if reordered => {
                    let b = self.loss_bucket(now);
                    b.2 = b.2.saturating_sub(1);
                }
                None => {}
            }
        } else {
            let advance = match self.max_seq {
                Some((m, _)) if !after_outage => p.seq.wrapping_sub(m),
                _ => 1,
            };
            let mut lost_now = 0;
            if let Some((m, _)) = self.max_seq.filter(|_| !after_outage) {
                // A gap longer than the pending list counts as lost at once.
                let gap = advance - 1;
                let keep = gap.min(MAX_PENDING as u32);
                lost_now = u64::from(gap - keep);
                for k in gap - keep + 1..=gap {
                    self.pending.push_back(m.wrapping_add(k));
                }
            }
            let b = self.loss_bucket(now);
            b.1 += u64::from(advance);
            b.2 += lost_now;
            self.attribute_lost(now, lost_now);
            self.max_seq = Some((p.seq, p.tx_counter));
        }
        self.confirm_lost(now);
    }

    /// Several links: the pending seqs every active link has passed are
    /// lost (see the type docs). At most [`MAX_PENDING`] stay pending; the
    /// oldest beyond that count as lost.
    pub(super) fn confirm_lost(&mut self, now: u64) {
        let active = LINK_SILENT_US;
        let mut passed: Option<u32> = None;
        for l in &self.links {
            if let (Some(h), Some(t)) = (l.high_seq, l.first_send_us)
                && t + active >= now
            {
                // The lowest high mark, in wrapping order.
                passed =
                    Some(passed.map_or(h, |p| if (h.wrapping_sub(p) as i32) < 0 { h } else { p }));
            }
        }
        let mut lost = 0u64;
        while let Some(&s) = self.pending.front() {
            let gone = passed.is_some_and(|h| (h.wrapping_sub(s) as i32) > 0)
                || self.pending.len() > MAX_PENDING;
            if !gone {
                break;
            }
            self.pending.pop_front();
            lost += 1;
        }
        if lost > 0 {
            self.loss_bucket(now).2 += lost;
            self.attribute_lost(now, lost);
        }
    }

    /// `n` first sends judged lost at `now`: they count on the only link
    /// that carried video in the last two queue windows, if there is one
    /// (see [`LinkEstimate::loss_permyriad`]).
    pub(super) fn attribute_lost(&mut self, now: u64, n: u64) {
        if n == 0 {
            return;
        }
        let recent = 2 * self.queue_window_us;
        let mut video = self
            .links
            .iter_mut()
            .filter(|l| l.last_video_us.is_some_and(|t| t + recent >= now));
        if let (Some(l), None) = (video.next(), video.next()) {
            l.lost.push(now, n);
        }
    }

    /// The per-link estimates of `link_id` ([`LinkEstimate`]); `None` for a
    /// link that never sent `DATA`.
    pub fn link_estimate(&mut self, link_id: u8, now: u64) -> Option<LinkEstimate> {
        let videos: Vec<u64> = self.links.iter_mut().map(|l| l.video.sum(now)).collect();
        let video_total: u64 = videos.iter().sum();
        let video_links = videos.iter().filter(|&&v| v > 0).count();
        let single = self.links.len() == 1;
        let session_loss = (self.loss() * 10_000.0).min(10_000.0) as u16;
        let l = self.links.iter_mut().find(|l| l.link_id == link_id)?;
        let video = l.video.sum(now);
        let loss = if single {
            Some(session_loss)
        } else if video > 0 && video_links == 1 {
            let lost = l.lost.sum(now);
            let carried = l.sent.sum(now) + lost;
            Some((lost * 10_000 / carried.max(1)).min(10_000) as u16)
        } else {
            None
        };
        Some(LinkEstimate {
            link_id,
            queue_us: l.qmin.get(now),
            jitter_us: l.jitter_us as u64,
            video_share_permille: (video * 1000 / video_total.max(1)) as u32,
            loss_permyriad: loss,
        })
    }
}
