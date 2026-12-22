use super::*;

impl TsDemuxer {
    // ----- timestamps -----

    /// Unwraps `raw` and moves the program clock to it. A jump emits a
    /// discontinuity (the unwrapped time then goes on from the last one).
    pub(super) fn advance(&mut self, raw: u64, epoch: u32, out: &mut Vec<DemuxEvent>) -> u64 {
        let raw = raw & (TIMESTAMP_MODULO - 1);
        let next = match self.clock {
            None => UNWRAP_BASE,
            Some(c) => {
                let d = signed_diff(raw, c.raw);
                if epoch != c.epoch || d.unsigned_abs() > DISCONTINUITY_JUMP {
                    self.stats.discontinuities += 1;
                    out.push(DemuxEvent::Discontinuity);
                    c.unwrapped
                } else {
                    c.unwrapped.saturating_add_signed(d)
                }
            }
        };
        self.clock = Some(Clock {
            raw,
            unwrapped: next,
            epoch,
        });
        next
    }

    /// Unwraps `raw` against the program clock without moving it (a PTS
    /// next to its DTS).
    pub(super) fn relative(&self, raw: u64) -> u64 {
        match self.clock {
            None => UNWRAP_BASE,
            Some(c) => c
                .unwrapped
                .saturating_add_signed(signed_diff(raw & (TIMESTAMP_MODULO - 1), c.raw)),
        }
    }

    // ----- frames -----

    pub(super) fn emit(
        &mut self,
        frame_type: FrameType,
        capture_ts: u64,
        data: Vec<u8>,
        tag: i64,
        out: &mut Vec<DemuxEvent>,
    ) {
        self.emit_reordered(frame_type, capture_ts, 0, data, tag, out);
    }

    /// [`Self::emit`] of a video frame presented `pts_offset` µs after its
    /// decode time `capture_ts` (B-frames).
    pub(super) fn emit_reordered(
        &mut self,
        frame_type: FrameType,
        capture_ts: u64,
        pts_offset: u32,
        data: Vec<u8>,
        tag: i64,
        out: &mut Vec<DemuxEvent>,
    ) {
        let frame = Frame {
            pts_offset,
            feed_id: 0,
            frame_seq: self.frame_seq,
            capture_ts,
            frame_type,
            priority: sender::uplink::priority(frame_type),
            data,
        };
        self.frame_seq = self.frame_seq.wrapping_add(1);
        match frame_type {
            FrameType::VideoKey => {
                self.stats.keyframes += 1;
                self.stats.video_frames += 1;
            }
            FrameType::VideoDelta => self.stats.video_frames += 1,
            FrameType::VideoConfig => self.stats.video_configs += 1,
            FrameType::Audio => self.stats.audio_frames += 1,
            FrameType::AudioConfig => self.stats.audio_configs += 1,
        }
        out.push(DemuxEvent::Frame { frame, tag });
    }

    pub(super) fn params_bytes(&self) -> Vec<u8> {
        let mut sorted: Vec<&(u8, Vec<u8>)> = self.params.iter().collect();
        sorted.sort_by_key(|(t, _)| *t);
        sorted.iter().flat_map(|(_, b)| b.iter().copied()).collect()
    }

    /// Takes the in-band parameter sets of `au`: for each NAL type it
    /// carries, its units replace the stored ones. Both the units taken
    /// from one access unit and the store are capped (SWIRL-205).
    pub(super) fn update_params(&mut self, codec: VideoCodec, au: &[u8]) {
        let mut found: Vec<(u8, Vec<u8>)> = Vec::new();
        let mut types = 0u64; // one bit per NAL type (H.264 < 32, HEVC < 64)
        let mut bytes = 0;
        for n in media::nal_units(au) {
            let Some(b) = n.first_byte() else { continue };
            let t = codec.nal_type(b);
            if codec.is_parameter_set(t) {
                bytes += 4 + n.unit.len();
                if found.len() == MAX_PARAM_UNITS || bytes > MAX_PARAM_BYTES {
                    break;
                }
                // The span may carry trailing zeros; keep the unit with a
                // 4-byte start code.
                let mut v = vec![0, 0, 0, 1];
                v.extend_from_slice(n.unit);
                found.push((t, v));
                types |= 1 << (t & 63);
            }
        }
        if found.is_empty() {
            return;
        }
        self.params.retain(|(t, _)| types & (1 << (t & 63)) == 0);
        self.params.extend(found);
        // Old units of other types go first when the store is over the cap.
        // That can drop an SPS whose PPS stays: only a flooding sender's own
        // stream gets hurt.
        let mut total: usize = self.params.iter().map(|(_, v)| v.len()).sum();
        let mut drop = 0;
        while self.params.len() - drop > MAX_PARAM_UNITS || total > MAX_PARAM_BYTES {
            total -= self.params[drop].1.len();
            drop += 1;
        }
        self.params.drain(..drop);
    }

    pub(super) fn on_video(
        &mut self,
        data: &[u8],
        tag: i64,
        epoch: u32,
        out: &mut Vec<DemuxEvent>,
    ) {
        let Some(codec) = self.codec else {
            return;
        };
        let Some((Some(pts), dts, start)) = parse_pes(data) else {
            self.stats.video_dropped += 1;
            self.video_gap(out);
            return;
        };
        let payload = &data[start..];
        let Some(first) = media::nal_units(payload).next() else {
            self.stats.video_dropped += 1;
            self.video_gap(out);
            return;
        };
        let offset = first.span.as_ptr() as usize - payload.as_ptr() as usize;
        let au = &payload[offset..];
        let reordered =
            dts.is_some_and(|d| d & (TIMESTAMP_MODULO - 1) != pts & (TIMESTAMP_MODULO - 1));
        let decode = self.advance(dts.unwrap_or(pts), epoch, out);
        // SWIRL-174: `capture_ts` is the decode time, the PTS rides as its
        // offset, so frames in decode order have rising times.
        let capture_us = ticks_to_us(decode);
        let pts_us = if reordered {
            ticks_to_us(self.relative(pts))
        } else {
            capture_us
        };
        let Some(pts_offset) = pts_us
            .checked_sub(capture_us)
            .and_then(|o| u32::try_from(o).ok())
            .filter(|&o| o <= MAX_PTS_OFFSET_US)
            .filter(|&o| o == 0 || au.len() <= MAX_REORDERED_AU)
        else {
            // PTS before DTS, reordered by more than the wire allows, or
            // too big to fragment with the offset: a broken access unit.
            self.stats.video_dropped += 1;
            self.stats.reorder_dropped += 1;
            self.video_gap(out);
            return;
        };
        if reordered {
            self.stats.reordered_frames += 1;
            if !self.b_frames {
                self.b_frames = true;
                out.push(DemuxEvent::BFrames);
            }
        }
        self.update_params(codec, au);
        let key = is_keyframe(codec, au);
        if key {
            if self.params.is_empty() {
                self.stats.video_dropped += 1;
                return;
            }
            let params = self.params_bytes();
            self.emit(FrameType::VideoConfig, capture_us, params, tag, out);
            if let Some(asc) = self.asc {
                self.emit(
                    FrameType::AudioConfig,
                    capture_us,
                    asc.to_bytes().to_vec(),
                    tag,
                    out,
                );
                self.asc_sent = Some(asc);
            }
            self.emit_reordered(
                FrameType::VideoKey,
                capture_us,
                pts_offset,
                au.to_vec(),
                tag,
                out,
            );
            self.need_keyframe = false;
            if !self.started {
                self.started = true;
                for a in std::mem::take(&mut self.early_audio) {
                    if a.at >= pts_us {
                        self.emit_audio(a, out);
                    } else {
                        self.stats.audio_dropped += 1;
                    }
                }
            }
        } else if self.need_keyframe {
            self.stats.video_dropped += 1;
        } else {
            self.emit_reordered(
                FrameType::VideoDelta,
                capture_us,
                pts_offset,
                au.to_vec(),
                tag,
                out,
            );
        }
    }

    pub(super) fn on_audio(
        &mut self,
        data: &[u8],
        tag: i64,
        epoch: u32,
        out: &mut Vec<DemuxEvent>,
    ) {
        let Some((pts, _, start)) = parse_pes(data) else {
            self.adts.clear();
            return;
        };
        if self.adts.is_empty() {
            // Without a PTS the frames go on from the last one's time
            // (none yet: they are dropped).
            if let Some(p) = pts {
                let t = self.advance(p, epoch, out);
                self.adts_pts_us = Some(ticks_to_us(t));
            }
            self.adts_tag = tag;
        } else if let Some(p) = pts {
            // A frame split across PES packets: it keeps its own time;
            // the clock still moves.
            self.advance(p, epoch, out);
        }
        if self.adts.len() + data.len() - start > MAX_ADTS_BUFFER {
            self.adts.clear();
            return;
        }
        self.adts.extend_from_slice(&data[start..]);
        self.drain_adts(out);
    }

    /// One audio frame, after `AUDIO_CONFIG` if its config is not the one
    /// last sent.
    pub(super) fn emit_audio(&mut self, a: EarlyAudio, out: &mut Vec<DemuxEvent>) {
        if self.asc_sent != Some(a.asc) {
            self.emit(
                FrameType::AudioConfig,
                a.at,
                a.asc.to_bytes().to_vec(),
                a.tag,
                out,
            );
            self.asc_sent = Some(a.asc);
        }
        self.emit(FrameType::Audio, a.at, a.data, a.tag, out);
    }

    /// Takes the whole ADTS frames at the start of the buffer.
    pub(super) fn drain_adts(&mut self, out: &mut Vec<DemuxEvent>) {
        let buf = std::mem::take(&mut self.adts);
        let mut pos = 0;
        let mut resynced = false;
        while buf.len() - pos >= media::ADTS_HEADER_LEN {
            let h = &buf[pos..pos + media::ADTS_HEADER_LEN];
            if h[0] != 0xff || h[1] & 0xf6 != 0xf0 {
                if !resynced {
                    resynced = true;
                    self.stats.audio_dropped += 1;
                }
                pos += 1;
                continue;
            }
            let len = (usize::from(h[3] & 0x03) << 11)
                | (usize::from(h[4]) << 3)
                | usize::from(h[5] >> 5);
            let header_len = if h[1] & 0x01 == 1 { 7 } else { 9 };
            if len <= header_len {
                pos += 1;
                continue;
            }
            if buf.len() - pos < len {
                break;
            }
            let fields = AudioSpecificConfig {
                object_type: (h[2] >> 6) + 1,
                sampling_index: (h[2] >> 2) & 0x0f,
                channel_config: ((h[2] & 0x01) << 2) | (h[3] >> 6),
            };
            // `parse` rejects what ADTS cannot carry (reserved indexes).
            let config = AudioSpecificConfig::parse(&fields.to_bytes()).filter(|c| *c == fields);
            let raw_blocks = h[6] & 0x03;
            let frame = &buf[pos + header_len..pos + len];
            pos += len;
            let Some(asc) = config.filter(|_| raw_blocks == 0) else {
                self.stats.audio_dropped += 1;
                continue;
            };
            let at = self.adts_pts_us;
            if let Some(t) = at {
                self.adts_pts_us = Some(
                    t + u64::from(media::AAC_FRAME_SAMPLES) * 1_000_000
                        / u64::from(asc.sample_rate()),
                );
            }
            self.asc = Some(asc);
            let Some(at) = at else {
                self.stats.audio_dropped += 1;
                continue;
            };
            let a = EarlyAudio {
                at,
                asc,
                data: frame.to_vec(),
                tag: self.adts_tag,
            };
            if self.started {
                self.emit_audio(a, out);
            } else {
                if self.early_audio.len() == MAX_EARLY_AUDIO {
                    self.early_audio.pop_front();
                    self.stats.audio_dropped += 1;
                }
                self.early_audio.push_back(a);
            }
        }
        let mut buf = buf;
        buf.drain(..pos);
        self.adts = buf;
    }
}
