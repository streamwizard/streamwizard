use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::atomic::Ordering;

use protocol::reliability::PlayoutClock;
use protocol::{OutputKey, ReliabilityConfig, Role, SessionKeys, Subscription};

use super::super::{DevSession, MediaMsg, PluginHub};
use super::*;
use crate::session::SessionId;

/// AAC-LC, 48 kHz, stereo.
const LC_48K: AudioSpecificConfig = AudioSpecificConfig {
    object_type: 2,
    sampling_index: 3,
    channel_config: 2,
};
/// One AAC frame at 48 kHz, µs (rounded down).
const FRAME_US: i64 = 21_333;
/// 0.75 of it.
const THREE_QUARTERS_US: i64 = 16_000;
/// The phone clock at ingest time 0.
const PHONE_BASE: u64 = 7_000_000_000;

#[derive(Debug, Clone)]
struct Sim {
    /// The phone clock's rate error.
    ppm: i64,
    seconds: u64,
    /// Audio frames (by index) that never arrive: they have a
    /// `frame_seq`, so there is a `frame_seq` gap.
    withheld: BTreeSet<u64>,
    /// Audio frames the phone never sends: no `frame_seq` either, only
    /// a `capture_ts` gap (a frame the sender dropped).
    never_sent: BTreeSet<u64>,
    /// Capture time (µs from the first audio frame) in which no video
    /// frame arrives: `(start, length)`.
    video_outage: Option<(u64, u64)>,
    mode: PluginAudioMode,
}

impl Sim {
    fn new(ppm: i64, seconds: u64) -> Self {
        Self {
            ppm,
            seconds,
            withheld: BTreeSet::new(),
            never_sent: BTreeSet::new(),
            video_outage: None,
            mode: PluginAudioMode::Continuous,
        }
    }
}

/// What the connection would send.
#[derive(Debug, Default)]
struct Out {
    /// Video: (original `capture_ts`, stamp µs).
    video: Vec<(u64, i64)>,
    /// Audio in order: (stamp µs, `Some(n)` for real frame `n`, `None`
    /// for a silent frame, `capture_ts` handed over).
    audio: Vec<(i64, Option<u64>, u64)>,
    /// Released real audio frame `n`: (original `capture_ts`, release
    /// µs).
    released: HashMap<u64, (u64, i64)>,
    stats: AudioStampStats,
}

impl Out {
    fn real(&self) -> impl Iterator<Item = (i64, u64, u64)> + '_ {
        self.audio
            .iter()
            .filter_map(|&(s, n, c)| n.map(|n| (s, n, c)))
    }

    fn silent(&self) -> usize {
        self.audio.iter().filter(|a| a.1.is_none()).count()
    }

    /// Steps between consecutive audio stamps that are not one 48 kHz
    /// frame: `(index of the first, step µs)`.
    fn steps(&self) -> Vec<(usize, i64)> {
        self.audio
            .windows(2)
            .enumerate()
            .map(|(i, w)| (i, w[1].0 - w[0].0))
            .filter(|&(_, d)| !(FRAME_US..=FRAME_US + 1).contains(&d))
            .collect()
    }

    /// Largest |stamp − release time| of the real frames.
    fn release_error_max(&self) -> i64 {
        self.real()
            .map(|(s, n, _)| (s - self.released[&n].1).abs())
            .max()
            .unwrap_or(0)
    }

    /// Largest |audio stamp − video stamp at the same capture time|
    /// (video interpolated), and largest |audio − video `ts_offset`|
    /// (`capture_ts` − stamp, what `CLOCK_MAP` carries).
    fn av_error_max(&self) -> (i64, i64) {
        let (mut av, mut map) = (0i64, 0i64);
        for (stamp, n, handed) in self.real() {
            let c = self.released[&n].0;
            let i = self.video.partition_point(|v| v.0 <= c);
            if i == 0 || i == self.video.len() {
                continue;
            }
            let (c0, s0) = self.video[i - 1];
            let (c1, s1) = self.video[i];
            if c1 - c0 > 100_000 {
                continue; // a video hole
            }
            let v = s0 + (s1 - s0) * (c - c0) as i64 / (c1 - c0) as i64;
            av = av.max((stamp - v).abs());
            let video_offset = c0 as i64 - s0;
            map = map.max((handed as i64 - stamp - video_offset).abs());
        }
        (av, map)
    }
}

fn dev() -> DevSession {
    DevSession {
        id: SessionId::new(1).unwrap(),
        keys: SessionKeys::derive(&[7; 32], 1, Role::PluginServer),
        output_keys: vec![OutputKey::new("out-1").unwrap()],
        latency_ms: None,
        client_build: crate::features::own_build(),
    }
}

fn frame(t: FrameType, capture_ts: u64, seq: u32, data: Vec<u8>) -> Frame {
    Frame {
        pts_offset: 0,
        feed_id: 0,
        frame_seq: seq,
        capture_ts,
        frame_type: t,
        priority: 0,
        data,
    }
}

enum Kind {
    Config(AudioSpecificConfig),
    Video(u64),
    Audio(u64),
}

/// Runs `sim`: 30 fps video and 48 kHz audio (1024 samples per frame)
/// on one phone clock, audio starting 0.5 s before video, `configs`
/// (`AUDIO_CONFIG` before audio frame `n`), one-way delays of 20 ms
/// plus up to 8 ms of jitter (video 15 ms more for encoding), the
/// default 2 s budget; a frame is released when the playout clock's
/// release time for it has passed (1 ms ticks), in capture order.
fn run(sim: &Sim, configs: &[(u64, AudioSpecificConfig)]) -> Out {
    let cfg = ReliabilityConfig::default();
    let latency = cfg.latency_us;
    let mut clock = PlayoutClock::new(&cfg);
    let (hub, mut setups) = PluginHub::new(vec![dev()], 1 << 16);
    hub.set_subscriptions(
        1,
        &[Subscription {
            slot: 0,
            key: OutputKey::new("out-1").unwrap(),
        }],
    );
    let feed = hub
        .register_feed(
            SessionId::new(9).unwrap(),
            &["out-1".into()],
            Duration::from_secs(2),
        )
        .unwrap();
    let epoch = Instant::now();
    let stats = Arc::new(ServerStats::default());
    let mut pf = PhonePluginFeed::new(feed, sim.mode, epoch, stats.clone());

    // The phone: its clock at ingest time t is PHONE_BASE + t·(1+ppm).
    let rate = 1.0 + sim.ppm as f64 * 1e-6;
    let ingest_of = |phone: u64| ((phone - PHONE_BASE) as f64 / rate) as u64;
    let start = PHONE_BASE + 1_000_000;
    let video_start = start + 500_000;
    let audio_ts = |n: u64| start + n * 1024 * 1_000_000 / 48_000;
    let mut media: Vec<(u64, Kind)> = Vec::new();
    for &(n, c) in configs {
        media.push((audio_ts(n), Kind::Config(c)));
    }
    for i in 0..(sim.seconds * 1_000_000 - 500_000) * 30 / 1_000_000 {
        media.push((video_start + i * 1_000_000 / 30, Kind::Video(i)));
    }
    for n in 0..sim.seconds * 48_000 / 1024 {
        media.push((audio_ts(n), Kind::Audio(n)));
    }
    // Capture order; a config before the audio frame it comes with.
    media.sort_by_key(|(t, k)| (*t, !matches!(k, Kind::Config(_))));
    let mut arrivals: Vec<(u64, Frame)> = Vec::new();
    let mut seq = 0u32;
    for (ts, kind) in media {
        let (f, delay, arrives) = match kind {
            Kind::Config(c) => (
                frame(FrameType::AudioConfig, ts, seq, c.to_bytes().to_vec()),
                20_000,
                true,
            ),
            Kind::Video(i) => {
                let t = if i % 60 == 0 {
                    FrameType::VideoKey
                } else {
                    FrameType::VideoDelta
                };
                let out = sim
                    .video_outage
                    .is_some_and(|(a, len)| (a..a + len).contains(&(ts - start)));
                (frame(t, ts, seq, vec![0xab; 20]), 35_000, !out)
            }
            Kind::Audio(n) => {
                if sim.never_sent.contains(&n) {
                    continue;
                }
                let f = frame(FrameType::Audio, ts, seq, n.to_le_bytes().to_vec());
                (f, 20_000, !sim.withheld.contains(&n))
            }
        };
        seq += 1;
        if arrives {
            let jitter = u64::from(seq.wrapping_mul(7919) % 8_000);
            arrivals.push((ingest_of(ts) + delay + jitter, f));
        }
    }
    arrivals.sort_by_key(|a| a.0);

    let mut out = Out::default();
    let mut pending: BTreeMap<(u64, u32), Frame> = BTreeMap::new();
    let end = arrivals.last().unwrap().0 + latency + 500_000;
    let mut next = arrivals.into_iter().peekable();
    let at = |us: u64| epoch + Duration::from_micros(us);
    let mut t = 0u64;
    while t <= end {
        while let Some((a, _)) = next.peek()
            && *a <= t
        {
            let (a, f) = next.next().unwrap();
            clock.observe(a, f.capture_ts);
            pending.insert((f.capture_ts, f.frame_seq), f);
        }
        while let Some((&key, _)) = pending.first_key_value() {
            let Some(r) = clock.release_at(key.0, latency) else {
                break;
            };
            if r > t {
                break;
            }
            let f = pending.remove(&key).unwrap();
            if f.frame_type == FrameType::Audio {
                let n = u64::from_le_bytes(f.data[..].try_into().unwrap());
                out.released.insert(n, (f.capture_ts, r as i64));
            }
            pf.on_frame(&f, at(r), at(t), None);
            while let Ok(m) = setups[0].media.try_recv() {
                let MediaMsg::Frame {
                    frame, release_at, ..
                } = m
                else {
                    continue;
                };
                let stamp = release_at.saturating_duration_since(epoch).as_micros() as i64;
                match frame.frame_type {
                    FrameType::Audio if frame.data.len() == 8 => {
                        let n = u64::from_le_bytes(frame.data[..].try_into().unwrap());
                        out.audio.push((stamp, Some(n), frame.capture_ts));
                    }
                    FrameType::Audio => {
                        assert!(
                            frame.data == silence::SILENT_LC_STEREO
                                || frame.data == silence::SILENT_LC_MONO
                        );
                        out.audio.push((stamp, None, frame.capture_ts));
                    }
                    FrameType::VideoKey | FrameType::VideoDelta => {
                        out.video.push((frame.capture_ts, stamp));
                    }
                    _ => {}
                }
            }
            // Video keeps its release time and its capture_ts.
            if f.frame_type.is_video() {
                assert_eq!(*out.video.last().unwrap(), (f.capture_ts, r as i64));
            }
        }
        t += 1_000;
    }
    out.stats = pf.audio_stats();
    let st = out.stats;
    let load = |c: &std::sync::atomic::AtomicU64| c.load(Ordering::Relaxed);
    assert_eq!(
        [
            load(&stats.plugin_audio_silence_frames),
            load(&stats.plugin_audio_gaps_unfilled),
            load(&stats.plugin_audio_drift_dropped),
            load(&stats.plugin_audio_drift_inserted),
            load(&stats.plugin_audio_resyncs),
        ],
        [
            st.silence_frames,
            st.gaps_unfilled,
            st.drift_dropped,
            st.drift_inserted,
            st.resyncs
        ],
        "server counters"
    );
    out
}

fn lc48() -> [(u64, AudioSpecificConfig); 1] {
    [(0, LC_48K)]
}

/// The audio sent is frame by frame what the phone captured, from the
/// first real frame on, with a silent frame for each one in `holes`.
fn assert_filled(out: &Out, holes: &BTreeSet<u64>) {
    let first = out.audio.first().unwrap().1.unwrap();
    for (k, &(_, n, _)) in out.audio.iter().enumerate() {
        let want = first + k as u64;
        if holes.contains(&want) {
            assert_eq!(n, None, "a silent frame for {want}");
        } else {
            assert_eq!(n, Some(want), "frame {want}");
        }
    }
}

mod release;
mod timeline;
