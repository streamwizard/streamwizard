//! SWIRL-375 spike: the delay grows by itself during a phone-side blackout
//! (opt-in `latency_max_ms`), end to end (fake phone `outages`, a real
//! ingest on the release clock with the `fill` filler, an SRT caller, the
//! fake control plane for the 1 s stats), and the phone's "Back to normal
//! delay" (`CMD_LATENCY_RESET`, SWIRL-391, from the fake phone) jumps it
//! back to the start. Real time, so `#[ignore]`d:
//!
//! ```text
//! cargo test -p ingest --test srt_auto_grow -- --ignored --nocapture --test-threads=1
//! ```

#[path = "srt_auto_grow/backlog.rs"]
mod backlog;
mod common;
mod srt_av;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use common::control_plane::{ControlPlane, FRAME, Options};
use common::*;
use ingest::fake_phone::{self, MediaFrame};
use ingest::media::{AAC_FRAME_SAMPLES, AudioSpecificConfig};
use ingest::ts::demux::{Pes, demux};
use ingest::ts::{PID_AUDIO, PID_VIDEO, TimestampMode, us_to_90k};
use protocol::{FrameType, ReliabilityConfig};
use srt_av::*;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const SECS: u64 = 40;
/// Blackout start and length, ms. 6.25 s, not 6: the budget then ends at
/// 7.5 s for sure (silence + 1 s, rounded up), and the 5.5 s it grows by is
/// no multiple of the looped fixture's 1 s, so frames are told apart.
const OUTAGE: (u64, u64) = (8_000, 6_250);
/// Longest PES-to-PES PTS step without a grow showing in it, ms: the
/// fixture's frame intervals (30 fps video, ~21 ms AAC) and jitter.
const VIDEO_GAP_MS: f64 = 100.0;
const AUDIO_GAP_MS: f64 = 100.0;
/// Stream time at which the phone sends the reset, s.
const RESET_AT: u64 = 26;

struct Run {
    frames: Vec<MediaFrame>,
    ts: Vec<u8>,
    /// Server frames lost, and those up to just before the reset (the
    /// reset drops the held frames past their new release time).
    lost: u64,
    lost_before_reset: u64,
    /// `latency_ms` and `latency_start_ms` of each stats frame.
    posts: Vec<(Option<u64>, Option<u64>)>,
    /// The ingest's delay as the fake phone got it in `FEEDBACK`
    /// (SWIRL-391), one entry per change.
    phone_latency: Vec<u64>,
}

/// A `start_ms` session (max 10 s with `grow`) with blackouts `outages`
/// (start, length; ms) and the phone's reset at `reset_at` (s).
async fn run(
    name: &str,
    n: u64,
    start_ms: u64,
    grow: bool,
    outages: &[(u64, u64)],
    reset_at: Option<u64>,
) -> Run {
    let mock = MockServer::start().await;
    let control = ControlPlane::mount(&mock, Options::default()).await;
    let id = session_id(3750 + n);
    let key = secret(0x75 + n as u8);
    let mut body = session_json(id, &key, in_a_day());
    body["latency_ms"] = start_ms.into();
    if grow {
        body["latency_max_ms"] = 10_000.into();
    }
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(&mock)
        .await;
    let ingest = TestIngest::start(name, &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.srt_timestamps = TimestampMode::Release;
    })
    .await;
    let srt_addr = ingest.srt_addr.expect("SRT output on");
    let frames = continuous_av(SECS);
    let mut config = phone_config(ingest.addr, id, key, frames.clone());
    config.speed = 1.0;
    // The phone's sender runs at the max when the delay may grow (what
    // `FakePhoneConfig::for_session` does with `latency_max_ms`).
    config.reliability =
        ReliabilityConfig::with_latency(if grow { 10_000 } else { start_ms } * 1000);
    config.tolerate_drops = true;
    config.outages = outages
        .iter()
        .map(|&(at, len)| (Duration::from_millis(at), Duration::from_millis(len)))
        .collect();
    config.latency_resets = reset_at.map(Duration::from_secs).into_iter().collect();
    let stop = Arc::new(AtomicBool::new(false));
    let rec = record(srt_addr, stop.clone());
    let started = Instant::now();
    let phone = tokio::spawn(fake_phone::run(config));
    let mut lost_before_reset = None;
    if let Some(at) = reset_at {
        let before = started + Duration::from_millis(at * 1000 - 500);
        tokio::time::sleep_until(before.into()).await;
        lost_before_reset = Some(ingest.stats.snapshot().frames_lost);
    }
    let report = phone.await.unwrap().expect("fake phone runs");
    // The release delay and the SRT latency.
    tokio::time::sleep(Duration::from_millis(3000)).await;
    stop.store(true, Ordering::SeqCst);
    let ts = tokio::task::spawn_blocking(move || rec.join().unwrap())
        .await
        .unwrap();
    let snap = ingest.stop().await;
    eprintln!(
        "[{name}] phone: dropped {} retransmits {}; server: released {} lost {} late {}",
        report.datagrams_dropped,
        report.retransmits,
        snap.frames_released,
        snap.frames_lost,
        snap.frames_late
    );
    assert_eq!(
        report.datagrams_dropped > 0,
        !outages.is_empty(),
        "the blackout dropped datagrams"
    );
    let posts = control
        .calls(FRAME)
        .iter()
        .map(|f| &f.body["stats"])
        .map(|s| (s["latency_ms"].as_u64(), s["latency_start_ms"].as_u64()))
        .collect();
    Run {
        frames,
        ts,
        lost: snap.frames_lost,
        lost_before_reset: lost_before_reset.unwrap_or(snap.frames_lost),
        posts,
        phone_latency: report.ingest_latency_ms.iter().map(|&(_, ms)| ms).collect(),
    }
}

/// Mean (PTS - media time) in ms of `xs` with media time in `from..to`,
/// and the count.
fn rel(xs: &[(u64, u64)], from: u64, to: u64) -> (f64, usize) {
    let o: Vec<i64> = xs
        .iter()
        .filter(|(t, _)| (from..to).contains(t))
        .map(|(t, p)| *p as i64 - us_to_90k(*t) as i64)
        .collect();
    (
        o.iter().sum::<i64>() as f64 / o.len().max(1) as f64 / 90.0,
        o.len(),
    )
}

/// [`matched`] with a ±100 ms window around a known `off` (90 kHz): the
/// looped fixture repeats payloads every second, and the helper's ±0.5 s
/// window takes a repeat when the budget moved by 5.5 s.
fn near(pes: &[&Pes], frames: &[MediaFrame], kinds: &[FrameType], off: i64) -> Vec<(u64, u64)> {
    let mut out = Vec::new();
    let mut at = 0;
    for f in frames.iter().filter(|f| kinds.contains(&f.frame_type)) {
        let c = us_to_90k(f.ts_us) as i64;
        let found = pes[at..].iter().position(|p| {
            p.data.ends_with(&f.data) && (p.pts.unwrap() as i64 - c - off).abs() < 9_000
        });
        if let Some(i) = found {
            out.push((f.ts_us, pes[at + i].pts.unwrap()));
            at += i + 1;
        }
    }
    out
}

/// PTS steps between consecutive PES of one stream, in TS order, ms.
fn pts_steps_ms(pes: &[&Pes]) -> Vec<f64> {
    pes.windows(2)
        .map(|w| (w[1].pts.unwrap() as i64 - w[0].pts.unwrap() as i64) as f64 / 90.0)
        .collect()
}

/// PTS steps of one stream: never back, and none longer than a frame
/// interval and jitter (`gap_ms`): the release clock takes a grow as one
/// step of the clock (`step_clock`), and the filler bridges it, so the
/// picture freezes but the PTS run on. The muxer clamps a step back, so
/// counting steps back alone proves little.
fn check_pts_steps(kind: &str, pes: &[&Pes], gap_ms: f64) {
    let steps = pts_steps_ms(pes);
    let back = steps.iter().filter(|&&d| d < 0.0).count();
    let big: Vec<_> = steps.iter().copied().filter(|&d| d > gap_ms).collect();
    eprintln!(
        "{kind}: {} PES, {back} PTS steps back, steps over {gap_ms} ms: {big:?}",
        pes.len()
    );
    assert_eq!(back, 0, "{kind}: release-clock PTS never step back");
    assert!(
        big.is_empty(),
        "{kind}: PTS steps over {gap_ms} ms: {big:?}"
    );
}

fn aac_frame_ms(frames: &[MediaFrame]) -> f64 {
    let asc = frames
        .iter()
        .find(|f| f.frame_type == FrameType::AudioConfig)
        .unwrap();
    let rate = AudioSpecificConfig::parse(&asc.data).unwrap().sample_rate();
    f64::from(AAC_FRAME_SAMPLES) * 1000.0 / f64::from(rate)
}

/// The blackout with auto-grow from `start_ms` and the phone's reset at
/// [`RESET_AT`]: the budget grows to 7.5 s and back to the start (the
/// stats, and the phone's `FEEDBACK` value), nothing is lost before the
/// reset, the PTS run on, the output is later by the grow and back on the
/// start after the reset (video from a keyframe, audio from it on), A/V
/// holds.
async fn grows_and_resets(name: &str, n: u64, start_ms: u64) {
    let r = run(name, n, start_ms, true, &[OUTAGE], Some(RESET_AT)).await;
    let budgets: Vec<_> = r.posts.iter().filter_map(|p| p.0).collect();
    eprintln!(
        "stats latency_ms per frame: {budgets:?}\nframes lost before the reset: {}, in all: {}",
        r.lost_before_reset, r.lost
    );
    let grown = *budgets.iter().max().unwrap();
    // Silence (6.25 s and the first packet's way) + 1 s, up to 0.5 s.
    assert_eq!(grown, 7500, "grew to outage + 1 s");
    assert!(
        r.posts.iter().all(|p| p.1 == Some(start_ms)),
        "latency_start_ms"
    );
    assert_eq!(budgets.last(), Some(&start_ms), "back to the start");
    assert_eq!(
        r.lost_before_reset, 0,
        "no frame lost in or after the blackout"
    );
    // The phone sees the delay follow the grow and the reset (SWIRL-391).
    let p = &r.phone_latency;
    let after = phone_grew_and_reset(p, start_ms, grown);
    assert_eq!(p.iter().max(), Some(&grown), "the grown max: {p:?}");
    assert!(
        after.iter().all(|&v| v == start_ms),
        "stays at the start: {p:?}"
    );

    let d = demux(&r.ts).expect("valid TS");
    assert_eq!(d.cc_errors, 0, "continuity counters");
    let video: Vec<_> = d.stream_pes(PID_VIDEO).collect();
    let audio: Vec<_> = d.stream_pes(PID_AUDIO).collect();
    check_pts_steps("video", &video, VIDEO_GAP_MS);
    check_pts_steps("audio", &audio, AUDIO_GAP_MS);

    let vk = [FrameType::VideoKey, FrameType::VideoDelta];
    // Start budget (before the blackout and after the reset), then 5 s
    // more (grown).
    let off0 = matched(&video, &r.frames, &vk, None).1.unwrap();
    let off_grown = off0 + us_to_90k((grown - start_ms) * 1000) as i64;
    let (v0, a0) = (
        near(&video, &r.frames, &vk, off0),
        near(&audio, &r.frames, &[FrameType::Audio], off0),
    );
    let (vg, ag) = (
        near(&video, &r.frames, &vk, off_grown),
        near(&audio, &r.frames, &[FrameType::Audio], off_grown),
    );

    let (outage_end, end) = ((OUTAGE.0 + OUTAGE.1) * 1000, SECS * 1_000_000);
    let (vb, nvb) = rel(&v0, 2_000_000, OUTAGE.0 * 1000 - 1_500_000);
    let (ab, nab) = rel(&a0, 2_000_000, OUTAGE.0 * 1000 - 1_500_000);
    // Grown: from the blackout on (with a 2 s start the grow also delays
    // the last second before it; shorter starts released those already).
    let grown_from = OUTAGE.0 * 1000;
    let (vgr, nvg) = rel(&vg, grown_from, end);
    let (agr, nag) = rel(&ag, grown_from, end);
    // After the reset: frames on the start budget again, captured after
    // the blackout.
    let first_after = *v0
        .iter()
        .find(|(t, _)| *t > outage_end)
        .expect("video after the reset");
    let first_type = r
        .frames
        .iter()
        .find(|f| f.ts_us == first_after.0 && vk.contains(&f.frame_type))
        .unwrap()
        .frame_type;
    let first_audio_pts = a0
        .iter()
        .find(|(t, _)| *t > outage_end)
        .expect("audio after the reset")
        .1;
    let (va, nva) = rel(&v0, first_after.0, end);
    let (aa, naa) = rel(&a0, first_after.0, end);
    let aac = aac_frame_ms(&r.frames);
    eprintln!(
        "before: video latency {vb:.1} ms, A/V {:.2} ms ({nvb}/{nab} frames)\n\
         grown:  video latency {vgr:.1} ms (+{:.1}), A/V {:.2} ms ({nvg}/{nag})\n\
         reset at media {:.2} s, first video {first_type:?}, first audio {:.1} ms after it\n\
         after:  video latency {va:.1} ms ({:+.1} vs before), A/V {:.2} ms ({nva}/{naa})\n\
         one AAC frame {aac:.2} ms",
        ab - vb,
        vgr - vb,
        agr - vgr,
        first_after.0 as f64 / 1e6,
        (first_audio_pts as f64 - first_after.1 as f64) / 90.0,
        va - vb,
        aa - va,
    );
    assert!(nvb > 100 && nab > 150 && nvg > 100 && nag > 150 && nva > 100 && naa > 150);
    assert!(
        ((vgr - vb) - (grown - start_ms) as f64).abs() < 100.0,
        "grown by the reported amount"
    );
    assert!((va - vb).abs() < 100.0, "back on the start budget");
    assert!(((agr - vgr) - (ab - vb)).abs() <= aac, "A/V after the grow");
    assert!(((aa - va) - (ab - vb)).abs() <= aac, "A/V after the reset");
    assert_eq!(
        first_type,
        FrameType::VideoKey,
        "video resumes at a keyframe"
    );
    assert!(
        first_audio_pts >= first_after.1,
        "audio from the keyframe on"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 45 s"]
async fn delay_grows_in_a_blackout_and_jumps_back_on_reset() {
    grows_and_resets("auto-grow", 1, 2000).await;
}

/// The shortest start (SWIRL-374 presets): the 1 s silence floor, not the
/// budget, opens the first grow.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 45 s"]
async fn delay_grows_and_resets_from_0_8_s() {
    grows_and_resets("auto-grow-800", 3, 800).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 45 s"]
async fn delay_grows_and_resets_from_1_s() {
    grows_and_resets("auto-grow-1000", 4, 1000).await;
}

/// A reset at the start budget (no grow; the copies after a first reset
/// are the same): nothing dropped, no keyframe wait, the stream runs on.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 45 s"]
async fn reset_without_a_grow_drops_nothing() {
    let r = run("auto-grow-noop", 5, 2000, true, &[], Some(15)).await;
    assert!(r.posts.iter().all(|p| p == &(Some(2000), Some(2000))));
    assert_eq!(r.lost, 0);
    assert_eq!(r.phone_latency, [2000]);
    let d = demux(&r.ts).expect("valid TS");
    let video: Vec<_> = d.stream_pes(PID_VIDEO).collect();
    let audio: Vec<_> = d.stream_pes(PID_AUDIO).collect();
    check_pts_steps("video", &video, VIDEO_GAP_MS);
    check_pts_steps("audio", &audio, AUDIO_GAP_MS);
    let vk = [FrameType::VideoKey, FrameType::VideoDelta];
    let off0 = matched(&video, &r.frames, &vk, None).1.unwrap();
    let v0 = near(&video, &r.frames, &vk, off0);
    let a0 = near(&audio, &r.frames, &[FrameType::Audio], off0);
    let (n_v, n_a) = (
        r.frames
            .iter()
            .filter(|f| vk.contains(&f.frame_type))
            .count(),
        a0.len(),
    );
    eprintln!("video {}/{n_v} on the start budget, audio {n_a}", v0.len());
    assert!(v0.len() + 5 >= n_v, "every video frame on the start budget");
    let (vb, _) = rel(&v0, 2_000_000, end_us());
    let (ab, _) = rel(&a0, 2_000_000, end_us());
    assert!((ab - vb).abs() <= aac_frame_ms(&r.frames), "A/V");
}

/// After the reset a second blackout grows the budget again, from the
/// start (SWIRL-426: a reset ends the outage episode). A phone reset
/// pressed during a blackout is lost with the other datagrams; the
/// dashboard's reaches the ingest then.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 45 s"]
async fn grows_again_after_a_reset() {
    let second = (30_000, 3_000);
    let r = run(
        "auto-grow-again",
        6,
        2000,
        true,
        &[OUTAGE, second],
        Some(RESET_AT),
    )
    .await;
    let p = &r.phone_latency;
    eprintln!(
        "phone FEEDBACK latency_ms: {p:?}; lost before the reset {}",
        r.lost_before_reset
    );
    assert_eq!(r.lost_before_reset, 0);
    let after = phone_grew_and_reset(p, 2000, 7500);
    assert!(after.windows(2).all(|w| w[0] <= w[1]), "grows again: {p:?}");
    // 3 s silence + 1 s, up to 0.5 s (4.5 s with the first packet's way).
    let last = *after.last().unwrap();
    assert!((4000..=4500).contains(&last), "grew again: {p:?}");
    let d = demux(&r.ts).expect("valid TS");
    check_pts_steps(
        "video",
        &d.stream_pes(PID_VIDEO).collect::<Vec<_>>(),
        VIDEO_GAP_MS,
    );
    check_pts_steps(
        "audio",
        &d.stream_pes(PID_AUDIO).collect::<Vec<_>>(),
        AUDIO_GAP_MS,
    );
}

/// The phone's `FEEDBACK` delays (changes only): the start first, never
/// lower up to `grown` (a `FEEDBACK` may come between grow steps), then the
/// start again (the reset). Returns the values from the reset on.
fn phone_grew_and_reset(p: &[u64], start: u64, grown: u64) -> &[u64] {
    eprintln!("phone FEEDBACK latency_ms: {p:?}");
    assert_eq!(p.first(), Some(&start), "the start delay first: {p:?}");
    let peak = p.iter().position(|&v| v == grown);
    let peak = peak.unwrap_or_else(|| panic!("reached {grown}: {p:?}"));
    let rising = p[..=peak].windows(2).all(|w| w[0] <= w[1]);
    assert!(rising, "no drop before the reset: {p:?}");
    let reset = p[peak..].iter().position(|&v| v == start);
    &p[peak + reset.unwrap_or_else(|| panic!("back to the start: {p:?}"))..]
}

fn end_us() -> u64 {
    SECS * 1_000_000
}

/// The same blackout on a fixed 2 s budget: what the grow saves.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 45 s"]
async fn fixed_delay_loses_the_blackout() {
    let r = run("auto-grow-fixed", 2, 2000, false, &[OUTAGE], None).await;
    eprintln!("fixed 2 s: frames lost {}", r.lost);
    assert!(r.posts.iter().all(|p| p == &(Some(2000), None)));
    assert!(r.lost > 0);
    assert!(
        r.phone_latency.is_empty(),
        "no delay in FEEDBACK without auto-grow"
    );
}
