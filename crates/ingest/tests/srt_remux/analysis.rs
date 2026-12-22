use super::*;

// ---------------------------------------------------------------------------
// Analysis of what the caller got

#[derive(Debug, Clone, Copy)]
pub(super) struct OutVideo {
    pub(super) pts_us: f64,
    pub(super) key: bool,
    /// The input frame's time, `None` for a skip frame.
    pub(super) input_us: Option<u64>,
    pub(super) id: Option<u32>,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct OutAudio {
    pub(super) pts_us: f64,
    /// The input frame's time, `None` for a silent frame of the muxer.
    pub(super) input_us: Option<u64>,
}

#[derive(Debug)]
pub(super) struct Report {
    pub(super) video: Vec<OutVideo>,
    pub(super) audio: Vec<OutAudio>,
    pub(super) cc_errors: usize,
    pub(super) pcr_max_gap_ms: f64,
    pub(super) pcr_backwards: usize,
    pub(super) video_max_step_ms: f64,
    pub(super) video_backwards: usize,
    pub(super) audio_step_errors: usize,
    pub(super) audio_max_step_ms: f64,
    /// (output time, audio offset − video offset), µs: the A/V relation of
    /// the output against the input's.
    pub(super) relation: Vec<(f64, f64)>,
    /// Real video frames after skip frames that are no keyframe.
    pub(super) resumed_without_key: usize,
    pub(super) skip_frames: usize,
}

fn unwrap33(raw: u64, last: &mut Option<u64>) -> u64 {
    let v = match *last {
        None => raw,
        Some(l) => {
            let d = (raw.wrapping_sub(l) & ((1 << 33) - 1)) as i64;
            let d = if d >= 1 << 32 { d - (1 << 33) } else { d };
            l.wrapping_add_signed(d)
        }
    };
    *last = Some(v);
    v
}

pub(super) fn analyze(bytes: &[u8], streams: &[Stream]) -> Report {
    let d: Demuxed = demux(bytes).expect("the caller's TS demuxes");
    let audio = streams[0].audio;
    let frame_us = audio.frame_us();
    // PCR.
    let (mut last, mut pcr_max_gap, mut pcr_backwards) = (None, 0.0f64, 0);
    let mut prev: Option<u64> = None;
    for &(_, base) in &d.pcrs {
        let v = unwrap33(base, &mut last);
        if let Some(p) = prev {
            if v < p {
                pcr_backwards += 1;
            }
            pcr_max_gap = pcr_max_gap.max(v.saturating_sub(p) as f64 / 90.0);
        }
        prev = Some(v);
    }
    // Video.
    let mut last = None;
    let video: Vec<OutVideo> = d
        .stream_pes(PID_VIDEO)
        .map(|p| {
            let pts = unwrap33(p.pts.unwrap(), &mut last);
            let id = read_id(&p.data);
            let input_us = id.and_then(|id| {
                streams.iter().find_map(|s| {
                    let i = id.checked_sub(s.vid_base)? as usize;
                    s.video_at.get(i).copied()
                })
            });
            OutVideo {
                pts_us: pts as f64 * 100.0 / 9.0,
                key: p.random_access,
                input_us,
                id,
            }
        })
        .collect();
    // Real video per sender: (output PTS, output − input time), µs.
    let per_sender: Vec<Vec<(f64, f64)>> = streams
        .iter()
        .map(|s| {
            video
                .iter()
                .filter(|v| {
                    v.id.is_some_and(|i| {
                        i >= s.vid_base && ((i - s.vid_base) as usize) < s.video_at.len()
                    })
                })
                .filter_map(|v| Some((v.pts_us, v.pts_us - v.input_us? as f64)))
                .collect()
        })
        .collect();
    // The same sender's real video frame nearest to `t` (within 1 s).
    let nearest = |si: usize, t: f64| -> Option<(f64, f64)> {
        let l = &per_sender[si];
        let i = l.partition_point(|v| v.0 < t);
        [i.checked_sub(1), Some(i)]
            .into_iter()
            .flatten()
            .filter_map(|j| l.get(j).copied())
            .min_by(|x, y| (x.0 - t).abs().total_cmp(&(y.0 - t).abs()))
            .filter(|v| (v.0 - t).abs() < 1e6)
    };
    // Audio: its id is the input frame number modulo the cycle; the one
    // meant is the one nearest to where the video's offset puts it.
    let mut last = None;
    let mut relation = Vec::new();
    let audio_out: Vec<OutAudio> = d
        .stream_pes(PID_AUDIO)
        .map(|p| {
            let pts = unwrap33(p.pts.unwrap(), &mut last) as f64 * 100.0 / 9.0;
            let raw = p.data.get(7..).unwrap_or_default();
            let input_us = audio.gain(raw).filter(|g| *g != FILL_GAIN).and_then(|g| {
                let (si, s) = streams
                    .iter()
                    .enumerate()
                    .find(|(_, s)| (s.id_base..s.id_base + s.id_cycle).contains(&g))?;
                let (_, voff) = nearest(si, pts)?;
                let want = f64::from(g - s.id_base);
                let cycle = f64::from(s.id_cycle);
                let est = (pts - voff) / frame_us;
                let k = ((est - want) / cycle).round() * cycle + want;
                if k < 0.0 || k >= s.audio_frames as f64 {
                    return None;
                }
                let input = (k * frame_us).round();
                // Against the video before or after it, whichever is on
                // the same offset: a step of the release offset (and the
                // content a catch-up leaves out) changes both streams'
                // output − input, and real video comes back only at a
                // keyframe after it.
                let l = &per_sender[si];
                let i = l.partition_point(|v| v.0 < pts);
                let rel = [i.checked_sub(1), Some(i)]
                    .into_iter()
                    .flatten()
                    .filter_map(|j| l.get(j))
                    .filter(|v| (v.0 - pts).abs() < 1.5e6)
                    .map(|v| (pts - input) - v.1)
                    .min_by(|x, y| x.abs().total_cmp(&y.abs()))?;
                relation.push((pts, rel));
                Some(input as u64)
            });
            OutAudio {
                pts_us: pts,
                input_us,
            }
        })
        .collect();
    let mut video_max_step = 0.0f64;
    let mut video_backwards = 0;
    for w in video.windows(2) {
        let s = w[1].pts_us - w[0].pts_us;
        video_max_step = video_max_step.max(s);
        if s <= 0.0 {
            video_backwards += 1;
        }
    }
    let (mut audio_step_errors, mut audio_max_step) = (0, 0.0f64);
    for w in audio_out.windows(2) {
        let s = w[1].pts_us - w[0].pts_us;
        audio_max_step = audio_max_step.max(s);
        if (s - frame_us).abs() > 12.0 {
            audio_step_errors += 1;
        }
    }
    let mut resumed_without_key = 0;
    let mut skip_frames = 0;
    // Skip frames after the last real frame: the output waits for a
    // reconnect of the sender (the drain), filling.
    let last_real = video.iter().rposition(|v| v.id.is_some()).unwrap_or(0);
    for w in video[..=last_real].windows(2) {
        if w[0].id.is_none() {
            skip_frames += 1;
            if w[1].id.is_some() && !w[1].key {
                resumed_without_key += 1;
            }
        }
    }
    Report {
        video,
        audio: audio_out,
        cc_errors: d.cc_errors,
        pcr_max_gap_ms: pcr_max_gap,
        pcr_backwards,
        video_max_step_ms: video_max_step / 1000.0,
        video_backwards,
        audio_step_errors,
        audio_max_step_ms: audio_max_step / 1000.0,
        relation,
        resumed_without_key,
        skip_frames,
    }
}

impl Report {
    /// The A/V relation in the output-time range (µs from the first video
    /// PTS): its median, or `None` without matched frames.
    pub(super) fn relation_in(&self, from_s: f64, to_s: f64) -> Option<f64> {
        let t0 = self.video.first()?.pts_us;
        let mut v: Vec<f64> = self
            .relation
            .iter()
            .filter(|(t, _)| (from_s * 1e6..to_s * 1e6).contains(&(t - t0)))
            .map(|r| r.1)
            .collect();
        v.sort_by(f64::total_cmp);
        v.get(v.len() / 2).copied()
    }

    pub(super) fn relation_max_abs(&self) -> f64 {
        self.relation.iter().map(|r| r.1.abs()).fold(0.0, f64::max)
    }

    pub(super) fn real_video(&self) -> usize {
        self.video.iter().filter(|v| v.id.is_some()).count()
    }

    pub(super) fn real_audio(&self) -> usize {
        self.audio.iter().filter(|a| a.input_us.is_some()).count()
    }

    pub(super) fn print(&self, label: &str) {
        eprintln!(
            "{label}: video {} PES ({} real, {} skip), audio {} PES ({} real), cc {}, PCR max gap {:.1} ms, back {}; video max step {:.1} ms, back {}; audio step errors {} (max {:.1} ms); relation max |{:.1}| ms over {} frames; resumed without keyframe {}",
            self.video.len(),
            self.real_video(),
            self.skip_frames,
            self.audio.len(),
            self.real_audio(),
            self.cc_errors,
            self.pcr_max_gap_ms,
            self.pcr_backwards,
            self.video_max_step_ms,
            self.video_backwards,
            self.audio_step_errors,
            self.audio_max_step_ms,
            self.relation_max_abs() / 1000.0,
            self.relation.len(),
            self.resumed_without_key,
        );
        let t0 = self.video.first().map_or(0.0, |v| v.pts_us);
        let off: Vec<String> = self
            .relation
            .iter()
            .filter(|r| r.1.abs() > 16_000.0)
            .take(12)
            .map(|(t, r)| format!("{:.2}s:{:.1}ms", (t - t0) / 1e6, r / 1000.0))
            .collect();
        if !off.is_empty() {
            eprintln!("{label}: relation over 16 ms at {off:?}");
        }
    }

    /// The rules every remuxed output keeps (SWIRL-185/186): counters,
    /// PCR, timestamps, keyframe returns.
    pub(super) fn assert_clean(&self, label: &str) {
        assert_eq!(self.cc_errors, 0, "{label}: continuity counters");
        assert_eq!(self.pcr_backwards, 0, "{label}: PCR backwards");
        assert!(
            self.pcr_max_gap_ms <= 40.1,
            "{label}: PCR gap {}",
            self.pcr_max_gap_ms
        );
        assert_eq!(self.video_backwards, 0, "{label}: video PTS backwards");
        assert!(
            self.video_max_step_ms < 150.0,
            "{label}: video PTS step {} ms",
            self.video_max_step_ms
        );
        assert_eq!(
            self.audio_step_errors, 0,
            "{label}: audio not sample-continuous"
        );
        assert_eq!(
            self.resumed_without_key, 0,
            "{label}: video back without a keyframe"
        );
        assert!(self.video[0].key, "{label}: starts at a keyframe");
    }
}
