use super::*;

impl TsMuxer {
    /// Muxes a video frame; its PTS, or `None` if it was skipped.
    pub(super) fn mux_video(&mut self, frame: &Frame) -> Option<u64> {
        let codec = self.codec?;
        let data = frame.data.as_slice();
        if !media::starts_with_start_code(data) {
            if !self.warned {
                self.warned = true;
                warn!(
                    feed_id = self.feed_id,
                    "TS: video frame is not Annex B; skipped"
                );
            }
            return None;
        }
        let key = frame.frame_type == FrameType::VideoKey;
        let in_band = key && media::has_parameter_sets(codec, data);
        // `None`: release mode without a release time yet.
        let clock_us = self.clock_us(frame.capture_ts)?;
        if key {
            if !in_band && self.params.is_none() {
                return None;
            }
            if self.base_us.is_none() {
                self.base_us = Some(clock_us);
                info!(
                    feed_id = self.feed_id,
                    %codec,
                    timestamps = self.mode.as_str(),
                    "TS: stream starts at the first keyframe"
                );
            }
        } else if self.need_keyframe || self.base_us.is_none() {
            return None;
        }
        let mut pts = self.pts(clock_us)?;
        if let Some(shift) = self.source_shift {
            pts = pts.checked_add_signed(shift)?;
        }
        if self.mode == TimestampMode::Release {
            // Never decreasing (capture times out of order, a correction
            // step): one tick after the last.
            if let Some(last) = self.last_video_pts
                && pts <= last
            {
                pts = last + 1;
            }
            self.last_video_pts = Some(pts);
        } else if self.eos_pending
            && let Some(last) = self.last_video_out
            && pts <= last
        {
            // After skip frames, in capture mode too.
            pts = last + 1;
        }
        let params = if key && !in_band {
            self.params.clone()
        } else {
            None
        };
        if let Some(skip) = &mut self.skip {
            if let Some(p) = &params {
                skip.observe(p);
            }
            skip.observe(data);
        }
        let eos = key && std::mem::take(&mut self.eos_pending);
        let mut front = Vec::new();
        if eos && let Some(skip) = &self.skip {
            front.extend_from_slice(skip.end_of_sequence());
        }
        self.write_video_pes(pts, key, Some((&front, params.as_deref())), data);
        if key {
            self.need_keyframe = false;
            if let Some(run) = self.filling.take() {
                self.notes.push(FillNote::VideoEnded {
                    frames: run.frames,
                    ms: pts.saturating_sub(run.since) / 90,
                });
            }
        }
        if let Some(last) = self.last_real_video
            && let Some(d) = pts.checked_sub(last)
            && (900..=9_000).contains(&d)
        {
            // 10 to 100 fps.
            self.video_interval = d;
        }
        self.last_real_video = Some(pts);
        self.last_video_out = Some(pts);
        if self.video_hist.len() == GRID_FRAMES {
            self.video_hist.pop_front();
        }
        self.video_hist.push_back(pts);
        self.stats.video_frames += 1;
        Some(pts)
    }

    /// One video PES at `pts`: PSI before a keyframe or when due; then
    /// `front.0` (an end-of-sequence unit that ends the previous access
    /// unit), an access unit delimiter unless `data` starts with one, the
    /// parameter sets `front.1` and `data`; the PCR in its first packet.
    pub(super) fn write_video_pes(
        &mut self,
        pts: u64,
        key: bool,
        front: Option<(&[u8], Option<&[u8]>)>,
        data: &[u8],
    ) {
        let Some(codec) = self.codec else {
            return;
        };
        if key || self.psi_due(pts) {
            self.write_psi(pts);
        }
        let has_aud = media::nal_units(data)
            .next()
            .and_then(|n| n.first_byte())
            .is_some_and(|b| {
                codec.nal_type(b)
                    == match codec {
                        VideoCodec::H264 => media::H264_AUD,
                        VideoCodec::Hevc => media::HEVC_AUD,
                    }
            });
        let (eos, params) = front.unwrap_or((&[], None));
        self.pes.clear();
        pes_header(&mut self.pes, STREAM_ID_VIDEO, pts, None);
        self.pes.extend_from_slice(eos);
        if !has_aud {
            self.pes.extend_from_slice(match codec {
                VideoCodec::H264 => H264_AUD,
                VideoCodec::Hevc => HEVC_AUD,
            });
        }
        if let Some(p) = params {
            self.pes.extend_from_slice(p);
        }
        self.pes.extend_from_slice(data);
        let pcr = self.pcr_for(pts);
        let pes = std::mem::take(&mut self.pes);
        self.packetize(Pid::Video, &pes, Some(pcr), key);
        self.pes = pes;
    }

    pub(super) fn next_cc(&mut self, pid: Pid) -> u8 {
        let c = self.cc[pid as usize];
        self.cc[pid as usize] = (c + 1) & 0x0f;
        c
    }

    pub(super) fn header(&mut self, pid: Pid, pusi: bool, adaptation: bool, payload: bool) {
        let p = pid.value();
        let cc = if payload {
            self.next_cc(pid)
        } else {
            // No payload: the counter is not incremented (ISO 13818-1
            // 2.4.3.3), so the packet repeats the last value.
            self.cc[pid as usize].wrapping_sub(1) & 0x0f
        };
        let afc = match (adaptation, payload) {
            (false, true) => 0x10,
            (true, false) => 0x20,
            (true, true) => 0x30,
            (false, false) => unreachable!("a packet has an adaptation field or payload"),
        };
        self.out.extend_from_slice(&[
            0x47,
            (u8::from(pusi) << 6) | (p >> 8) as u8,
            (p & 0xff) as u8,
            afc | cc,
        ]);
    }

    /// Splits a PES into packets. The first one carries the PCR and the
    /// random access flag; the last one is filled up with adaptation-field
    /// stuffing.
    pub(super) fn packetize(
        &mut self,
        pid: Pid,
        pes: &[u8],
        pcr: Option<u64>,
        random_access: bool,
    ) {
        let mut pos = 0;
        let mut first = true;
        while pos < pes.len() {
            let rem = pes.len() - pos;
            let (pcr, rai) = if first {
                (pcr, random_access)
            } else {
                (None, false)
            };
            // Adaptation field body without stuffing: flags + PCR.
            let fields = if pcr.is_some() || rai {
                1 + if pcr.is_some() { 6 } else { 0 }
            } else {
                0
            };
            let af_min = if fields > 0 { 1 + fields } else { 0 };
            let space = 184 - af_min;
            let (take, stuffing) = if rem >= space {
                (space, 0)
            } else {
                (rem, space - rem)
            };
            let af_total = af_min + stuffing;
            self.header(pid, first, af_total > 0, true);
            if af_total > 0 {
                // adaptation_field_length counts the bytes after itself.
                self.out.push((af_total - 1) as u8);
                if af_total >= 2 {
                    let flags = (u8::from(rai) << 6) | (u8::from(pcr.is_some()) << 4);
                    self.out.push(flags);
                    if let Some(pcr) = pcr {
                        self.out.extend_from_slice(&pcr_bytes(pcr));
                    }
                    let fill = af_total - 1 - fields.max(1);
                    self.out.extend(std::iter::repeat_n(0xff, fill));
                }
            }
            self.out.extend_from_slice(&pes[pos..pos + take]);
            pos += take;
            first = false;
        }
    }

    /// An adaptation-field-only packet on the video PID carrying a PCR.
    pub(super) fn pcr_only(&mut self, pcr: u64) {
        self.header(Pid::Video, false, true, false);
        self.out.push(183);
        self.out.push(0x10);
        self.out.extend_from_slice(&pcr_bytes(pcr));
        self.out.extend(std::iter::repeat_n(0xff, 183 - 7));
    }

    pub(super) fn write_psi(&mut self, pts: u64) {
        let Some(video_type) = self.video_stream_type() else {
            return;
        };
        let streams = (video_type, self.audio.is_some());
        if self.pmt_streams.is_some_and(|s| s != streams) {
            self.pmt_version = (self.pmt_version + 1) & 0x1f;
        }
        self.pmt_streams = Some(streams);
        self.last_psi = Some(pts);
        self.stats.psi += 1;

        // PAT: one program.
        let mut pat = vec![0x00, 0, 0, 0x00, 0x01, 0xc1, 0x00, 0x00];
        pat.extend_from_slice(&PROGRAM_NUMBER.to_be_bytes());
        pat.extend_from_slice(&(0xe000 | PID_PMT).to_be_bytes());
        self.section(Pid::Pat, pat);

        // PMT: PCR on video, video then audio, no descriptors.
        let mut pmt = vec![0x02, 0, 0];
        pmt.extend_from_slice(&PROGRAM_NUMBER.to_be_bytes());
        pmt.push(0xc1 | (self.pmt_version << 1));
        pmt.extend_from_slice(&[0x00, 0x00]);
        pmt.extend_from_slice(&(0xe000 | PID_VIDEO).to_be_bytes());
        pmt.extend_from_slice(&[0xf0, 0x00]);
        pmt.push(video_type);
        pmt.extend_from_slice(&(0xe000 | PID_VIDEO).to_be_bytes());
        pmt.extend_from_slice(&[0xf0, 0x00]);
        if streams.1 {
            pmt.push(STREAM_TYPE_AAC_ADTS);
            pmt.extend_from_slice(&(0xe000 | PID_AUDIO).to_be_bytes());
            pmt.extend_from_slice(&[0xf0, 0x00]);
        }
        self.section(Pid::Pmt, pmt);
    }

    /// Fills in section_length and the CRC and writes the section as one
    /// packet (pointer_field 0, 0xFF filler).
    pub(super) fn section(&mut self, pid: Pid, mut s: Vec<u8>) {
        let len = s.len() - 3 + 4;
        s[1] = 0xb0 | ((len >> 8) as u8 & 0x0f);
        s[2] = (len & 0xff) as u8;
        let crc = crc32_mpeg2(&s);
        s.extend_from_slice(&crc.to_be_bytes());
        self.header(pid, true, false, true);
        self.out.push(0);
        self.out.extend_from_slice(&s);
        let used = 4 + 1 + s.len();
        self.out
            .extend(std::iter::repeat_n(0xff, TS_PACKET_LEN - used));
    }
}
