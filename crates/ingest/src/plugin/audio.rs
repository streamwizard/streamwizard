//! The plugin feeds' audio stamps (architecture §5.3, SWIRL-165,
//! SWIRL-183, SWIRL-175).
//!
//! OBS looks at an audio frame's timestamp only when it is 70 ms or more off
//! its own sample-continuous chain (libobs `TS_SMOOTHING_THRESHOLD`), while
//! the plugin shows every picture by its stamp. So every change of the audio
//! timing under 70 ms becomes an A/V error in OBS: a phone clock off by
//! 80 ppm drifted A/V to +67 ms and then snapped back by 70 ms, and every
//! lost audio frame put the audio 21 ms early for good (SWIRL-175/183,
//! measured 2026-11-24).
//!
//! Two answers, by [`PluginAudioMode`] for phone sessions:
//!
//! **`release`** (the default, SWIRL-175): the plugin resamples its decoded
//! audio so that its output sample count follows the stamps, so the ingest
//! gives each real frame its **own scheduled release time** (the stamp
//! video gets) and corrects no drift: no frame is left out or inserted
//! for drift, and the sound has no 21 ms skips. Holes are still filled
//! (OBS would not see a lost frame either): found by capture time as below
//! ([`GapFiller`], from 1.5 frames up to [`silence::MAX_FILL_US`]), that
//! many silent frames go before the next real frame, stamped one frame
//! duration apart and ending one frame duration before it
//! ([`fill_stamps`]). A longer hole is not filled (`gaps_unfilled`); there
//! is no timeline, so nothing re-anchors and `resyncs` stays 0. Audio
//! before the first `AUDIO_CONFIG` and configs without a silent frame keep
//! their release time, as in `continuous`.
//!
//! **`continuous`** (for a plugin without the resampler, and SRT input
//! feeds): [`AudioStamps`] gives the audio a **sample-continuous** stamp,
//! the SWIRL-145 recipe of the SRT output (§5.2, on
//! [`AudioTimeline`]): an anchor plus 1024 samples per frame, each real
//! frame held to its own reference time (its scheduled release, the stamp
//! video gets) with whole AAC frames: more than 0.75 frame ahead it is left
//! out, more than 0.75 frame behind silent frames go before it, more than
//! 2 s off the timeline is re-anchored. So A/V stays within ±0.75 frame
//! (16 ms at 48 kHz) and OBS never needs to snap.
//!
//! - **SRT input feeds** (`srt_feed`, [`AudioStamps::default`]): holes show
//!   up as drift (the next frame's release time jumps) and get silent
//!   frames that way.
//! - **Phone sessions in `continuous`** ([`PhonePluginFeed`],
//!   [`AudioStamps::with_holes`]): as the SRT output's `release` mode
//!   (§5.2, not the plugin feed's), holes are found by capture time
//!   first ([`GapFiller`]: from 1.5 frames, at most [`silence::MAX_FILL_US`]
//!   2 s; a frame the phone dropped before sending leaves no `frame_seq`
//!   gap, only a `capture_ts` gap) and filled with that many silent frames;
//!   the drift correction acts on what is left (a hole while the timeline
//!   is ahead gets one silent frame fewer). A longer hole is not filled:
//!   the timeline re-anchors at the next frame (`gaps_unfilled`, a resync).
//!   Video gaps do not restart the timeline (audio goes on through a video
//!   outage, SWIRL-161/169).
//! - **No timeline** for a config without a silent frame (not AAC-LC with 1
//!   or 2 channels) or before the first `AUDIO_CONFIG`: each frame keeps its
//!   own release time (logged once), as before.
//!
//! In every mode an audio frame's original `capture_ts` and capture time
//! move with its stamp ([`moved`]; a silent frame's with its own stamp), so
//! a plugin connection's `CLOCK_MAP` (original − re-stamped `capture_ts`,
//! original − capture time) stays the video's. Stamps are strictly
//! increasing per stream, except after a jump back of more than 2 s (a new
//! clock), which they follow.
//!
//! Known limit of `continuous`: it turns the drift sawtooth into steps of
//! one audio frame (21 ms at 48 kHz) per 21 ms of drift (every ~4.4 min at
//! 80 ppm, ~43 s at 500 ppm); `release` leaves them to the plugin's
//! resampler.

use std::sync::Arc;
use std::time::{Duration, Instant};

use protocol::{Frame, FrameType};
use tokio::sync::Notify;
use tracing::{debug, info, warn};

use super::{CaptureTime, FeedKeyChange, PluginFeed};
use crate::media::AudioSpecificConfig;
use crate::server::{ServerStats, add};
use crate::silence::{self, AudioTimeline, GapFiller, Hold, Outcome, RESYNC_US};

mod stamps;

#[cfg(test)]
use stamps::fill_stamps;
pub(crate) use stamps::stamp_audio;

/// `base` moved by `us` (signed), saturating at `base` when not
/// representable.
pub(crate) fn shifted(base: Instant, us: i128) -> Instant {
    let d = Duration::from_micros(u64::try_from(us.unsigned_abs()).unwrap_or(u64::MAX));
    if us >= 0 {
        base.checked_add(d).unwrap_or(base)
    } else {
        base.checked_sub(d).unwrap_or(base)
    }
}

pub(crate) fn micros(d: Duration) -> i128 {
    i128::try_from(d.as_micros()).unwrap_or(i128::MAX)
}

/// How a phone session's plugin feed stamps its audio
/// (`SWL_PLUGIN_AUDIO`, SWIRL-183).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PluginAudioMode {
    /// Each real frame's own release time, holes filled with silent
    /// frames stamped back from the next real frame, no drift correction
    /// (the module docs, SWIRL-175): for a plugin that resamples its
    /// audio to the stamps.
    #[default]
    Release,
    /// Sample-continuous, held to the release time, holes filled (the
    /// module docs, SWIRL-183): for a plugin without the resampler.
    Continuous,
    /// Each frame's own release time, nothing filled (the behaviour before
    /// SWIRL-183). For fake phones faster than real time (the integration
    /// tests): their audio is 1024 samples per frame at `speed` × the
    /// rate.
    Frame,
}

impl PluginAudioMode {
    pub fn as_str(self) -> &'static str {
        match self {
            PluginAudioMode::Release => "release",
            PluginAudioMode::Continuous => "continuous",
            PluginAudioMode::Frame => "frame",
        }
    }

    /// `release`, `continuous` or `frame`, any case.
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "release" => Some(PluginAudioMode::Release),
            "continuous" => Some(PluginAudioMode::Continuous),
            "frame" => Some(PluginAudioMode::Frame),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------
// Sample-continuous audio stamps (pure: every call takes the time)

/// Counters of an [`AudioStamps`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct AudioStampStats {
    /// Audio frames left out: the timeline was more than 0.75 frame ahead
    /// of their release time (or one silent frame fewer went into a hole).
    /// Always 0 in [`PluginAudioMode::Release`].
    pub drift_dropped: u64,
    /// Silent frames inserted: the timeline was more than 0.75 frame
    /// behind (without hole detection a lost audio frame shows up here
    /// too). Always 0 in [`PluginAudioMode::Release`].
    pub drift_inserted: u64,
    /// Timeline re-anchored to a frame's release time: more than 2 s off,
    /// a hole too long to fill, a restart, a new audio config. Always 0 in
    /// [`PluginAudioMode::Release`]: there is no timeline, every frame
    /// carries its own release time (a hole too long to fill is in
    /// `gaps_unfilled` only).
    pub resyncs: u64,
    /// Silent frames put into holes found by capture time (hole detection
    /// only).
    pub silence_frames: u64,
    /// Holes found by capture time and not filled: longer than 2 s.
    pub gaps_unfilled: u64,
}

/// What to do with a released audio frame ([`AudioStamps::place`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AudioPlace {
    /// Leave it out.
    Drop,
    /// `insert` silent frames (`silent`: hole fill and drift together),
    /// then the frame, each stamped with [`AudioStamps::advance`].
    Timeline { insert: u32, silent: &'static [u8] },
    /// [`PluginAudioMode::Release`]: `insert` silent frames (a hole fill)
    /// stamped by [`fill_stamps`] between `prev` (the last stamp) and
    /// `stamp`, then the frame at `stamp` (its release time, never before
    /// the last stamp). `rate`: the config's sample rate.
    Release {
        insert: u32,
        silent: &'static [u8],
        prev: u64,
        stamp: u64,
        rate: u32,
    },
    /// No timeline (no audio config yet, or one without a silent frame):
    /// stamp it with this (its release time, never before the last
    /// stamp).
    Own(u64),
}

/// A plugin feed's audio stamps (module docs): sample-continuous, held to
/// the frames' release times with whole AAC frames ([`AudioTimeline`]).
/// Times in µs on any base.
#[derive(Debug, Default)]
pub(crate) struct AudioStamps {
    /// The config of the audio released so far.
    asc: Option<AudioSpecificConfig>,
    timeline: Option<AudioTimeline>,
    /// Re-anchor at the next audio frame.
    resync: bool,
    last_us: Option<u64>,
    /// Logged that the config has no silent frame.
    unsupported_logged: bool,
    /// Hole detection by capture time (phone sessions).
    holes: Option<GapFiller>,
    /// The last hole too long to fill: `(missing frames, hole µs)`.
    unfilled: Option<(u64, u64)>,
    /// [`PluginAudioMode::Release`]: no timeline, each real frame at its
    /// own release time, holes filled backwards from it.
    release: bool,
    stats: AudioStampStats,
}

/// A frame for the plugin feed with its stamp.
pub(crate) type Stamped = (Frame, Instant, Option<CaptureTime>);

// ---------------------------------------------------------------------------
// A phone session's plugin feed

/// A phone session's [`PluginFeed`] with its audio stamps (module docs,
/// SWIRL-183, SWIRL-175): video, configs and other frames keep their
/// release time as their stamp; audio of feed 0 keeps it too with its
/// holes filled ([`PluginAudioMode::Release`]), goes on the
/// sample-continuous timeline with its holes filled
/// ([`PluginAudioMode::Continuous`]), or keeps its release time without
/// filling ([`PluginAudioMode::Frame`]).
#[derive(Debug)]
pub(crate) struct PhonePluginFeed {
    feed: PluginFeed,
    mode: PluginAudioMode,
    /// `None`: [`PluginAudioMode::Frame`].
    audio: Option<AudioStamps>,
    out: Vec<Stamped>,
    /// Base of the µs times (the session clock's 0).
    epoch: Instant,
    stats: Arc<ServerStats>,
    /// The audio stamps handed to the feed since the last
    /// [`Self::drain_stamps`], for the packet trace; `None` when it is off.
    stamps: Option<Vec<StampTrace>>,
}

/// One audio frame as the plugin feed stamped it (packet trace, SWIRL-194).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct StampTrace {
    pub frame_type: FrameType,
    /// The original `capture_ts` of the real frame it came with.
    pub capture_ts: u64,
    /// Its own `capture_ts` as the feed gets it ([`moved`]).
    pub pts: u64,
    pub stamp: Instant,
    /// A silent frame put into a hole before the real frame.
    pub fill: bool,
    pub size: usize,
}

impl PhonePluginFeed {
    pub(crate) fn new(
        feed: PluginFeed,
        mode: PluginAudioMode,
        epoch: Instant,
        stats: Arc<ServerStats>,
    ) -> Self {
        let audio = match mode {
            PluginAudioMode::Release => Some(AudioStamps::release()),
            PluginAudioMode::Continuous => Some(AudioStamps::with_holes()),
            PluginAudioMode::Frame => None,
        };
        Self {
            feed,
            mode,
            audio,
            out: Vec::with_capacity(4),
            epoch,
            stats,
            stamps: None,
        }
    }

    /// Records the audio stamps for [`Self::drain_stamps`] from now on.
    pub(crate) fn trace_stamps(&mut self) {
        self.stamps.get_or_insert_with(Vec::new);
    }

    /// The audio stamps since the last call (none unless
    /// [`Self::trace_stamps`] was called).
    pub(crate) fn drain_stamps(&mut self) -> std::vec::Drain<'_, StampTrace> {
        self.stamps.get_or_insert_with(Vec::new).drain(..)
    }

    /// [`PluginFeed::keyframe_wanted`].
    pub(crate) fn keyframe_wanted(&self) -> Arc<Notify> {
        self.feed.keyframe_wanted()
    }

    /// [`PluginFeed::take_keyframe_wishes`].
    pub(crate) fn take_keyframe_wishes(&self) -> super::KeyframeWishes {
        self.feed.take_keyframe_wishes()
    }

    /// [`PluginFeed::set_health`].
    pub(crate) fn set_health(&self, health: crate::outage::FeedHealth) {
        self.feed.set_health(health);
    }

    /// [`PluginFeed::set_latency`].
    pub(crate) fn set_latency(&self, latency: Duration) {
        self.feed.set_latency(latency);
    }

    /// [`PluginFeed::video_gap`]. The audio timeline goes on.
    pub(crate) fn video_gap(&self) {
        self.feed.video_gap();
    }

    /// [`PluginFeed::is_superseded`].
    pub(crate) fn is_superseded(&self) -> bool {
        self.feed.is_superseded()
    }

    /// [`PluginFeed::set_keys`]. The audio timeline goes on.
    pub(crate) fn set_keys(&mut self, keys: &[String]) -> FeedKeyChange {
        self.feed.set_keys(keys)
    }

    /// The audio stamps' counters (zero in [`PluginAudioMode::Frame`]).
    pub(crate) fn audio_stats(&self) -> AudioStampStats {
        self.audio
            .as_ref()
            .map(AudioStamps::stats)
            .unwrap_or_default()
    }

    /// A frame the session released for `release_at` (its scheduled
    /// release, the stamp the plugin gets for it), at `released`.
    /// `captured`: its capture time on the ingest clock, if the phone clock
    /// is synced.
    pub(crate) fn on_frame(
        &mut self,
        frame: &Frame,
        release_at: Instant,
        released: Instant,
        captured: Option<CaptureTime>,
    ) {
        let Some(audio) = self.audio.as_mut().filter(|_| frame.feed_id == 0) else {
            if frame.feed_id == 0
                && frame.frame_type == FrameType::Audio
                && let Some(st) = self.stamps.as_mut()
            {
                st.push(StampTrace {
                    frame_type: frame.frame_type,
                    capture_ts: frame.capture_ts,
                    pts: frame.capture_ts,
                    stamp: release_at,
                    fill: false,
                    size: frame.data.len(),
                });
            }
            self.feed.on_frame(frame, release_at, released, captured);
            return;
        };
        match frame.frame_type {
            FrameType::Audio => {}
            t => {
                if t == FrameType::AudioConfig {
                    audio.config(&frame.data);
                }
                self.feed.on_frame(frame, release_at, released, captured);
                return;
            }
        }
        let mut out = std::mem::take(&mut self.out);
        let before = audio.stats();
        let (_, unsupported) =
            stamp_audio(audio, self.epoch, frame, release_at, captured, &mut out);
        let after = audio.stats();
        let unfilled = audio.take_unfilled();
        self.count(before, after, unsupported, unfilled);
        // The real frame is the last one; silent frames of a hole go first.
        let n = out.len();
        for (i, (f, stamp, c)) in out.drain(..).enumerate() {
            if let Some(st) = self.stamps.as_mut() {
                st.push(StampTrace {
                    frame_type: f.frame_type,
                    capture_ts: frame.capture_ts,
                    pts: f.capture_ts,
                    stamp,
                    fill: i + 1 < n,
                    size: f.data.len(),
                });
            }
            self.feed.on_frame(&f, stamp, released, c);
        }
        self.out = out;
    }

    /// Server counters and log lines for one placed audio frame.
    fn count(
        &self,
        before: AudioStampStats,
        after: AudioStampStats,
        unsupported: bool,
        unfilled: Option<(u64, u64)>,
    ) {
        let session = &self.feed.session;
        let st = &self.stats;
        let release = self.mode == PluginAudioMode::Release;
        if unsupported {
            if release {
                warn!(session = %session, "plugin feed: no silent frame for the phone's audio config (not AAC-LC with 1 or 2 channels); holes are not filled");
            } else {
                warn!(session = %session, "plugin feed: no silent frame for the phone's audio config (not AAC-LC with 1 or 2 channels); audio is stamped with each frame's release time (not sample-continuous, holes not filled)");
            }
        }
        if let Some((missing, hole_us)) = unfilled {
            if release {
                info!(session = %session, missing, hole_ms = hole_us / 1000, "plugin feed: audio hole longer than 2 s; not filled");
            } else {
                info!(session = %session, missing, hole_ms = hole_us / 1000, "plugin feed: audio hole longer than 2 s; not filled, audio re-anchored to the release time");
            }
        }
        let d = |f: fn(&AudioStampStats) -> u64| f(&after) - f(&before);
        let filled = d(|s| s.silence_frames);
        if filled > 0 {
            add(&st.plugin_audio_silence_frames, filled);
            debug!(session = %session, frames = filled, "plugin feed: audio hole filled with silence");
        }
        add(&st.plugin_audio_gaps_unfilled, d(|s| s.gaps_unfilled));
        let dropped = d(|s| s.drift_dropped);
        if dropped > 0 {
            add(&st.plugin_audio_drift_dropped, dropped);
            debug!(session = %session, "plugin feed: audio ahead of its release time; frame (or a silent frame of a hole) left out");
        }
        let inserted = d(|s| s.drift_inserted);
        if inserted > 0 {
            add(&st.plugin_audio_drift_inserted, inserted);
            debug!(session = %session, frames = inserted, "plugin feed: audio behind its release time; silent frames inserted");
        }
        let resyncs = d(|s| s.resyncs);
        if resyncs > 0 {
            add(&st.plugin_audio_resyncs, resyncs);
            debug!(session = %session, "plugin feed: audio re-anchored to the release time");
        }
    }
}

#[cfg(test)]
pub(crate) mod tests;

/// Phone sessions (SWIRL-183): a simulated phone, with its clock off by
/// `ppm`, into the ingest's playout clock (the release times a session
/// computes, `Receiver::release_at`), the [`PhonePluginFeed`] and a
/// subscribed plugin connection's queue: what the connection would send,
/// each frame with the stamp it sends as `capture_ts`.
#[cfg(test)]
mod phone_tests;
