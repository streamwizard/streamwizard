//! A/V skew of an SRT input's TS (SWIRL-90): a port of ingest-media's
//! `av_sync.py` (`d492702`), for the `av_*` and `*_pes_count` stats that
//! web-admin's OBS instance page charts. Field for field the same numbers.
//!
//! Stateless per TS packet: the PES `stream_id` tells video (`0xE0..=0xEF`)
//! from audio (`0xC0..=0xDF`), no PAT/PMT. At each audio PES it takes the
//! newest video PTS minus that audio PTS; a muxer writes each audio PES
//! about one PES interval ahead of its video, so the sample subtracts the
//! measured interval:
//!
//! `av_skew_ms = median(audio PES interval) - median(video PTS - audio PTS)`
//!
//! Positive: audio behind video. A synced stream reads about half a video
//! frame high. It reads timestamps only: audio captured late but stamped
//! right reads zero. Never panics on any input (it runs in the relay loop,
//! after the bytes went on).

use crate::control::StatsReport;
use crate::ts::TS_PACKET_LEN;
use crate::ts::demux::read_ts;

const SYNC: u8 = 0x47;
const PTS_MODULO: i64 = 1 << 33;
/// Milliseconds per 90 kHz tick, computed as ingest-media does.
const TICK_MS: f64 = 1000.0 / 90_000.0;
/// Skews and intervals kept per window: a real stream has about 50 audio
/// PES a second; this only bounds a sender that sends nothing else.
const MAX_SAMPLES: usize = 1 << 16;
/// Capacity kept between windows.
const KEEP_CAPACITY: usize = 256;

#[derive(Debug, Default)]
pub(crate) struct AvSync {
    last_video: Option<u64>,
    last_audio: Option<u64>,
    /// Newest video PTS minus the audio PTS, at each audio PES, ticks.
    skews: Vec<i64>,
    /// Audio PTS minus the previous audio PTS, ticks.
    gaps: Vec<i64>,
    video_pes: u64,
    audio_pes: u64,
}

impl AvSync {
    /// Reads the PES headers of one SRT message.
    pub(crate) fn feed(&mut self, chunk: &[u8]) {
        // Whole TS packets are expected; align on the first sync byte anyway.
        let Some(start) = chunk.iter().position(|&b| b == SYNC) else {
            return;
        };
        for p in chunk[start..].as_chunks::<TS_PACKET_LEN>().0 {
            if p[0] != SYNC {
                return; // lost alignment: the next message starts over
            }
            self.packet(p);
        }
    }

    fn packet(&mut self, p: &[u8]) {
        // Transport error, no PES start here, or scrambled.
        if p[1] & 0x80 != 0 || p[1] & 0x40 == 0 || p[3] & 0xC0 != 0 {
            return;
        }
        let pes = match (p[3] >> 4) & 0x03 {
            1 => 4,
            3 => 5 + usize::from(p[4]),
            _ => return, // no payload
        };
        // Start code, stream id, flags, then the PTS at +9.
        let Some(h) = p.get(pes..pes + 14) else {
            return;
        };
        if h[..3] != [0, 0, 1] || h[7] & 0x80 == 0 {
            return;
        }
        let video = match h[3] {
            0xE0..=0xEF => true,
            0xC0..=0xDF => false,
            _ => return,
        };
        let pts = read_ts(&h[9..14]);
        if video {
            self.last_video = Some(pts);
            self.video_pes += 1;
            return;
        }
        // Sampled at audio PES: the newest video PTS is then at most one
        // frame old.
        if let Some(prev) = self.last_audio
            && self.gaps.len() < MAX_SAMPLES
        {
            self.gaps.push(delta(pts, prev));
        }
        self.last_audio = Some(pts);
        self.audio_pes += 1;
        if let Some(v) = self.last_video
            && self.skews.len() < MAX_SAMPLES
        {
            self.skews.push(delta(v, pts));
        }
    }

    /// Adds this window's sample to `r` and starts the next window. Adds
    /// nothing (counts included) without both a skew and an audio interval,
    /// as ingest-media.
    pub(crate) fn sample(&mut self, r: &mut StatsReport) {
        let video_pes = std::mem::take(&mut self.video_pes);
        let audio_pes = std::mem::take(&mut self.audio_pes);
        let (skews, gaps) = (&mut self.skews, &mut self.gaps);
        if !skews.is_empty() && !gaps.is_empty() {
            let ms = |ticks: i64| ticks as f64 * TICK_MS;
            // The upper median for an even count, as ingest-media's sorted [n // 2].
            let (min, max) = skews
                .iter()
                .fold((i64::MAX, i64::MIN), |(lo, hi), &s| (lo.min(s), hi.max(s)));
            let n = skews.len();
            let raw = ms(*skews.select_nth_unstable(n / 2).1);
            let n = gaps.len();
            let interval = ms(*gaps.select_nth_unstable(n / 2).1);
            r.av_skew_ms = Some(round1(interval - raw));
            r.av_skew_raw_ms = Some(round1(raw));
            r.av_audio_pes_interval_ms = Some(round1(interval));
            r.av_skew_raw_ms_min = Some(round1(ms(min)));
            r.av_skew_raw_ms_max = Some(round1(ms(max)));
            r.av_skew_samples = Some(skews.len() as u64);
            r.video_pes_count = Some(video_pes);
            r.audio_pes_count = Some(audio_pes);
        }
        skews.clear();
        gaps.clear();
        // A window far over a real stream's ~50 audio PES gives its memory back.
        skews.shrink_to(KEEP_CAPACITY);
        gaps.shrink_to(KEEP_CAPACITY);
    }
}

/// Python's `round(v, 1)`: the values are whole ticks of 1/90 ms, never
/// near a tie at the first decimal, so half-even and half-away agree.
fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// `a - b` on the 33-bit PTS clock, the short way round a wrap.
fn delta(a: u64, b: u64) -> i64 {
    let d = (a as i64 - b as i64).rem_euclid(PTS_MODULO);
    if d > PTS_MODULO / 2 {
        d - PTS_MODULO
    } else {
        d
    }
}

#[cfg(test)]
mod tests;
