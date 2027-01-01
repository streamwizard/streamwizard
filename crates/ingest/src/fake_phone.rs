//! A fake phone for local tests without the app (dev tooling, SWIRL-19).
//!
//! It gets a session from rest-api exactly like the app
//! ([`create_session`]), turns an H.264 Annex B file and an AAC ADTS file
//! into frames following the payload rules of architecture §4.4
//! ([`load_av`]) and streams them in capture order over UDP through the
//! app's own sender, [`sender::Sender`] ([`run`]), so tests exercise the
//! code the phone runs.
//!
//! Frames per the payload rules: `VIDEO_CONFIG` (SPS + PPS) and
//! `AUDIO_CONFIG` (AudioSpecificConfig) before every keyframe, one access
//! unit per video frame (start codes and any in-band parameter sets kept),
//! one raw AAC access unit per audio frame. Video timestamps come from the
//! frame rate (the fixture has no B-frames), audio from 1024 samples per
//! frame.
//!
//! Adaptive video (opt-in, [`FakePhoneConfig::adaptive`], SWIRL-38): the
//! frames are a template; every video frame is replaced by a synthetic one
//! sized to the encoder rate in effect, which follows the targets the
//! sender reports ([`sender::Callbacks::on_bitrate_target`]) after an
//! encoder lag. Frame types, timestamps, config frames and audio stay the
//! template's, a keyframe is several delta frames, and a keyframe request
//! turns the next delta into a keyframe with the config frames before it
//! (§4.4). The synthetic frames are one H.264 slice NAL unit of filler: the
//! ingest muxes them, a decoder would not show them.
//!
//! Video gaps and audio mutes (SWIRL-161, [`FakePhoneConfig::video_gaps`],
//! [`FakePhoneConfig::mutes`]): video stops for a window of media time
//! while audio keeps flowing, as when the camera is taken away on the
//! phone, and restarts with CONFIG + keyframe like the app's new encoder;
//! audio frames in a mute window become silent AAC frames, a marker for
//! measuring the output delay.
//!
//! Clock rate (SWIRL-145, [`FakePhoneConfig::clock_ppm`]): the phone's whole
//! clock runs `clock_ppm` faster than real time (slower when negative), as
//! a phone crystal off by that much: capture timestamps, the sender's
//! clock (probe `send_ts`, so the ingest's clock sync sees the drift) and
//! the pacing (a frame of media time `ts_us` goes out when the phone clock
//! has advanced `ts_us / speed`). Audio stays sample-continuous on the
//! phone clock, as from an ADC on the same crystal. Composes with `clock`
//! (a constant skew) and `speed`.
//!
//! Session renewal (SWIRL-140, on by default with
//! [`FakePhoneConfig::recovery`], see [`FakePhoneConfig::renew`]): the
//! session is extended in place before it expires ([`renew_session`]),
//! timed by [`sender::Renewal`] like the app's.

use std::collections::{BTreeSet, HashSet};
use std::fmt;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

mod shaper;
use shaper::Shaper;
pub use shaper::{LinkShape, MAX_QUEUE as LINK_MAX_QUEUE, ShaperCounts};

use protocol::reliability::{DEFAULT_LATENCY_US, MAX_LATENCY_US, MIN_LATENCY_US};
use protocol::{FrameType, LinkKind, PacketType, ReliabilityConfig};
use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderValue};
use reqwest::{StatusCode, Url};
use secrecy::{ExposeSecret, SecretBox, SecretString};
use sender::{
    Callbacks, DatagramInfo, Outcome, PacingConfig, Recovery, RecoveryConfig, RenewTicket, Renewal,
    RenewalConfig, Sender, SenderConfig, State,
};
use serde::Deserialize;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tracing::{error, info, warn};
use zeroize::Zeroizing;

use crate::media::{self, AAC_FRAME_SAMPLES, AudioSpecificConfig, VideoCodec};
use crate::session::{BodyPosition, SESSION_SECRET_LEN, SecretField, SecretFormatError, SessionId};

mod clip;
mod driver;
mod session_api;
mod settings;

#[cfg(test)]
use clip::interleave;
use clip::{Edit, plan_edits};
pub use clip::{MediaError, MediaFrame, every_nth_audio, jitter_video_ts, load_av, repeat_av};
pub use driver::run;
pub use session_api::{
    CreateError, FALLBACK_LATENCY_US, IssuedSession, RenewError, RenewedSession, SessionExpiry,
    StreamClaim, create_session, random_stream_id, renew_session,
};
#[cfg(test)]
use session_api::{WireIssued, parse_issued, parse_renewed};
pub use settings::{
    FakePhoneConfig, FakePhoneError, FakePhoneReport, LinkReport, SessionRequest, SessionRun,
};

// ---------------------------------------------------------------------------
// Adaptive video (SWIRL-38)

/// Video that follows the ingest's bitrate target (see the module docs).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AdaptiveVideo {
    /// Encoder rate until the first target, kbit/s.
    pub start_kbps: u32,
    /// Targets are clamped to `min_kbps..=max_kbps`.
    pub min_kbps: u32,
    pub max_kbps: u32,
    /// From a target arriving to frames of the new size (MediaCodec's real
    /// lag is not measured yet).
    pub encoder_lag: Duration,
    /// A keyframe is this many delta frames.
    pub key_factor: u32,
    /// Frame sizes vary uniformly within ± this share.
    pub size_jitter: f64,
    /// A keyframe request makes the next delta frame a keyframe (with the
    /// config frames before it), as the app's encoder does.
    pub keyframe_on_request: bool,
}

impl Default for AdaptiveVideo {
    fn default() -> Self {
        Self {
            start_kbps: crate::bitrate::DEFAULT_START_KBPS,
            min_kbps: 100,
            max_kbps: crate::bitrate::DEFAULT_MAX_KBPS,
            encoder_lag: Duration::from_millis(200),
            key_factor: 6,
            size_jitter: 0.2,
            keyframe_on_request: true,
        }
    }
}

/// What the sender thread reports to the adaptive encoder.
#[derive(Debug, Default)]
struct EncoderInbox {
    /// Targets as they arrived.
    targets: Vec<(Instant, u32)>,
    keyframe_wanted: bool,
}

struct EncoderCallbacks(Arc<Mutex<EncoderInbox>>);

impl Callbacks for EncoderCallbacks {
    fn on_keyframe_request(&mut self) {
        lock(&self.0).keyframe_wanted = true;
    }

    fn on_bitrate_target(&mut self, kbps: u32) {
        lock(&self.0).targets.push((Instant::now(), kbps));
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The adaptive encoder of a run: the rate in effect and the frame sizes.
struct Encoder {
    cfg: AdaptiveVideo,
    inbox: Arc<Mutex<EncoderInbox>>,
    /// Targets taken from the inbox, not applied yet: `(applies at, kbps)`.
    pending: std::collections::VecDeque<(Instant, u32)>,
    /// Every target taken from the inbox, as it arrived.
    log: Vec<(Instant, u32)>,
    kbps: u32,
    /// Video frames per second and per GOP of the template.
    fps: f64,
    gop: f64,
    rng: Rng,
    /// The template's latest config frames, for forced keyframes.
    video_config: Option<Vec<u8>>,
    audio_config: Option<Vec<u8>>,
}

impl Encoder {
    fn new(cfg: AdaptiveVideo, frames: &[MediaFrame], seed: u64) -> Self {
        let video: Vec<&MediaFrame> = frames
            .iter()
            .filter(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
            .collect();
        let keys = video
            .iter()
            .filter(|f| f.frame_type == FrameType::VideoKey)
            .count()
            .max(1);
        let span = match (video.first(), video.last()) {
            (Some(a), Some(b)) if b.ts_us > a.ts_us => (b.ts_us - a.ts_us) as f64,
            _ => 0.0,
        };
        let fps = if span > 0.0 {
            (video.len() - 1) as f64 * 1e6 / span
        } else {
            30.0
        };
        Self {
            kbps: cfg.start_kbps.clamp(cfg.min_kbps, cfg.max_kbps),
            cfg,
            inbox: Arc::new(Mutex::new(EncoderInbox::default())),
            pending: std::collections::VecDeque::new(),
            log: Vec::new(),
            fps,
            gop: (video.len() as f64 / keys as f64).max(1.0),
            rng: Rng(seed ^ 0xADA9_71E0),
            video_config: None,
            audio_config: None,
        }
    }

    /// Takes new targets and applies those whose lag has passed; returns
    /// the rate if it changed.
    fn tick(&mut self, now: Instant) -> Option<u32> {
        let arrived = std::mem::take(&mut lock(&self.inbox).targets);
        for (at, kbps) in arrived {
            self.log.push((at, kbps));
            self.pending.push_back((at + self.cfg.encoder_lag, kbps));
        }
        let mut changed = None;
        while self.pending.front().is_some_and(|&(at, _)| at <= now) {
            let (_, kbps) = self.pending.pop_front().expect("front");
            let kbps = kbps.clamp(self.cfg.min_kbps, self.cfg.max_kbps);
            if kbps != self.kbps {
                self.kbps = kbps;
                changed = Some(kbps);
            }
        }
        changed
    }

    fn take_keyframe_request(&mut self) -> bool {
        std::mem::take(&mut lock(&self.inbox).keyframe_wanted)
    }

    /// A synthetic access unit for the rate in effect: a start code, a
    /// slice NAL header (IDR for a keyframe) and filler without zero bytes,
    /// so no start code is emulated.
    fn frame(&mut self, key: bool) -> Vec<u8> {
        let k = f64::from(self.cfg.key_factor.max(1));
        let gop_bytes = f64::from(self.kbps) * 1000.0 / 8.0 * self.gop / self.fps;
        let delta = gop_bytes / (k + self.gop - 1.0);
        let mean = if key { delta * k } else { delta };
        let j = self.cfg.size_jitter.clamp(0.0, 0.9);
        let len = (mean * (1.0 - j + 2.0 * j * self.rng.unit())).max(16.0) as usize;
        let mut out = vec![0x5A; len];
        out[..5].copy_from_slice(&[0, 0, 0, 1, if key { 0x65 } else { 0x41 }]);
        out
    }
}

// ---------------------------------------------------------------------------
// Driver

/// SplitMix64 for the seeded send-side loss.
#[derive(Debug, Clone)]
struct Rng(u64);

impl Rng {
    fn unit(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^= z >> 31;
        (z >> 11) as f64 / (1u64 << 53) as f64
    }
}

/// Largest |[`FakePhoneConfig::clock_ppm`]|.
pub const MAX_CLOCK_PPM: i64 = 100_000;
/// Fake phones with a `clock_ppm` that can run in one process at once.
pub const CLOCK_SLOTS: usize = 8;

/// A clock running `ppm` faster than `inner` from `origin` (an `inner`
/// reading) on.
#[derive(Clone, Copy)]
struct Skew {
    inner: fn() -> u64,
    origin: u64,
    ppm: i64,
}

impl Skew {
    fn now(&self) -> u64 {
        let t = (self.inner)();
        // Wrapping: `inner` may be skewed by any constant.
        let d = i128::from(t.wrapping_sub(self.origin) as i64);
        t.wrapping_add((d * i128::from(self.ppm) / 1_000_000) as i64 as u64)
    }
}

/// The sender takes its clock as a plain `fn() -> u64`, which cannot carry
/// a rate: each running fake phone with a `clock_ppm` takes one of these
/// slots, read by its own function.
static SKEWS: [RwLock<Option<Skew>>; CLOCK_SLOTS] = [const { RwLock::new(None) }; CLOCK_SLOTS];

fn skewed<const N: usize>() -> u64 {
    match *SKEWS[N].read().unwrap_or_else(|e| e.into_inner()) {
        Some(s) => s.now(),
        // A thread still reading after the run ended.
        None => sender::clock::now_us(),
    }
}

const SKEWED: [fn() -> u64; CLOCK_SLOTS] = [
    skewed::<0>,
    skewed::<1>,
    skewed::<2>,
    skewed::<3>,
    skewed::<4>,
    skewed::<5>,
    skewed::<6>,
    skewed::<7>,
];

/// A [`Skew`] in a slot, freed on drop.
struct SkewedClock(usize);

impl SkewedClock {
    fn take(inner: fn() -> u64, ppm: i64) -> Result<Self, FakePhoneError> {
        let skew = Skew {
            inner,
            origin: inner(),
            ppm,
        };
        for (i, slot) in SKEWS.iter().enumerate() {
            let mut s = slot.write().unwrap_or_else(|e| e.into_inner());
            if s.is_none() {
                *s = Some(skew);
                return Ok(Self(i));
            }
        }
        Err(FakePhoneError::ClockSlots)
    }

    fn clock(&self) -> fn() -> u64 {
        SKEWED[self.0]
    }
}

impl Drop for SkewedClock {
    fn drop(&mut self) {
        *SKEWS[self.0].write().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// Send-side loss for [`FakePhoneConfig`], run by the sender thread on
/// every datagram (see [`SenderConfig::filter`]).
struct Loss {
    rng: Rng,
    loss: f64,
    /// `DATA` first sends still to drop (`drop_first_data`).
    drop_data: u64,
    withhold_frames: BTreeSet<usize>,
    /// Seqs of the `withhold_frames` packets: never delivered.
    withheld: HashSet<u32>,
}

impl Loss {
    /// Whether `d` goes out. `LINK_HELLO` always does (the handshake and
    /// the rebind announcement are not lossy).
    fn pass(&mut self, d: &DatagramInfo) -> bool {
        if d.packet_type == PacketType::LinkHello {
            return true;
        }
        let data = d.packet_type == PacketType::Data;
        if let (Some(seq), Some(frame)) = (d.seq, d.frame_index)
            && usize::try_from(frame).is_ok_and(|f| self.withhold_frames.contains(&f))
        {
            self.withheld.insert(seq);
        }
        if data && d.seq.is_some_and(|s| self.withheld.contains(&s)) {
            return false;
        }
        if data && !d.retransmit && self.drop_data > 0 {
            self.drop_data -= 1;
            return false;
        }
        !(self.loss > 0.0 && self.rng.unit() < self.loss)
    }
}

/// What every session's sender shares.
struct SenderParams {
    bind: SocketAddr,
    reliability: ReliabilityConfig,
    link_id: u8,
    link_kind: LinkKind,
    feed_id: u8,
    loss: f64,
    drop_first_data: u64,
    seed: u64,
    pacing: PacingConfig,
    pacing_rate_kbps: u32,
    /// The phone clock of every session's sender (SWIRL-101).
    clock: fn() -> u64,
    /// Set during a simulated outage: nothing goes out or comes in.
    outage: Arc<AtomicBool>,
    frame_trace: Option<sender::FrameTraceConfig>,
    /// Shaped links: their kinds and relays (empty: one plain link).
    link_kinds: Vec<LinkKind>,
    shapers: Vec<Shaper>,
    /// The link shares applied last (SWIRL-212; empty: the automatic
    /// split), for the sender of a later session.
    link_shares: Mutex<Vec<(u8, u8)>>,
    /// SWIRL-37, for every session's sender.
    link_limits: Option<(Vec<(u8, u8)>, sender::WhenAlone)>,
}

impl SenderParams {
    /// Starts a sender for one session with its latency budget; the secret
    /// is zeroized here. `n` numbers the sessions of the run (for the loss
    /// seed). With `encoder`, the sender's targets and keyframe requests go
    /// to its inbox.
    #[allow(clippy::too_many_arguments)]
    fn start(
        &self,
        id: SessionId,
        secret: SecretBox<[u8; SESSION_SECRET_LEN]>,
        latency_us: u64,
        to: SocketAddr,
        n: u64,
        withhold_frames: BTreeSet<usize>,
        handshake_timeout: Option<Duration>,
        encoder: Option<&Encoder>,
    ) -> Result<Sender, sender::StartError> {
        let mut key = Zeroizing::new([0u8; SESSION_SECRET_LEN]);
        key.copy_from_slice(secret.expose_secret());
        drop(secret);
        let mut sc = SenderConfig::new(id.get(), key, to);
        sc.bind = Some(self.bind);
        if let Some(first) = self.shapers.first() {
            for s in &self.shapers {
                s.set_upstream(to);
            }
            sc.remote = first.addr;
            sc.links = self
                .shapers
                .iter()
                .zip(&self.link_kinds)
                .enumerate()
                .skip(1)
                .map(|(i, (s, &kind))| {
                    let mut l = sender::LinkConfig::new(i as u8, kind);
                    l.remote = Some(s.addr);
                    l.bind = Some(self.bind);
                    l
                })
                .collect();
        }
        sc.reliability = ReliabilityConfig {
            latency_us,
            ..self.reliability
        };
        sc.link_id = self.link_id;
        sc.link_kind = self.link_kind;
        if let Some(&kind) = self.link_kinds.first() {
            sc.link_id = 0;
            sc.link_kind = kind;
        }
        sc.feed_id = self.feed_id;
        sc.handshake_timeout = handshake_timeout;
        sc.clock = self.clock;
        // The whole clip may be queued at once with a high --speed.
        sc.max_queue_frames = usize::MAX;
        sc.max_queue_bytes = usize::MAX;
        sc.pacing = self.pacing;
        sc.frame_trace = self.frame_trace.clone();
        let mut filter = Loss {
            rng: Rng(self.seed.wrapping_add(n)),
            loss: self.loss,
            drop_data: self.drop_first_data,
            withhold_frames,
            withheld: HashSet::new(),
        };
        let out = self.outage.clone();
        sc.filter = Some(Box::new(move |d: &DatagramInfo| {
            !out.load(Ordering::Relaxed) && filter.pass(d)
        }));
        let inn = self.outage.clone();
        sc.recv_filter = Some(Box::new(move || !inn.load(Ordering::Relaxed)));
        let callbacks: Box<dyn Callbacks> = match encoder {
            Some(e) => Box::new(EncoderCallbacks(e.inbox.clone())),
            None => Box::new(sender::NoCallbacks),
        };
        let sender = Sender::start(sc, callbacks)?;
        if let Some(p) = sender.frame_trace_path() {
            info!(session = %id, path = %p.display(), "fake phone: frame trace on");
        }
        if let Some(e) = sender.frame_trace_error() {
            warn!(session = %id, error = %e, "fake phone: frame trace could not be created");
        }
        if self.pacing_rate_kbps > 0 {
            sender.set_pacing_rate(self.pacing_rate_kbps);
        }
        let shares = self
            .link_shares
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !shares.is_empty() {
            sender.set_link_shares(&shares);
        }
        if let Some((limits, when)) = &self.link_limits {
            sender.set_link_limits(limits, *when);
        }
        Ok(sender)
    }
}

#[cfg(test)]
mod tests;
