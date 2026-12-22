//! SWIRL-185 follow-up: the A/V relation of the SRT output across a
//! phone-side blackout, end to end (fake phone `outages`, a real ingest on
//! the release clock with the `fill` filler, an SRT caller).

mod common;
mod srt_av;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use common::*;
use ingest::fake_phone;
use ingest::ts::demux::demux;
use ingest::ts::{PID_AUDIO, PID_VIDEO, TimestampMode, us_to_90k};
use protocol::{FrameType, ReliabilityConfig};
use srt_av::*;
use wiremock::MockServer;

/// The fake phone's own 8 s blackout (`outages`: every datagram dropped
/// both ways; afterwards it retransmits what is still inside the 2 s
/// budget, so audio comes back first and video at the next keyframe), as
/// the `outage-fake` OBS scenario does it. In the TS the caller gets, audio
/// PTS minus video PTS of frames captured at the same instant is the same
/// before and after, within 2 ms. Real time (about 30 s), so `#[ignore]`d:
///
/// ```text
/// cargo test -p ingest --test srt_outage_av -- --ignored --nocapture
/// ```
///
/// `SWL_TEST_DUMP=<dir>` writes the caller's TS to `<dir>/outage-av.ts`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 30 s"]
async fn phone_blackout_keeps_the_av_relation() {
    blackout(8, 8, 26).await;
}

/// SWIRL-141: the same with a 20 s blackout. The caller's TS stays valid,
/// its video and audio PTS run on without a hole (the `fill` filler) and a
/// keyframe follows the blackout.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 45 s"]
async fn phone_blackout_of_20_s_keeps_the_output_continuous() {
    blackout(8, 20, 38).await;
}

/// A blackout of `len_s` from `start_s` in a stream of `secs`.
async fn blackout(start_s: u64, len_s: u64, secs: u64) {
    let mock = MockServer::start().await;
    let id = session_id(1851);
    let key = secret(185);
    mock_session(&mock, id, &key, in_a_day()).await;
    let latency = 2_000_000;
    let ingest = TestIngest::start("srt-outage-av", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.srt_timestamps = TimestampMode::Release;
        c.reliability = ReliabilityConfig::with_latency(latency);
    })
    .await;
    let srt_addr = ingest.srt_addr.expect("SRT output on");
    let frames = continuous_av(secs);
    let mut config = phone_config(ingest.addr, id, key, frames.clone());
    config.speed = 1.0;
    config.reliability = ReliabilityConfig::with_latency(latency);
    config.tolerate_drops = true;
    config.outages = vec![(Duration::from_secs(start_s), Duration::from_secs(len_s))];
    let stop = Arc::new(AtomicBool::new(false));
    let rec = record(srt_addr, stop.clone());
    let phone = tokio::spawn(fake_phone::run(config));
    let report = phone.await.unwrap().expect("fake phone runs");
    // The release delay and the SRT latency.
    tokio::time::sleep(Duration::from_millis(3000)).await;
    stop.store(true, Ordering::SeqCst);
    let ts = tokio::task::spawn_blocking(move || rec.join().unwrap())
        .await
        .unwrap();
    let snap = ingest.stop().await;
    eprintln!("phone: {report:?}\nserver: {snap:?}");
    if let Ok(dir) = std::env::var("SWL_TEST_DUMP") {
        std::fs::write(format!("{dir}/outage-av.ts"), &ts).unwrap();
    }
    assert!(
        report.datagrams_dropped > 0,
        "the blackout dropped datagrams"
    );
    assert!(snap.frames_lost > 0, "frames were lost: {snap:?}");
    let d = demux(&ts).expect("valid TS");
    assert_eq!(d.cc_errors, 0, "continuity counters");
    let video: Vec<_> = d.stream_pes(PID_VIDEO).collect();
    let audio: Vec<_> = d.stream_pes(PID_AUDIO).collect();
    let (v, off) = matched(
        &video,
        &frames,
        &[FrameType::VideoKey, FrameType::VideoDelta],
        None,
    );
    let (a, _) = matched(&audio, &frames, &[FrameType::Audio], off);
    // Mean (PTS - media time), ms, and the count.
    let rel = |xs: &[(u64, u64)], from: u64, to: u64| {
        let o: Vec<i64> = xs
            .iter()
            .filter(|(t, _)| (from..to).contains(t))
            .map(|(t, p)| *p as i64 - us_to_90k(*t) as i64)
            .collect();
        (
            o.iter().sum::<i64>() as f64 / o.len().max(1) as f64 / 90.0,
            o.len(),
        )
    };
    let (s, e) = (start_s * 1_000_000, (start_s + len_s) * 1_000_000);
    // No hole in either timeline: the filler covers the blackout.
    for (what, pes) in [("video", &video), ("audio", &audio)] {
        let (max, median) = pts_steps(pes);
        eprintln!("{what} PTS step: largest {max}, median {median} (90 kHz)");
        assert!(max <= 2 * median, "{what} PTS hole of {max} ticks");
    }
    let after = off.unwrap() + us_to_90k(e) as i64;
    assert!(
        video
            .iter()
            .any(|p| p.random_access && p.pts.unwrap() as i64 >= after),
        "a keyframe after the blackout"
    );
    let (vb, nvb) = rel(&v, 2_000_000, s);
    let (ab, nab) = rel(&a, 2_000_000, s);
    // From the first frames the phone still had after the blackout.
    let (va, nva) = rel(&v, e - 1_500_000, secs * 1_000_000);
    let (aa, naa) = rel(&a, e - 1_500_000, secs * 1_000_000);
    eprintln!(
        "A/V relation (audio - video, same capture instant): before {:.2} ms ({nvb} video / {nab} audio frames), after {:.2} ms ({nva} / {naa})",
        ab - vb,
        aa - va
    );
    assert!(nvb > 100 && nab > 150 && nva > 200 && naa > 300);
    assert!(
        ((aa - va) - (ab - vb)).abs() <= 2.0,
        "A/V relation {:.2} ms before, {:.2} ms after",
        ab - vb,
        aa - va
    );
}
