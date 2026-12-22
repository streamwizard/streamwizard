//! The phone's part of bitrate control (architecture §4.7, SWIRL-38),
//! sans-IO.
//!
//! The ingest decides the bitrate and sends it as `target_bitrate_kbps` in
//! `FEEDBACK` (0: no target, keep the current one). [`BitrateControl`]
//! keeps the bitrate the encoder has now, takes over every ingest target at
//! once (clamped to [`BitrateLimits`]), and cuts on its own when the return
//! path goes quiet ("Phone fallback" in §4.7):
//!
//! - **Silence:** no `FEEDBACK` and no `ACK` for [`SILENCE_US`] (1 s) while
//!   media is being sent. Only `DATA` is answered with `ACK`s (every 100 ms,
//!   `ack_interval_us`), so the clock runs from the later of the last
//!   `FEEDBACK`/`ACK` and the start of the current run of sending. Nothing
//!   sent for 1 s (no frames yet, before the first answer, an encoder
//!   stall) means nothing is owed and nothing fires.
//! - **Steps:** the first cut is to 0.5× the current bitrate, then 0.7×
//!   every [`STEP_INTERVAL_US`] (2 s) while the silence lasts, down to the
//!   floor ([`BitrateLimits::min_kbps`]). A step is due only after 1 s of
//!   continuous sending, so an encoder stall does not stack steps.
//! - **End:** any `FEEDBACK` or `ACK` ends the silence (no more steps; the
//!   bitrate stays where the last step left it). The next non-zero
//!   `FEEDBACK` target takes over at once. "Only when it changes" compares
//!   with the bitrate the encoder has now, not with the last ingest target,
//!   so the ingest's last value after a fallback step sets the encoder back.
//!
//! Every new [`crate::Sender`] (a new session, SWIRL-132) starts a new
//! control from [`BitrateLimits::start_kbps`]: the app passes the encoder's
//! current bitrate, so a session switch keeps it until the new session's
//! first target. While the new sender connects nothing is sent, so nothing
//! fires; once connected its ingest `ACK`s the media (and sends no target
//! for its first second, §4.7), which keeps the fallback quiet.
//!
//! [`RateMeter`] measures the media send rate for the stats.
//!
//! Times are microseconds on the sender's clock.

/// No `FEEDBACK` and no `ACK` for this long while sending starts the
/// fallback.
pub const SILENCE_US: u64 = 1_000_000;
/// Further fallback steps while the silence lasts.
pub const STEP_INTERVAL_US: u64 = 2_000_000;

/// Where the bitrate the encoder has now came from. The `u8` values are the
/// JNI stats codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(u8)]
pub enum BitrateSource {
    /// The start bitrate: no target and no fallback step yet.
    #[default]
    None = 0,
    /// The last `FEEDBACK` target.
    Ingest = 1,
    /// A local fallback step.
    Fallback = 2,
    /// The link limits' cap (SWIRL-37, [`BitrateControl::set_cap`]) holds
    /// the bitrate below the ingest's target.
    LinkLimit = 3,
}

/// Bitrate limits of one sender, in kbit/s (video).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BitrateLimits {
    /// The bitrate the encoder has when the sender starts (the app's start
    /// bitrate, or the encoder's current one after a session switch).
    pub start_kbps: u32,
    /// Floor for targets and fallback steps.
    pub min_kbps: u32,
    /// The streamer's maximum; targets above it are clamped.
    pub max_kbps: u32,
}

impl BitrateLimits {
    /// §4.7: start 2500 kbit/s, floor 200 kbit/s, ceiling the streamer's
    /// maximum (default 6000 kbit/s, setting in SWIRL-118). The floor is
    /// the ingest's lowest target: below its usual 500 kbit/s floor only
    /// while the queue stands at it (SWIRL-492; 500 before).
    pub const DEFAULT_START_KBPS: u32 = 2_500;
    pub const DEFAULT_MIN_KBPS: u32 = 200;
    pub const DEFAULT_MAX_KBPS: u32 = 6_000;

    /// Made consistent: `1 <= min <= max`, `start` within them.
    pub fn normalized(self) -> Self {
        let min_kbps = self.min_kbps.max(1);
        let max_kbps = self.max_kbps.max(min_kbps);
        Self {
            start_kbps: self.start_kbps.clamp(min_kbps, max_kbps),
            min_kbps,
            max_kbps,
        }
    }

    pub fn clamp(&self, kbps: u32) -> u32 {
        kbps.clamp(self.min_kbps, self.max_kbps)
    }
}

impl Default for BitrateLimits {
    fn default() -> Self {
        Self {
            start_kbps: Self::DEFAULT_START_KBPS,
            min_kbps: Self::DEFAULT_MIN_KBPS,
            max_kbps: Self::DEFAULT_MAX_KBPS,
        }
    }
}

/// See the module docs.
#[derive(Debug, Clone)]
pub struct BitrateControl {
    limits: BitrateLimits,
    /// What the encoder has now (the last value reported, or the start).
    current_kbps: u32,
    source: BitrateSource,
    /// Last non-zero target from the ingest as received (unclamped), 0 none.
    ingest_target_kbps: u32,
    fallback_steps: u64,
    last_heard_us: Option<u64>,
    last_sent_us: Option<u64>,
    /// Start of the current run of sending (no gap of [`SILENCE_US`]).
    sending_since_us: u64,
    /// While a fallback runs: when the next step is due.
    next_step_us: Option<u64>,
    /// The link limits' cap (SWIRL-37), within the limits, and the
    /// bitrate it lowered (given back when it is lifted and no ingest
    /// target came).
    cap_kbps: Option<u32>,
    before_cap_kbps: u32,
}

impl BitrateControl {
    pub fn new(limits: BitrateLimits) -> Self {
        let limits = limits.normalized();
        Self {
            limits,
            current_kbps: limits.start_kbps,
            source: BitrateSource::None,
            ingest_target_kbps: 0,
            fallback_steps: 0,
            last_heard_us: None,
            last_sent_us: None,
            sending_since_us: 0,
            next_step_us: None,
            cap_kbps: None,
            before_cap_kbps: limits.start_kbps,
        }
    }

    /// The highest bitrate now: the maximum, or the link limits' cap.
    fn ceiling(&self) -> u32 {
        self.cap_kbps
            .map_or(self.limits.max_kbps, |c| c.min(self.limits.max_kbps))
    }

    /// A target within the floor and [`Self::ceiling`].
    fn clamp(&self, kbps: u32) -> u32 {
        kbps.clamp(
            self.limits.min_kbps,
            self.ceiling().max(self.limits.min_kbps),
        )
    }

    /// The cap of the per-link limits (SWIRL-37, [`crate::links::WhenAlone::KeepLimit`]):
    /// the bitrate stays at or below `cap_kbps` (never below the floor)
    /// until it is lifted (`None`). Returns the bitrate to apply when it
    /// changes: the cap when the bitrate is above it; when the cap is
    /// lifted or raised, the ingest's last target again (clamped; with no
    /// target yet, the bitrate before the cap), if the cap was holding the
    /// bitrate down.
    pub fn set_cap(&mut self, cap_kbps: Option<u32>) -> Option<u32> {
        let cap = cap_kbps.map(|c| self.limits.clamp(c));
        if cap == self.cap_kbps {
            return None;
        }
        self.cap_kbps = cap;
        if cap.is_some_and(|c| self.current_kbps > c) {
            if self.source != BitrateSource::LinkLimit {
                self.before_cap_kbps = self.current_kbps;
            }
            self.source = BitrateSource::LinkLimit;
            return self.set(self.clamp(self.current_kbps));
        }
        if self.source == BitrateSource::LinkLimit {
            let want = if self.ingest_target_kbps > 0 {
                self.ingest_target_kbps
            } else {
                self.before_cap_kbps
            };
            let to = self.clamp(want);
            self.source = if to < self.limits.clamp(want) {
                BitrateSource::LinkLimit
            } else if self.ingest_target_kbps > 0 {
                BitrateSource::Ingest
            } else {
                BitrateSource::None
            };
            return self.set(to);
        }
        None
    }

    /// The link limits' cap in effect, kbit/s.
    pub fn cap_kbps(&self) -> Option<u32> {
        self.cap_kbps
    }

    pub fn limits(&self) -> BitrateLimits {
        self.limits
    }

    /// The bitrate the encoder has now (as far as this control knows).
    pub fn current_kbps(&self) -> u32 {
        self.current_kbps
    }

    pub fn source(&self) -> BitrateSource {
        self.source
    }

    /// Last non-zero target from the ingest (unclamped), 0 if none yet.
    pub fn ingest_target_kbps(&self) -> u32 {
        self.ingest_target_kbps
    }

    /// Fallback steps taken (each one changed the bitrate).
    pub fn fallback_steps(&self) -> u64 {
        self.fallback_steps
    }

    /// A fallback is running (silence, at least one step taken).
    pub fn in_fallback(&self) -> bool {
        self.next_step_us.is_some()
    }

    /// An authentic `FEEDBACK`. Returns the bitrate to apply when a non-zero
    /// target (clamped) differs from the current bitrate.
    pub fn on_feedback(&mut self, target_kbps: u32, now_us: u64) -> Option<u32> {
        self.heard(now_us);
        if target_kbps == 0 {
            return None;
        }
        self.ingest_target_kbps = target_kbps;
        let to = self.clamp(target_kbps);
        self.source = if to < self.limits.clamp(target_kbps) {
            BitrateSource::LinkLimit
        } else {
            BitrateSource::Ingest
        };
        self.set(to)
    }

    /// An authentic `ACK`.
    pub fn on_ack(&mut self, now_us: u64) {
        self.heard(now_us);
    }

    /// A media frame went to the uplink (fragmented, sealed, sent).
    pub fn on_data_sent(&mut self, now_us: u64) {
        if self
            .last_sent_us
            .is_none_or(|t| now_us.saturating_sub(t) >= SILENCE_US)
        {
            self.sending_since_us = now_us;
        }
        self.last_sent_us = Some(now_us);
    }

    /// When [`Self::poll`] can next return a step; `None` while none can
    /// come without a new send (nothing sent for 1 s, or at the floor).
    pub fn next_timeout(&self) -> Option<u64> {
        let last_sent = self.last_sent_us?;
        if self.current_kbps <= self.limits.min_kbps {
            return None;
        }
        let since = self.sending_since_us;
        let due = match self.next_step_us {
            Some(step) => step.max(since.saturating_add(SILENCE_US)),
            None => since
                .max(self.last_heard_us.unwrap_or(0))
                .saturating_add(SILENCE_US),
        };
        // Still sending at `due`: nothing sent for 1 s by then means no ACK
        // is owed; the next send arms it again.
        (due < last_sent.saturating_add(SILENCE_US)).then_some(due)
    }

    /// Takes a fallback step when one is due. Returns the new bitrate.
    pub fn poll(&mut self, now_us: u64) -> Option<u32> {
        let due = self.next_timeout()?;
        if now_us < due {
            return None;
        }
        let (num, den) = if self.in_fallback() { (7, 10) } else { (1, 2) };
        let cut = (u64::from(self.current_kbps) * num / den) as u32;
        self.next_step_us = Some(now_us.saturating_add(STEP_INTERVAL_US));
        self.source = BitrateSource::Fallback;
        self.fallback_steps += 1;
        // `current > min` (checked in `next_timeout`), so this changes it.
        self.set(cut.max(self.limits.min_kbps))
    }

    fn heard(&mut self, now_us: u64) {
        self.last_heard_us = Some(now_us);
        self.next_step_us = None;
    }

    fn set(&mut self, kbps: u32) -> Option<u32> {
        (kbps != self.current_kbps).then(|| {
            self.current_kbps = kbps;
            kbps
        })
    }
}

/// The encoder bitrate for wire target `target_kbps` while FEC adds
/// `overhead_permille` ‰ on top of the video (§4.5): `target / (1 +
/// overhead)`, so the ingest's target stays the wire rate. The overhead
/// is [`crate::Uplink::fec_overhead_permille`].
pub fn encoder_kbps(target_kbps: u32, overhead_permille: u32) -> u32 {
    (u64::from(target_kbps) * 1000 / (1000 + u64::from(overhead_permille))) as u32
}

/// Whether the encoder target is sent again for a new FEC overhead:
/// FEC turned on or off, or the overhead moved by 5 % of the video or
/// more (hysteresis against keyframe/delta swings).
pub fn encoder_share_moved(sent_permille: u32, now_permille: u32) -> bool {
    (sent_permille == 0) != (now_permille == 0) || sent_permille.abs_diff(now_permille) >= 50
}

/// Bytes per 100 ms over the last second, for a send rate in the stats.
#[derive(Debug, Clone)]
pub struct RateMeter {
    /// Bucket id (`now / BUCKET_US`) of each slot; `u64::MAX` unused.
    ids: [u64; RateMeter::SLOTS],
    bytes: [u64; RateMeter::SLOTS],
}

impl RateMeter {
    pub const BUCKET_US: u64 = 100_000;
    /// The window: ten whole buckets (1 s).
    const WINDOW: u64 = 10;
    /// The window plus the bucket being filled.
    const SLOTS: usize = Self::WINDOW as usize + 1;

    pub fn new() -> Self {
        Self {
            ids: [u64::MAX; Self::SLOTS],
            bytes: [0; Self::SLOTS],
        }
    }

    pub fn add(&mut self, now_us: u64, bytes: u64) {
        let id = now_us / Self::BUCKET_US;
        let slot = (id % Self::SLOTS as u64) as usize;
        if self.ids[slot] != id {
            self.ids[slot] = id;
            self.bytes[slot] = 0;
        }
        self.bytes[slot] += bytes;
    }

    /// Bytes added in the 1 s that ended at the last 100 ms boundary before
    /// `now_us` (the bucket being filled is left out), in kbit/s.
    pub fn kbps(&self, now_us: u64) -> u64 {
        let current = now_us / Self::BUCKET_US;
        let first = current.saturating_sub(Self::WINDOW);
        let bytes: u64 = self
            .ids
            .iter()
            .zip(&self.bytes)
            .filter(|&(&id, _)| id >= first && id < current)
            .map(|(_, &b)| b)
            .sum();
        // Bytes per second × 8 / 1000.
        bytes * 8 / 1_000
    }
}

impl Default for RateMeter {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests;
