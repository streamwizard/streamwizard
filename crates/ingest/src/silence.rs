//! Silent AAC frames for audio gaps (architecture §5.3, SWIRL-97).
//!
//! When an audio frame is missing (lost or late in the jitter buffer, or
//! never sent), the output would have a hole of one AAC frame (21.3 ms at
//! 48 kHz). Players such as OBS close small holes by playing the next frame
//! early, which shifts audio ahead of video until they resync. Filling the
//! hole with silent frames keeps the audio timeline continuous.
//!
//! - **Detection: capture timestamps.** [`GapFiller`] remembers the capture
//!   time of the last audio frame that went out. When the next one is at
//!   least 1.5 frame durations later (half a frame of hole or more), the
//!   number of missing frames is the delta in frames, rounded to the
//!   nearest, minus one, and that many silent frames go in, one frame
//!   duration apart from the last real frame. Smaller irregularities are
//!   left alone (the phone keeps its timestamps sample-continuous; we don't
//!   fight its jitter). Rounding to the nearest frame keeps any leftover
//!   misalignment under half a frame.
//!
//!   The receiver's `Lost`/`Late` events are not used: `frame_seq` counts
//!   audio and video of a feed together, and frame numbers of which nothing
//!   arrived are reported without a type or a capture time, so they cannot
//!   say whether audio is missing or how much. Timestamps can, and they also
//!   cover frames the phone never sent and frames an output skipped.
//! - **Cap.** A hole of more than [`MAX_FILL_US`] (2 s) is not filled: that
//!   is an outage, which §6 handles (later). Timestamps that go backwards
//!   are not filled either.
//! - **Frames.** Only AAC-LC with 1 or 2 channels (any sampling rate: the
//!   frame does not depend on it); other configs get no filling.

use crate::media::{AAC_FRAME_SAMPLES, AudioSpecificConfig};

/// A silent AAC-LC raw access unit, mono: `single_channel_element` (tag 0),
/// `global_gain` 160, `ics_info` with ONLY_LONG_SEQUENCE, KBD window and
/// `max_sfb` 0 (so no section, scale factor or spectral data), no pulse,
/// TNS or gain control data, `ID_END`, byte aligned. The common minimal
/// silent LC frame; decodes to 1024 zero samples.
pub const SILENT_LC_MONO: &[u8] = &[0x01, 0x40, 0x20, 0x07];

/// A silent AAC-LC raw access unit, stereo: `channel_pair_element` (tag 0)
/// with `common_window` 1, the shared `ics_info` as in [`SILENT_LC_MONO`],
/// `ms_mask_present` 0, then for each channel `global_gain` 160 and no
/// pulse, TNS or gain control data, `ID_END`, byte aligned. Decodes to 1024
/// zero samples per channel.
pub const SILENT_LC_STEREO: &[u8] = &[0x21, 0x10, 0x05, 0x00, 0xa0, 0x1c];

/// Largest hole that is filled with silence.
pub const MAX_FILL_US: u64 = 2_000_000;

const AUDIO_OBJECT_TYPE_LC: u8 = 2;

/// The silent frame for `asc`, or `None` if there is none (not AAC-LC, or
/// more than 2 channels).
pub fn silent_frame(asc: AudioSpecificConfig) -> Option<&'static [u8]> {
    match (asc.object_type, asc.channel_config) {
        (AUDIO_OBJECT_TYPE_LC, 1) => Some(SILENT_LC_MONO),
        (AUDIO_OBJECT_TYPE_LC, 2) => Some(SILENT_LC_STEREO),
        _ => None,
    }
}

const US_PER_S: u128 = 1_000_000;

/// Duration of `frames` AAC frames at `sample_rate`, in µs, rounded.
pub fn frames_us(frames: u64, sample_rate: u32) -> u64 {
    let rate = u128::from(sample_rate.max(1));
    let num = u128::from(frames) * u128::from(AAC_FRAME_SAMPLES) * US_PER_S;
    ((num + rate / 2) / rate) as u64
}

/// What lies between two consecutive audio frames.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gap {
    /// Less than half a frame of hole (or none, or backwards).
    None,
    /// This many frames are missing.
    Fill(u32),
    /// This many frames are missing, more than [`MAX_FILL_US`].
    TooLong(u64),
}

/// Missing frames between an audio frame captured at `last_us` and the
/// next one at `next_us` (see the module docs).
pub fn detect(last_us: u64, next_us: u64, sample_rate: u32) -> Gap {
    let Some(delta) = next_us.checked_sub(last_us) else {
        return Gap::None;
    };
    let rate = u128::from(sample_rate.max(1));
    let frame = u128::from(AAC_FRAME_SAMPLES) * US_PER_S; // µs·Hz of one frame
    // The delta in frames, rounded half up.
    let slots = (u128::from(delta) * rate + frame / 2) / frame;
    let missing = slots.saturating_sub(1);
    if missing == 0 {
        Gap::None
    } else if missing * frame > u128::from(MAX_FILL_US) * rate {
        Gap::TooLong(u64::try_from(missing).unwrap_or(u64::MAX))
    } else {
        // At most 2 s worth of frames: fits a u32 at any rate.
        Gap::Fill(missing as u32)
    }
}

/// Silent frames to put before an audio frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fill {
    /// The silent raw access unit for the config.
    pub frame: &'static [u8],
    pub count: u32,
    after_us: u64,
    sample_rate: u32,
}

impl Fill {
    /// Capture times of the silent frames: one frame duration apart from
    /// the last real frame on.
    pub fn timestamps(&self) -> impl Iterator<Item = u64> + use<> {
        let (after, rate) = (self.after_us, self.sample_rate);
        (1..=u64::from(self.count)).map(move |k| after + frames_us(k, rate))
    }
}

/// What [`GapFiller::next`] found before an audio frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Nothing to insert.
    Continuous,
    /// Insert these silent frames first.
    Fill(Fill),
    /// A hole too long to fill; `missing` frames are not replaced.
    TooLong { missing: u64, hole_us: u64 },
    /// A hole in a config without a silent frame. `first` is true the
    /// first time (log it once).
    Unsupported { first: bool },
}

/// Counters of one [`GapFiller`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FillStats {
    /// Silent frames inserted.
    pub frames: u64,
    /// Holes filled.
    pub gaps: u64,
    /// Holes not filled: too long, or no silent frame for the config.
    pub unfilled: u64,
}

/// Gap detection for one audio stream. See the module docs.
#[derive(Debug, Default)]
pub struct GapFiller {
    /// Config and capture time of the last frame that went out.
    last: Option<(AudioSpecificConfig, u64)>,
    unsupported_seen: bool,
    stats: FillStats,
}

impl GapFiller {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn stats(&self) -> FillStats {
        self.stats
    }

    /// Forget the last frame (the stream restarts): the next frame fills
    /// nothing.
    pub fn reset(&mut self) {
        self.last = None;
    }

    /// Call for each real audio frame that goes out, in order, before
    /// writing it: returns what to insert before it and records it as the
    /// last frame. A config change restarts the detection.
    pub fn next(&mut self, asc: AudioSpecificConfig, capture_us: u64) -> Outcome {
        let last = match self.last {
            Some((c, t)) if c == asc => t,
            _ => {
                self.last = Some((asc, capture_us));
                return Outcome::Continuous;
            }
        };
        if capture_us <= last {
            // Backwards: keep the newest time, unless the timeline jumped
            // back for good.
            if last - capture_us > MAX_FILL_US {
                self.last = Some((asc, capture_us));
            }
            return Outcome::Continuous;
        }
        self.last = Some((asc, capture_us));
        let rate = asc.sample_rate();
        match detect(last, capture_us, rate) {
            Gap::None => Outcome::Continuous,
            Gap::TooLong(missing) => {
                self.stats.unfilled += 1;
                Outcome::TooLong {
                    missing,
                    hole_us: capture_us - last - frames_us(1, rate),
                }
            }
            Gap::Fill(count) => match silent_frame(asc) {
                Some(frame) => {
                    self.stats.gaps += 1;
                    self.stats.frames += u64::from(count);
                    Outcome::Fill(Fill {
                        frame,
                        count,
                        after_us: last,
                        sample_rate: rate,
                    })
                }
                None => {
                    self.stats.unfilled += 1;
                    let first = !self.unsupported_seen;
                    self.unsupported_seen = true;
                    Outcome::Unsupported { first }
                }
            },
        }
    }
}

// ---------------------------------------------------------------------------
// The sample-continuous audio timeline

/// Largest insert of silent frames for one real frame (a backstop: a
/// timeline more than 2 s off is re-anchored instead).
pub const MAX_DRIFT_INSERT: u32 = 1024;

/// A timeline further than this from its reference (2 s) is re-anchored
/// instead of corrected frame by frame.
pub const RESYNC_US: u64 = 2_000_000;

/// A sample-continuous audio timeline, held to a reference clock with
/// whole AAC frames: the SWIRL-145 recipe of the MPEG-TS output on the
/// release clock (`ts`, architecture §5.2), and of the SRT plugin feed's
/// audio stamps (`srt_feed`, SWIRL-165).
///
/// Times are in units of `hz` per second (90 kHz PTS ticks, or µs). The
/// time of a frame is the anchor plus the samples of the frames before it
/// on the timeline, from the cumulative count so it never drifts by
/// rounding. Before each real frame, [`Self::hold`] compares the timeline
/// with the frame's reference time: more than 0.75 frame ahead leaves the
/// frame out, more than 0.75 frame behind inserts silent frames before
/// it, more than 2 s off re-anchors. So the timeline stays within ±0.75
/// frame (16 ms at 48 kHz) of the reference while staying
/// sample-continuous, as OBS's audio smoothing wants (it replaces audio
/// timestamps within 70 ms of the expected one).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AudioTimeline {
    asc: AudioSpecificConfig,
    hz: u64,
    /// Time of the anchor frame.
    anchor: u64,
    /// Samples on the timeline since the anchor.
    samples: u64,
}

/// Where a real audio frame stands against its reference time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hold {
    /// More than 2 s off: re-anchor the timeline to the frame.
    Resync,
    /// More than 0.75 frame ahead: one frame fewer goes out.
    Ahead,
    /// Insert this many silent frames before it (0: on track).
    Behind(u32),
}

impl AudioTimeline {
    /// A timeline whose next frame is at `anchor` (units of `hz`).
    pub fn new(asc: AudioSpecificConfig, hz: u64, anchor: u64) -> Self {
        Self {
            asc,
            hz,
            anchor,
            samples: 0,
        }
    }

    pub fn asc(&self) -> AudioSpecificConfig {
        self.asc
    }

    fn rate(&self) -> u32 {
        self.asc.sample_rate().max(1)
    }

    /// Time of the frame `frames` frames after the next one.
    pub fn time_after(&self, frames: u32) -> u64 {
        let n = u128::from(self.samples) + u128::from(frames) * u128::from(AAC_FRAME_SAMPLES);
        self.anchor + (n * u128::from(self.hz) / u128::from(self.rate())) as u64
    }

    /// Time of the next frame; advances the timeline by one frame.
    pub fn advance(&mut self) -> u64 {
        let t = self.time_after(0);
        self.samples += u64::from(AAC_FRAME_SAMPLES);
        t
    }

    /// Whether `e` (units of `hz`) is more than 0.75 frame.
    fn beyond_three_quarters(&self, e: i64) -> bool {
        // e > 0.75 · 1024 · hz / rate
        i128::from(e) * 4 * i128::from(self.rate())
            > 3 * i128::from(AAC_FRAME_SAMPLES) * i128::from(self.hz)
    }

    /// Where a real frame with reference time `target` stands when `skip`
    /// frames (a hole fill) go before it anyway.
    pub fn hold(&self, target: u64, skip: u32) -> Hold {
        let e = |n: u32| self.time_after(n) as i64 - target as i64;
        if e(skip).unsigned_abs() > RESYNC_US * self.hz / 1_000_000 {
            return Hold::Resync;
        }
        if self.beyond_three_quarters(e(skip)) {
            return Hold::Ahead;
        }
        let mut insert = 0;
        while self.beyond_three_quarters(-e(skip + insert)) && insert < MAX_DRIFT_INSERT {
            insert += 1;
        }
        Hold::Behind(insert)
    }
}

#[cfg(test)]
mod tests;
