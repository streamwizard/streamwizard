use super::*;

impl TsDemuxer {
    pub(super) fn packet(&mut self, p: &[u8; TS_PACKET_LEN], tag: i64, out: &mut Vec<DemuxEvent>) {
        self.stats.packets += 1;
        if p[0] != 0x47 {
            self.stats.bad_packets += 1;
            return;
        }
        let pusi = p[1] & 0x40 != 0;
        let pid = (u16::from(p[1] & 0x1f) << 8) | u16::from(p[2]);
        let kind = if Some(pid) == self.video.pid {
            Some(Kind::Video)
        } else if Some(pid) == self.audio.pid {
            Some(Kind::Audio)
        } else {
            None
        };
        if p[1] & 0x80 != 0 {
            // The PID itself may be wrong; only a match counts as loss.
            self.stats.transport_errors += 1;
            match kind {
                Some(Kind::Video) => {
                    self.video.pes.broken = true;
                    self.video_gap(out);
                }
                Some(Kind::Audio) => self.audio.pes.broken = true,
                None => {}
            }
            return;
        }
        let afc = (p[3] >> 4) & 0x03;
        let cc = p[3] & 0x0f;
        let mut pos = 4;
        let mut discontinuity = false;
        if afc & 0x02 != 0 {
            let len = usize::from(p[4]);
            if len > 0 {
                discontinuity = p[5] & 0x80 != 0;
            }
            pos = 5 + len;
            if pos > TS_PACKET_LEN {
                self.stats.bad_packets += 1;
                return;
            }
        }
        if discontinuity && self.pcr_pid == Some(pid) {
            self.epoch = self.epoch.wrapping_add(1);
        }
        if afc & 0x01 == 0 {
            return;
        }
        let payload = &p[pos..];
        // Any PID but video and null (CBR muxers pad inside a PES run).
        if Some(pid) != self.video.pid && pid != NULL_PID {
            self.video_followed = true;
        }
        if pid == 0 {
            let s = std::mem::take(&mut self.pat);
            self.pat = self.section(s, pusi, payload, out, Self::on_pat);
            return;
        }
        if Some(pid) == self.pmt_pid {
            let s = std::mem::take(&mut self.pmt);
            self.pmt = self.section(s, pusi, payload, out, Self::on_pmt);
            return;
        }
        let Some(kind) = kind else {
            return;
        };
        let lost = match self.es(kind).cc {
            Some(last) if !discontinuity => {
                if cc == last {
                    self.stats.duplicates += 1;
                    return;
                }
                cc != (last + 1) & 0x0f
            }
            _ => false,
        };
        self.es(kind).cc = Some(cc);
        if lost {
            self.stats.cc_errors += 1;
            self.es(kind).pes.broken = true;
            if kind == Kind::Video {
                self.video_gap(out);
            } else {
                self.adts.clear();
            }
        }
        if kind == Kind::Video {
            self.stats.video_packets += 1;
            // Its counter showed any video loss (`lost` above).
            (self.video_followed, self.video_unsure) = (false, false);
            if pusi {
                self.video_flushed = false;
            } else if self.video_flushed && !self.video.pes.active {
                // The flushed PES went on: it was cut.
                self.video_flushed = false;
                self.stats.video_cut += 1;
                self.video_gap(out);
            }
        }
        if pusi {
            self.finish(kind, out);
            let epoch = self.epoch;
            let pes = &mut self.es(kind).pes;
            pes.reset();
            pes.active = true;
            pes.tag = tag;
            pes.epoch = epoch;
        }
        let cap = match kind {
            Kind::Video => MAX_VIDEO_PES,
            Kind::Audio => MAX_AUDIO_PES,
        };
        let pes = &mut self.es(kind).pes;
        if !pes.active || pes.broken {
            return;
        }
        if pes.data.len() + payload.len() > cap {
            pes.broken = true;
            pes.data = Vec::new();
            self.stats.pes_overflows += 1;
            if kind == Kind::Video {
                self.video_gap(out);
            }
            return;
        }
        pes.data.extend_from_slice(payload);
        if pes.expected.is_none() && pes.data.len() >= 6 {
            let len = usize::from(u16::from_be_bytes([pes.data[4], pes.data[5]]));
            if len != 0 {
                pes.expected = Some(6 + len);
            }
        }
        if pes.expected.is_some_and(|e| pes.data.len() >= e) {
            self.finish(kind, out);
        }
    }

    pub(super) fn es(&mut self, kind: Kind) -> &mut Es {
        match kind {
            Kind::Video => &mut self.video,
            Kind::Audio => &mut self.audio,
        }
    }

    /// Ends the PES of `kind` (if any) and demuxes it if whole.
    pub(super) fn finish(&mut self, kind: Kind, out: &mut Vec<DemuxEvent>) {
        let pes = &mut self.es(kind).pes;
        if !pes.active {
            return;
        }
        let whole = !pes.broken && pes.expected.is_none_or(|e| pes.data.len() >= e);
        let mut data = std::mem::take(&mut pes.data);
        if let Some(e) = pes.expected {
            data.truncate(e);
        }
        let (tag, epoch) = (pes.tag, pes.epoch);
        pes.reset();
        if whole {
            match kind {
                Kind::Video => self.on_video(&data, tag, epoch, out),
                Kind::Audio => self.on_audio(&data, tag, epoch, out),
            }
        } else if kind == Kind::Video {
            self.stats.video_dropped += 1;
            self.video_gap(out);
        }
        // Keep the allocation for the next PES (bounded by the cap).
        let pes = &mut self.es(kind).pes;
        if data.capacity() <= MAX_VIDEO_PES {
            data.clear();
            pes.data = data;
        }
    }

    pub(super) fn video_gap(&mut self, out: &mut Vec<DemuxEvent>) {
        if !self.need_keyframe {
            self.need_keyframe = true;
            self.stats.video_gaps += 1;
            out.push(DemuxEvent::VideoGap);
        }
    }

    // ----- PSI -----

    pub(super) fn section(
        &mut self,
        mut s: Section,
        pusi: bool,
        payload: &[u8],
        out: &mut Vec<DemuxEvent>,
        handle: fn(&mut Self, &[u8], &mut Vec<DemuxEvent>),
    ) -> Section {
        let mut data = payload;
        if pusi {
            let Some((&pointer, rest)) = data.split_first() else {
                return Section::default();
            };
            let pointer = usize::from(pointer);
            if pointer > rest.len() {
                return Section::default();
            }
            if s.active {
                s.buf.extend_from_slice(&rest[..pointer]);
                self.sections(&mut s, out, handle);
            }
            s.buf.clear();
            s.active = true;
            data = &rest[pointer..];
        } else if !s.active {
            return s;
        }
        if s.buf.len() + data.len() > MAX_SECTION {
            return Section::default();
        }
        s.buf.extend_from_slice(data);
        self.sections(&mut s, out, handle);
        s
    }

    /// Handles the whole sections at the start of `s.buf`.
    pub(super) fn sections(
        &mut self,
        s: &mut Section,
        out: &mut Vec<DemuxEvent>,
        handle: fn(&mut Self, &[u8], &mut Vec<DemuxEvent>),
    ) {
        loop {
            if s.buf.first().is_none_or(|&b| b == 0xff) {
                // Stuffing: nothing more in this packet.
                s.buf.clear();
                s.active = false;
                return;
            }
            if s.buf.len() < 3 {
                return;
            }
            let len = 3 + ((usize::from(s.buf[1] & 0x0f) << 8) | usize::from(s.buf[2]));
            if s.buf.len() < len {
                return;
            }
            let section: Vec<u8> = s.buf.drain(..len).collect();
            if len >= 12 && crc32_mpeg2(&section) == 0 {
                handle(self, &section, out);
            }
        }
    }

    pub(super) fn on_pat(&mut self, s: &[u8], out: &mut Vec<DemuxEvent>) {
        // table_id 0, current_next_indicator set.
        if s[0] != 0x00 || s[5] & 0x01 == 0 {
            return;
        }
        let programs = &s[8..s.len() - 4];
        let entries = programs.as_chunks::<4>().0;
        let count = entries
            .iter()
            .filter(|e| u16::from_be_bytes([e[0], e[1]]) != 0)
            .count();
        let count = u8::try_from(count).unwrap_or(u8::MAX);
        if count != self.programs {
            self.programs = count;
            if let Some(p) = self.program.as_mut() {
                p.programs = count;
                out.push(DemuxEvent::Program(*p));
            }
        }
        let pmt = entries
            .iter()
            .find(|e| u16::from_be_bytes([e[0], e[1]]) != 0)
            .map(|e| (u16::from(e[2] & 0x1f) << 8) | u16::from(e[3]));
        if let Some(pid) = pmt
            && self.pmt_pid != Some(pid)
        {
            self.pmt_pid = Some(pid);
            self.pmt_version = None;
            self.pmt = Section::default();
        }
    }

    pub(super) fn on_pmt(&mut self, s: &[u8], out: &mut Vec<DemuxEvent>) {
        if s[0] != 0x02 || s[5] & 0x01 == 0 {
            return;
        }
        let version = (s[5] >> 1) & 0x1f;
        if self.pmt_version == Some(version) {
            return;
        }
        let end = s.len() - 4;
        let pcr_pid = (u16::from(s[8] & 0x1f) << 8) | u16::from(s[9]);
        let info_len = (usize::from(s[10] & 0x0f) << 8) | usize::from(s[11]);
        let mut pos = 12 + info_len;
        let mut video: Option<(u16, VideoCodec)> = None;
        let mut audio: Option<u16> = None;
        let mut unsupported_video = None;
        let mut unsupported_audio = None;
        let mut streams: Vec<(u8, u16)> = Vec::new();
        while pos + 5 <= end {
            let stream_type = s[pos];
            let pid = (u16::from(s[pos + 1] & 0x1f) << 8) | u16::from(s[pos + 2]);
            streams.push((stream_type, pid));
            let es_len = (usize::from(s[pos + 3] & 0x0f) << 8) | usize::from(s[pos + 4]);
            let descriptors = s.get(pos + 5..(pos + 5 + es_len).min(end)).unwrap_or(&[]);
            match stream_type {
                STREAM_TYPE_H264 if video.is_none() => video = Some((pid, VideoCodec::H264)),
                STREAM_TYPE_HEVC if video.is_none() => video = Some((pid, VideoCodec::Hevc)),
                STREAM_TYPE_AAC_ADTS if audio.is_none() => audio = Some(pid),
                t if OTHER_VIDEO_TYPES.contains(&t) => {
                    unsupported_video.get_or_insert(t);
                }
                t if OTHER_AUDIO_TYPES.contains(&t)
                    || (t == 0x06 && private_audio(descriptors)) =>
                {
                    unsupported_audio.get_or_insert(t);
                }
                _ => {}
            }
            pos += 5 + es_len;
        }
        self.pmt_version = Some(version);
        self.pcr_pid = Some(pcr_pid);
        let video_pid = video.map(|v| v.0);
        let codec = video.map(|v| v.1);
        if video_pid != self.video.pid || codec != self.codec {
            if self.video.pid.is_some() {
                self.video_gap(out);
            }
            self.video.reset(video_pid);
            if codec != self.codec {
                self.params.clear();
            }
            self.codec = codec;
        }
        if audio != self.audio.pid {
            self.audio.reset(audio);
            self.adts.clear();
        }
        let info = ProgramInfo {
            video: codec,
            unsupported_video: if codec.is_none() {
                unsupported_video
            } else {
                None
            },
            audio: audio.is_some(),
            unsupported_audio: if audio.is_none() {
                unsupported_audio
            } else {
                None
            },
            other_stream: streams
                .iter()
                .find(|(_, pid)| Some(*pid) != video_pid && Some(*pid) != audio)
                .map(|(t, _)| *t),
            programs: self.programs,
        };
        if self.program != Some(info) {
            self.program = Some(info);
            out.push(DemuxEvent::Program(info));
        }
    }
}
