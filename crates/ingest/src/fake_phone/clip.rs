use super::*;

// ---------------------------------------------------------------------------
// Media

/// One frame for the protocol, with its media time from stream start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaFrame {
    pub frame_type: FrameType,
    pub ts_us: u64,
    pub data: Vec<u8>,
}

#[derive(Debug, thiserror::Error)]
pub enum MediaError {
    #[error("video: no access units found")]
    NoVideo,
    #[error("video: the first access unit has no SPS/PPS")]
    NoParameterSets,
    #[error("video: frame rate must be positive")]
    BadFrameRate,
    #[error("audio: {0}")]
    Adts(#[from] media::AdtsError),
    #[error("audio: no frames found")]
    NoAudio,
}

/// Turns an H.264 Annex B stream (no B-frames) at `fps` and an ADTS
/// stream into frames in capture order (see the module docs). Either
/// input may be empty.
pub fn load_av(h264: &[u8], fps: f64, adts: &[u8]) -> Result<Vec<MediaFrame>, MediaError> {
    let video = if h264.is_empty() {
        Vec::new()
    } else {
        load_h264(h264, fps)?
    };
    let (asc, audio) = if adts.is_empty() {
        (None, Vec::new())
    } else {
        let (asc, frames) = load_adts(adts)?;
        (Some(asc), frames)
    };
    Ok(interleave(video, asc, audio))
}

pub(super) fn load_h264(stream: &[u8], fps: f64) -> Result<Vec<MediaFrame>, MediaError> {
    if !(fps.is_finite() && fps > 0.0) {
        return Err(MediaError::BadFrameRate);
    }
    let codec = VideoCodec::H264;
    let aus = media::access_units(codec, stream);
    if aus.is_empty() {
        return Err(MediaError::NoVideo);
    }
    let mut out = Vec::new();
    let mut params: Option<Vec<u8>> = None;
    for (i, au) in aus.iter().enumerate() {
        let ts_us = (i as f64 * 1_000_000.0 / fps).round() as u64;
        let in_band = media::parameter_sets(codec, au);
        if !in_band.is_empty() {
            params = Some(in_band);
        }
        let key = media::is_random_access(codec, au);
        if key {
            let p = params.as_ref().ok_or(MediaError::NoParameterSets)?;
            out.push(MediaFrame {
                frame_type: FrameType::VideoConfig,
                ts_us,
                data: p.clone(),
            });
        } else if params.is_none() {
            continue; // nothing decodable before the first keyframe
        }
        out.push(MediaFrame {
            frame_type: if key {
                FrameType::VideoKey
            } else {
                FrameType::VideoDelta
            },
            ts_us,
            data: au.to_vec(),
        });
    }
    Ok(out)
}

pub(super) fn load_adts(
    stream: &[u8],
) -> Result<(AudioSpecificConfig, Vec<MediaFrame>), MediaError> {
    let frames = media::adts_frames(stream)?;
    let first = frames.first().ok_or(MediaError::NoAudio)?;
    let asc = first.config;
    let rate = u64::from(asc.sample_rate());
    let out = frames
        .iter()
        .enumerate()
        .map(|(i, f)| MediaFrame {
            frame_type: FrameType::Audio,
            ts_us: i as u64 * u64::from(AAC_FRAME_SAMPLES) * 1_000_000 / rate,
            data: f.payload.to_vec(),
        })
        .collect();
    Ok((asc, out))
}

/// Merges video and audio by timestamp (video first on ties) and adds
/// `AUDIO_CONFIG` before the first audio frame and before every
/// `VIDEO_CONFIG`.
pub(super) fn interleave(
    video: Vec<MediaFrame>,
    asc: Option<AudioSpecificConfig>,
    audio: Vec<MediaFrame>,
) -> Vec<MediaFrame> {
    let audio_config = |ts_us| MediaFrame {
        frame_type: FrameType::AudioConfig,
        ts_us,
        data: asc.map(|a| a.to_bytes().to_vec()).unwrap_or_default(),
    };
    let mut out = Vec::with_capacity(video.len() + audio.len() + 64);
    let mut v = video.into_iter().peekable();
    let mut a = audio.into_iter().peekable();
    let mut audio_started = false;
    loop {
        let take_video = match (v.peek(), a.peek()) {
            (Some(vf), Some(af)) => vf.ts_us <= af.ts_us,
            (Some(_), None) => true,
            (None, Some(_)) => false,
            (None, None) => break,
        };
        if take_video {
            let f = v.next().expect("peeked");
            if f.frame_type == FrameType::VideoConfig && asc.is_some() {
                out.push(audio_config(f.ts_us));
                audio_started = true;
            }
            out.push(f);
        } else {
            let f = a.next().expect("peeked");
            if !audio_started {
                out.push(audio_config(f.ts_us));
                audio_started = true;
            }
            out.push(f);
        }
    }
    out
}

/// Repeats `frames` (from [`load_av`]) `times` times back to back, for
/// long local runs. The period is the video duration (video frames /
/// `fps`); audio frames that would run past it are dropped, so timestamps
/// stay monotonic across the seams (a few ms of audio gap at each). Every
/// repetition starts with the configs and a keyframe, like the input.
pub fn repeat_av(frames: &[MediaFrame], fps: f64, times: usize) -> Vec<MediaFrame> {
    let video = frames
        .iter()
        .filter(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
        .count();
    if times <= 1 || video == 0 || !(fps.is_finite() && fps > 0.0) {
        return frames.to_vec();
    }
    let period_us = (video as f64 * 1_000_000.0 / fps).round() as u64;
    let audio_frame_us = frames
        .iter()
        .find(|f| f.frame_type == FrameType::AudioConfig)
        .and_then(|f| AudioSpecificConfig::parse(&f.data))
        .map_or(0, |asc| {
            u64::from(AAC_FRAME_SAMPLES) * 1_000_000 / u64::from(asc.sample_rate())
        });
    let one: Vec<&MediaFrame> = frames
        .iter()
        .filter(|f| f.frame_type != FrameType::Audio || f.ts_us + audio_frame_us <= period_us)
        .collect();
    let mut out = Vec::with_capacity(one.len() * times);
    for i in 0..times as u64 {
        out.extend(one.iter().map(|f| MediaFrame {
            frame_type: f.frame_type,
            ts_us: f.ts_us + i * period_us,
            data: f.data.clone(),
        }));
    }
    out
}

/// Indexes (into `frames`) of every `n`-th audio frame, starting with the
/// `n`-th, for [`FakePhoneConfig::withhold_frames`]. Empty for `n` 0.
pub fn every_nth_audio(frames: &[MediaFrame], n: usize) -> BTreeSet<usize> {
    if n == 0 {
        return BTreeSet::new();
    }
    frames
        .iter()
        .enumerate()
        .filter(|(_, f)| f.frame_type == FrameType::Audio)
        .map(|(i, _)| i)
        .skip(n - 1)
        .step_by(n)
        .collect()
}

/// Adds a seeded timestamp jitter, uniform in `[-jitter_us, +jitter_us]`,
/// to every video frame (SWIRL-101: a phone's camera timestamps are not on
/// a perfect grid). The content stays at its frame-rate time: like a real
/// camera, only the stamp is off. Frames of one access unit (a keyframe
/// and its `VIDEO_CONFIG`) get the same jitter; the first video frame
/// none. `jitter_us` must be below half the frame interval, so video
/// stays in order; the frames are re-sorted by timestamp (stable: configs
/// stay in front of their keyframe).
pub fn jitter_video_ts(frames: &mut [MediaFrame], jitter_us: u64, seed: u64) {
    if jitter_us == 0 {
        return;
    }
    let mut rng = Rng(seed);
    let mut last: Option<(u64, i64)> = None;
    let mut first = true;
    for f in frames.iter_mut() {
        if !matches!(
            f.frame_type,
            FrameType::VideoConfig | FrameType::VideoKey | FrameType::VideoDelta
        ) {
            continue;
        }
        let shift = match last {
            Some((ts, shift)) if ts == f.ts_us => shift,
            _ if first => 0,
            _ => ((rng.unit() * 2.0 - 1.0) * jitter_us as f64).round() as i64,
        };
        first = false;
        last = Some((f.ts_us, shift));
        f.ts_us = f.ts_us.saturating_add_signed(shift);
    }
    frames.sort_by_key(|f| f.ts_us);
}

// ---------------------------------------------------------------------------
// Video gaps and audio mutes (SWIRL-161)

/// What [`run`] does with one frame of the clip besides sending it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Edit {
    Keep,
    /// Not sent: a video frame in a video gap (or after one, before the
    /// video restarts), or the `AUDIO_CONFIG` copy in front of such a
    /// `VIDEO_CONFIG`.
    Withhold,
    /// The first video frame after a gap: the video restarts here, as a new
    /// encoder in the app opens with CONFIG + keyframe. A `VIDEO_CONFIG` or
    /// keyframe of the clip goes out as it is; a delta frame (adaptive video
    /// only) becomes a keyframe with the config frames sent before it.
    Resume,
    /// An audio frame in a mute window: this silent AAC frame of the same
    /// format goes out instead, at the frame's own timestamp.
    Mute(&'static [u8]),
}

/// Whether `ts_us` (media time from the stream start) lies in one of the
/// `(start, length)` windows.
pub(super) fn in_windows(windows: &[(Duration, Duration)], ts_us: u64) -> bool {
    let t = Duration::from_micros(ts_us);
    windows.iter().any(|&(s, len)| t >= s && t < s + len)
}

/// The [`Edit`] of every frame of `frames` for the video gaps and audio
/// mutes, and how many audio frames in a mute window had no silent frame for
/// their config (sent unchanged).
///
/// Video frames (`VIDEO_CONFIG`, keyframes, deltas) whose timestamp lies in a
/// gap are withheld; timestamps stay the capture times, so the video has a
/// true hole of the gap's length. After a gap the video restarts like the
/// app's after a new encoder (camera switch to another id, watchdog restart:
/// CONFIG + keyframe, architecture §3.3, SWIRL-107/123). Without
/// `restart_anywhere` that is the clip's next `VIDEO_CONFIG` (every keyframe
/// has one in front, [`load_av`]), so frames up to it are withheld too: real
/// H.264 deltas cannot become keyframes. With it (adaptive video, whose
/// frames are synthetic) the first video frame after the gap restarts.
///
/// The `AUDIO_CONFIG` the clip puts in front of a withheld `VIDEO_CONFIG` is
/// withheld with it (the app's `AudioConfigRepeater` only adds one with a
/// video CONFIG), except the clip's first one, which starts the audio.
pub(super) fn plan_edits(
    frames: &[MediaFrame],
    video_gaps: &[(Duration, Duration)],
    mutes: &[(Duration, Duration)],
    restart_anywhere: bool,
) -> (Vec<Edit>, u64) {
    let mut edits = vec![Edit::Keep; frames.len()];
    let mut stopped = false;
    let mut asc = None;
    let mut unsupported = 0;
    for (i, f) in frames.iter().enumerate() {
        match f.frame_type {
            FrameType::VideoConfig | FrameType::VideoKey | FrameType::VideoDelta => {
                if in_windows(video_gaps, f.ts_us) {
                    stopped = true;
                    edits[i] = Edit::Withhold;
                } else if stopped {
                    let restarts = restart_anywhere
                        || matches!(f.frame_type, FrameType::VideoConfig | FrameType::VideoKey);
                    edits[i] = if restarts {
                        stopped = false;
                        Edit::Resume
                    } else {
                        Edit::Withhold
                    };
                }
            }
            FrameType::AudioConfig => asc = AudioSpecificConfig::parse(&f.data),
            FrameType::Audio if in_windows(mutes, f.ts_us) => {
                match asc.and_then(crate::silence::silent_frame) {
                    Some(silent) => edits[i] = Edit::Mute(silent),
                    None => unsupported += 1,
                }
            }
            _ => {}
        }
    }
    let first_audio_config = frames
        .iter()
        .position(|f| f.frame_type == FrameType::AudioConfig);
    for i in 0..frames.len().saturating_sub(1) {
        let (f, next) = (&frames[i], &frames[i + 1]);
        if f.frame_type == FrameType::AudioConfig
            && Some(i) != first_audio_config
            && next.frame_type == FrameType::VideoConfig
            && next.ts_us == f.ts_us
            && edits[i + 1] == Edit::Withhold
        {
            edits[i] = Edit::Withhold;
        }
    }
    (edits, unsupported)
}
