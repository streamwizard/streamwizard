use super::*;

impl Conn {
    // ----- media -----

    pub(super) async fn on_media(&mut self, msg: MediaMsg) {
        if self.overflow.swap(false, Ordering::Relaxed) {
            // Frames were dropped for us: every slot restarts at a keyframe.
            for g in self.gates.values_mut() {
                g.close();
            }
        }
        match msg {
            MediaMsg::Gap { keys, slots } => {
                for slot in slots {
                    if self.subs.get(&slot).is_some_and(|k| keys.contains(k))
                        && let Some(g) = self.gates.get_mut(&slot)
                    {
                        g.close();
                    }
                }
            }
            MediaMsg::Frame {
                feed,
                keys,
                slots,
                frame,
                release_at,
                released,
                captured,
            } => {
                let capture_ts = self.now_us(release_at);
                let mapping = Mapping::new(
                    frame.capture_ts,
                    capture_ts,
                    captured.map(|c| self.signed_us(c.at)),
                );
                let now = Instant::now();
                let mut entries = Vec::new();
                let mut sends = Vec::with_capacity(slots.len());
                for slot in slots {
                    if !self
                        .subs
                        .get(&slot)
                        .is_some_and(|k| keys.contains(k) && self.allowed.contains(k))
                    {
                        continue;
                    }
                    let out = self.gates.entry(slot).or_default().push(feed, &frame);
                    if out.is_empty() {
                        inc(&self.stats.frames_gated);
                        continue;
                    }
                    match mapping {
                        Some(m) => {
                            entries.extend(self.clocks.before_frame(slot, feed, capture_ts, m, now))
                        }
                        // Not representable (clocks 292 000 years apart):
                        // send none, start over with the next frame.
                        None => self.clocks.remove(slot),
                    }
                    sends.push((slot, out));
                }
                // Every slot's mapping before its DATA.
                self.send_clock_map(&mut entries).await;
                for (slot, out) in sends {
                    for f in out {
                        self.send_frame(slot, &f, capture_ts, released).await;
                    }
                }
            }
        }
    }

    /// Sends `entries` as one or more `CLOCK_MAP`s (at most 40 each).
    pub(super) async fn send_clock_map(&mut self, entries: &mut [ClockMapEntry]) {
        for (payload, n) in clock_map::encode(entries) {
            let body = Body::Control(Control {
                command: CMD_CLOCK_MAP,
                payload: &payload,
            });
            if self.tx.send(body).await {
                inc(&self.stats.clock_maps_out);
                add(&self.stats.clock_map_entries_out, n as u64);
            }
        }
    }

    pub(super) async fn send_frame(
        &mut self,
        slot: u8,
        frame: &protocol::Frame,
        capture_ts: u64,
        released: Instant,
    ) {
        let seq_slot = self.frame_seq.entry(slot).or_insert(0);
        let frame_seq = *seq_slot;
        *seq_slot = seq_slot.wrapping_add(1);
        let info = FrameInfo {
            // An older plugin would drop a DATA with the field (SWIRL-174).
            pts_offset: if self.caps & CAP_PTS_OFFSET != 0 {
                frame.pts_offset
            } else {
                0
            },
            feed_id: slot,
            frame_seq,
            capture_ts,
            frame_type: frame.frame_type,
            priority: frame.priority,
        };
        let frags = match fragment(info, &frame.data, &mut self.next_seq) {
            Ok(f) => f,
            Err(e) => {
                inc(&self.stats.frames_invalid);
                debug!(plugin = %self.id, error = %e, "frame not sent");
                // A missing video frame breaks the pictures after it: the
                // slot waits for the next keyframe (the frame_seq gap tells
                // the plugin to ask for one). The demuxer keeps offset
                // frames within MAX_REORDERED_AU, so this is a safety net.
                if frame.frame_type.is_video()
                    && let Some(g) = self.gates.get_mut(&slot)
                {
                    g.close();
                }
                return;
            }
        };
        let mut first = true;
        for p in frags {
            let now = Instant::now();
            if self.tx.send(Body::Data(p)).await {
                inc(&self.stats.data_packets_out);
            }
            // Recorded even if the send failed: a NACK can still repair it.
            self.sender.on_data_sent(&p, self.now_us(now));
            if first {
                self.stats.note_forward(released, now);
                first = false;
            }
        }
        inc(&self.stats.frames_out);
    }
}
