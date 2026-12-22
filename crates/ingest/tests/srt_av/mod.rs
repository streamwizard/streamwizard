//! A/V helpers of the real-time SRT output tests (`srt_outage_av.rs`,
//! `srt_auto_grow.rs`).
#![allow(dead_code)]

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use ingest::fake_phone::MediaFrame;
use ingest::media::{AAC_FRAME_SAMPLES, AudioSpecificConfig};
use ingest::ts::us_to_90k;
use protocol::FrameType;
use srt::{ErrorKind, Options, SrtSocket};

use super::common::fixture_frames;

/// The fixture's video looped, with its audio frames (cycled) at an exact
/// 1024-sample cadence, so the A/V relation of the input never moves.
pub fn continuous_av(secs: u64) -> Vec<MediaFrame> {
    let one = fixture_frames();
    let video: Vec<&MediaFrame> = one
        .iter()
        .filter(|f| {
            matches!(
                f.frame_type,
                FrameType::VideoConfig | FrameType::VideoKey | FrameType::VideoDelta
            )
        })
        .collect();
    let audio: Vec<&MediaFrame> = one
        .iter()
        .filter(|f| f.frame_type == FrameType::Audio)
        .collect();
    let asc_bytes = one
        .iter()
        .find(|f| f.frame_type == FrameType::AudioConfig)
        .unwrap()
        .data
        .clone();
    let rate = u64::from(
        AudioSpecificConfig::parse(&asc_bytes)
            .unwrap()
            .sample_rate(),
    );
    let pictures = video
        .iter()
        .filter(|f| f.frame_type != FrameType::VideoConfig)
        .count() as u64;
    let period_us = pictures * 1_000_000 / 30;
    let end_us = secs * 1_000_000;
    let mut v = Vec::new();
    'loops: for n in 0.. {
        for f in &video {
            let ts_us = f.ts_us + n * period_us;
            if ts_us >= end_us {
                break 'loops;
            }
            v.push(MediaFrame {
                frame_type: f.frame_type,
                ts_us,
                data: f.data.clone(),
            });
        }
    }
    let samples = u64::from(AAC_FRAME_SAMPLES);
    let a: Vec<MediaFrame> = (0..)
        .map(|i: u64| (i, i * samples * 1_000_000 / rate))
        .take_while(|&(_, ts)| ts < end_us)
        .map(|(i, ts_us)| MediaFrame {
            frame_type: FrameType::Audio,
            ts_us,
            data: audio[(i % audio.len() as u64) as usize].data.clone(),
        })
        .collect();
    let mut out = Vec::with_capacity(v.len() + a.len() + 64);
    let (mut vi, mut ai) = (v.into_iter().peekable(), a.into_iter().peekable());
    let mut first_audio = true;
    loop {
        let take_video = match (vi.peek(), ai.peek()) {
            (Some(x), Some(y)) => x.ts_us <= y.ts_us,
            (Some(_), None) => true,
            (None, Some(_)) => false,
            (None, None) => break,
        };
        let f = if take_video { vi.next() } else { ai.next() }.unwrap();
        if f.frame_type == FrameType::VideoConfig
            || (f.frame_type == FrameType::Audio && first_audio)
        {
            first_audio = false;
            out.push(MediaFrame {
                frame_type: FrameType::AudioConfig,
                ts_us: f.ts_us,
                data: asc_bytes.clone(),
            });
        }
        out.push(f);
    }
    out
}

/// Records every message of one SRT caller until `stop`.
pub fn record(
    addr: std::net::SocketAddr,
    stop: Arc<AtomicBool>,
) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let options = Options {
            latency: Some(Duration::from_millis(120)),
            stream_id: Some("out-1".into()),
            connect_timeout: Some(Duration::from_secs(1)),
            recv_timeout: Some(Duration::from_millis(100)),
            ..Options::default()
        };
        let end = Instant::now() + Duration::from_secs(10);
        let sock = loop {
            match SrtSocket::connect(addr, &options) {
                Ok(sock) => break sock,
                Err(e) if e.kind() == ErrorKind::Rejected && Instant::now() < end => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(e) => panic!("SRT caller could not connect: {e}"),
            }
        };
        let mut out = Vec::new();
        let mut buf = [0u8; 1500];
        while !stop.load(Ordering::SeqCst) {
            match sock.recv(&mut buf) {
                Ok(n) => out.extend_from_slice(&buf[..n]),
                Err(e) if e.kind() == ErrorKind::Timeout => {}
                Err(_) => break,
            }
        }
        out
    })
}

/// (media time µs, PTS) of every frame of `frames` of `kinds` found in the
/// TS, matched in order by payload within half a second of `off`
/// (PTS - media time), which the first match sets when `None`.
pub fn matched(
    pes: &[&ingest::ts::demux::Pes],
    frames: &[MediaFrame],
    kinds: &[FrameType],
    mut off: Option<i64>,
) -> (Vec<(u64, u64)>, Option<i64>) {
    let mut out = Vec::new();
    let mut at = 0;
    for f in frames.iter().filter(|f| kinds.contains(&f.frame_type)) {
        let c = us_to_90k(f.ts_us) as i64;
        let found = pes[at..].iter().position(|p| {
            let pts = p.pts.unwrap() as i64;
            p.data.ends_with(&f.data) && off.is_none_or(|o| (pts - c - o).abs() < 45_000)
        });
        if let Some(i) = found {
            let p = pes[at + i];
            off.get_or_insert(p.pts.unwrap() as i64 - c);
            out.push((f.ts_us, p.pts.unwrap()));
            at += i + 1;
        }
    }
    (out, off)
}

/// (largest, median) step between the sorted PTS of `pes`, 90 kHz.
pub fn pts_steps(pes: &[&ingest::ts::demux::Pes]) -> (u64, u64) {
    let mut pts: Vec<u64> = pes.iter().map(|p| p.pts.unwrap()).collect();
    pts.sort_unstable();
    let mut steps: Vec<u64> = pts.windows(2).map(|w| w[1] - w[0]).collect();
    steps.sort_unstable();
    (*steps.last().unwrap(), steps[steps.len() / 2])
}
