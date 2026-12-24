use super::*;

impl Core {
    /// Hands a frame to the uplink's pacer queue; it stays on the queue
    /// gauges until it starts sending or is dropped.
    pub(super) fn on_frame(&mut self, f: QueuedFrame) {
        let len = f.data.len();
        if self
            .uplink
            .queue_frame(
                self.feed_id,
                f.frame_type,
                f.capture_ts,
                f.data,
                f.queued_us,
            )
            .is_err()
        {
            // Checked in `send_frame`; cannot happen.
            let r = Ordering::Relaxed;
            self.shared.queued_frames.fetch_sub(1, r);
            self.shared.queued_bytes.fetch_sub(len, r);
            self.shared.rejected.fetch_add(1, r);
        }
        self.take_dropped();
    }

    /// Accounts for frames the uplink dropped before they started.
    pub(super) fn take_dropped(&mut self) {
        let r = Ordering::Relaxed;
        while let Some(d) = self.uplink.poll_dropped() {
            self.shared.queued_frames.fetch_sub(1, r);
            self.shared.queued_bytes.fetch_sub(d.len, r);
            self.trace_uplink_drop(&d);
            match d.reason {
                // Stalled: only with a `StallConfig` option (SWIRL-208).
                DropReason::Stale | DropReason::Stalled => self.c.frames_dropped_pacer += 1,
                DropReason::Gated => {
                    self.shared.dropped_gated.fetch_add(1, r);
                }
            }
            if d.needs_keyframe {
                self.shared.video_dropped();
            }
        }
        if self.uplink.take_keyframe_wanted() {
            self.shared.video_dropped();
        }
    }

    pub(super) fn trace_uplink_drop(&self, d: &DroppedFrame) {
        let why = match d.reason {
            DropReason::Stale | DropReason::Stalled => Dropped::Stale,
            DropReason::Gated => Dropped::PacerGated,
        };
        self.trace_dropped(d.frame_type, d.capture_ts, d.len, why);
    }

    /// The frame trace's `start` and `sent` lines for a first-send `DATA`
    /// datagram that went through [`Self::send_all`].
    /// A fragment counts as filtered (or failed) only when every copy of
    /// it was; `links` counts every copy by link.
    pub(super) fn trace_fragment(
        &mut self,
        m: &FrameMark,
        sent: Sent,
        link_id: u8,
        duplicate: bool,
        last_copy: bool,
    ) {
        if m.first && !duplicate {
            self.frame_filtered = 0;
            self.frame_failed = 0;
            self.frame_links = TraceLinks::default();
        }
        if !duplicate {
            self.frag_ok = false;
            self.frag_failed = false;
        }
        match sent {
            Sent::Ok => self.frag_ok = true,
            Sent::Filtered => {}
            Sent::Failed => self.frag_failed = true,
        }
        self.frame_links.add(link_id);
        if last_copy && !self.frag_ok {
            if self.frag_failed {
                self.frame_failed = self.frame_failed.saturating_add(1);
            } else {
                self.frame_filtered = self.frame_filtered.saturating_add(1);
            }
        }
        let now = self.now();
        let wait_us = now.saturating_sub(m.queued_us);
        let base = |ev| Rec {
            t_us: now,
            frame_type: m.frame_type,
            capture_ts: m.capture_ts,
            size: trace_size(m.len),
            ev,
        };
        if m.first && !duplicate {
            let pacer_frames = u32::try_from(self.uplink.waiting_frames()).unwrap_or(u32::MAX);
            self.trace(base(Ev::Start {
                frame_seq: m.frame_seq,
                seq: m.first_seq,
                frags: m.frag_count,
                wait_us,
                pacer_frames,
            }));
        }
        if m.last && last_copy {
            self.trace(base(Ev::Sent {
                frame_seq: m.frame_seq,
                frags: m.frag_count,
                wait_us,
                filtered: self.frame_filtered,
                failed: self.frame_failed,
                links: (self.links.len() > 1).then_some(self.frame_links),
            }));
        }
    }

    /// Sends every `DATA` datagram the pacer allows now, a bucket (or
    /// [`batch_io::MAX_BATCH`]) per syscall batch ([`Self::send_all`]).
    pub(super) fn pump(&mut self) -> Result<(), Fatal> {
        // At most a bucket per batch, held at most `MAX_HOLD_US` after its
        // first datagram was polled: datagrams wait in it while the rest are
        // sealed, so with slow sealing (a debug build) a batch would leave in
        // a tighter burst than the pacer allows.
        let p = self.uplink.pacing();
        let max = if p.enabled {
            (p.burst_packets.max(1) as usize).min(batch_io::MAX_BATCH)
        } else {
            batch_io::MAX_BATCH
        };
        let (mut outs, mut marks) = (Vec::new(), Vec::new());
        let mut first_us = 0;
        while !self.shared.stop.load(Ordering::Relaxed) {
            let now = self.now();
            if outs.is_empty() {
                first_us = now;
            } else if now.saturating_sub(first_us) >= batch_io::MAX_HOLD_US {
                self.send_marked(&mut outs, &mut marks);
                first_us = now;
            }
            let next = self.uplink.poll_send(now);
            self.take_dropped();
            let o = match next {
                Ok(Some(o)) => o,
                Ok(None) => break,
                Err(e) => {
                    // Sealed ones still go out.
                    self.send_marked(&mut outs, &mut marks);
                    return Err(e.into());
                }
            };
            if let Some(len) = o.frame_started {
                let r = Ordering::Relaxed;
                self.shared.queued_frames.fetch_sub(1, r);
                self.shared.queued_bytes.fetch_sub(len, r);
                self.c.frames_sent += 1;
                self.c.media_bytes_sent += len as u64;
            }
            if !o.retransmit {
                // Media goes out now: the fallback's "sending" clock runs
                // from the real sends, so frames the pacer dropped as stale
                // before they started count as nothing sent.
                self.bitrate.on_data_sent(now);
            }
            marks.push(o.frame.filter(|_| self.tracer.is_some()));
            outs.push(o);
            if outs.len() >= max {
                self.send_marked(&mut outs, &mut marks);
            }
        }
        self.send_marked(&mut outs, &mut marks);
        Ok(())
    }

    /// Sends `outs` and writes their frame trace lines (`marks`), in poll
    /// order, after the sends: the trace times are the real send times.
    fn send_marked(&mut self, outs: &mut Vec<Outgoing>, marks: &mut Vec<Option<FrameMark>>) {
        if outs.is_empty() {
            return;
        }
        let sent = self.send_all(outs);
        for ((o, mark), sent) in outs.drain(..).zip(marks.drain(..)).zip(sent) {
            if let Some(m) = mark {
                self.trace_fragment(&m, sent, o.link_id, o.duplicate, o.last_copy);
            }
        }
    }

    /// Sends everything in `self.out` (control datagrams).
    pub(super) fn flush(&mut self) {
        let out = std::mem::take(&mut self.out);
        self.send_all(&out);
    }

    /// Sends datagrams through the filter (in order), each link's in one
    /// batch (SWIRL-373); returns what happened to each.
    pub(super) fn send_all(&mut self, outs: &[Outgoing]) -> Vec<Sent> {
        let mut sent = vec![Sent::Failed; outs.len()];
        let mut go = Vec::with_capacity(outs.len());
        for (i, o) in outs.iter().enumerate() {
            let info = DatagramInfo {
                packet_type: o.packet_type,
                seq: o.seq,
                retransmit: o.retransmit,
                frame_index: o.frame_index,
                size: o.bytes.len(),
                link_id: o.link_id,
                duplicate: o.duplicate,
            };
            if let Some(filter) = &mut self.filter
                && !filter(&info)
            {
                self.c.datagrams_filtered += 1;
                sent[i] = Sent::Filtered;
            } else if self.links.iter().any(|l| l.id == o.link_id) {
                go.push(i);
            } else {
                self.c.send_errors += 1;
            }
        }
        let mut results = Vec::with_capacity(go.len());
        for li in 0..self.links.len() {
            let id = self.links[li].id;
            let idx: Vec<usize> = go
                .iter()
                .copied()
                .filter(|&i| outs[i].link_id == id)
                .collect();
            if idx.is_empty() {
                continue;
            }
            let bufs: Vec<&[u8]> = idx.iter().map(|&i| outs[i].bytes.as_slice()).collect();
            results.clear();
            let link = &self.links[li];
            let calls = match &mut self.net {
                None if self.full.as_mut().is_some_and(|f| f(id)) => {
                    results.extend(bufs.iter().map(|_| Err(io::ErrorKind::WouldBlock.into())));
                    0
                }
                None => batch_io::send_batch(&link.socket, link.remote, &bufs, &mut results),
                // The bad-connection test (SWIRL-493): taken like the kernel would.
                Some(net) => {
                    let now = (self.clock)();
                    for b in &bufs {
                        if !net.push(now, id, b) {
                            self.c.datagrams_filtered += 1;
                        }
                        results.push(Ok(()));
                    }
                    0
                }
            };
            self.links[li].send_syscalls += calls;
            self.c.send_syscalls += calls;
            for (&i, r) in idx.iter().zip(results.drain(..)) {
                let o = &outs[i];
                let link = &mut self.links[li];
                match r {
                    Ok(()) => {
                        link.datagrams += 1;
                        link.bytes += o.bytes.len() as u64;
                        self.c.datagrams_sent += 1;
                        if o.packet_type == PacketType::Data && !o.retransmit && !o.duplicate {
                            let payload = data_payload_len(o) as u64;
                            self.send_rate.add((self.clock)(), payload);
                        }
                        sent[i] = Sent::Ok;
                    }
                    Err(e) => {
                        link.send_errors += 1;
                        self.c.send_errors += 1;
                        if e.kind() == io::ErrorKind::WouldBlock {
                            self.uplink.on_refused(o, (self.clock)());
                        }
                    }
                }
            }
        }
        sent
    }
}
