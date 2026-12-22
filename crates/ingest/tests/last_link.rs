//! SWIRL-41: last-link survival end to end (§6 point 3). The real ingest,
//! the adaptive fake phone (the app's sender) and the throttle proxy on its
//! only link: free, then squeezed to 700 kbit/s (above the 500 kbit/s video
//! floor) for 20 s, then free again. The bitrate control cuts to what fits,
//! the picture keeps moving and the feed never goes Down, so no BRB. Frames
//! count as the outputs show them (SWIRL-492): after a video gap nothing is
//! shown until the next keyframe.
//!
//! Under the floor the stream is not watchable; switching to BRB then is
//! the auto switcher's job (§14, from the session stats' `kbps`), not this
//! test's.
//!
//! About 40 s of real time, so ignored by default. Run it with
//! `cargo test --release -p ingest --test last_link -- --ignored --nocapture`.

mod common;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::throttle::{Throttle, ThrottleConfig};
use common::*;
use ingest::fake_phone::{self, AdaptiveVideo};
use ingest::live::{VideoEvent, VideoHook};
use ingest::outage::{FeedHealth, OutageHook};
use protocol::ReliabilityConfig;
use wiremock::MockServer;

struct Run {
    /// Feed states the outage machine reached, in order.
    states: Vec<FeedHealth>,
    /// Longest gap between shown frames while squeezed.
    squeezed_video_gap: Duration,
    /// Shown frames while squeezed.
    squeezed_frames: usize,
    /// Shown frames after the squeeze lifted.
    frames_after: usize,
}

async fn squeezed_last_link(throttle_bps: u64) -> Run {
    const FREE_BPS: u64 = 20_000_000;
    let (squeeze_at, lift_at) = (Duration::from_secs(6), Duration::from_secs(26));
    let mock = MockServer::start().await;
    let (id, key) = (session_id(4100), secret(141));
    mock_session(&mock, id, &key, in_a_day()).await;
    let states: Arc<Mutex<Vec<FeedHealth>>> = Arc::default();
    let video: Arc<Mutex<Vec<Instant>>> = Arc::default();
    let (outage_hook, video_hook) = {
        let (s, v) = (states.clone(), video.clone());
        (
            OutageHook(Arc::new(move |_, t| s.lock().unwrap().push(t.to))),
            VideoHook(Arc::new({
                let gap = Mutex::new(false);
                move |feed, ev| {
                    let mut gap = gap.lock().unwrap();
                    match (feed, ev) {
                        (0, VideoEvent::Gap) => *gap = true,
                        (0, VideoEvent::Frame { key }) => {
                            *gap &= !key;
                            if !*gap {
                                v.lock().unwrap().push(Instant::now());
                            }
                        }
                        _ => {}
                    }
                }
            })),
        )
    };
    let ingest = TestIngest::start("last-link", &mock, |c| {
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
        c.reliability = ReliabilityConfig::with_latency(2_000_000);
        c.outage_hook = Some(outage_hook);
        c.video_hook = Some(video_hook);
    })
    .await;
    let throttle = Throttle::start(
        ingest.addr,
        ThrottleConfig {
            rate_bps: FREE_BPS,
            queue: Duration::from_millis(500),
            delay: Duration::from_millis(15),
            seed: 41,
            ..ThrottleConfig::default()
        },
    )
    .await;
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 8); // 40 s of media
    let mut config = phone_config(throttle.addr, id, key, frames);
    config.speed = 1.0;
    config.reliability = ReliabilityConfig::with_latency(2_000_000);
    config.adaptive = Some(AdaptiveVideo {
        start_kbps: 2_000,
        ..AdaptiveVideo::default()
    });
    config.tolerate_drops = true;
    let phone = tokio::spawn(fake_phone::run(config));
    let t0 = Instant::now();
    tokio::time::sleep_until((t0 + squeeze_at).into()).await;
    throttle.set_rate(throttle_bps);
    let squeezed = Instant::now();
    tokio::time::sleep_until((t0 + lift_at).into()).await;
    throttle.set_rate(FREE_BPS);
    let lifted = Instant::now();
    phone.await.unwrap().expect("fake phone runs");
    ingest.stop().await;

    let states = states.lock().unwrap().clone();
    let video = video.lock().unwrap();
    let during: Vec<Instant> = video
        .iter()
        .copied()
        .filter(|t| (squeezed..lifted).contains(t))
        .collect();
    let squeezed_video_gap = std::iter::once(squeezed)
        .chain(during.iter().copied())
        .chain(std::iter::once(lifted))
        .collect::<Vec<_>>()
        .windows(2)
        .map(|w| w[1] - w[0])
        .max()
        .unwrap();
    let run = Run {
        states,
        squeezed_video_gap,
        squeezed_frames: during.len(),
        frames_after: video.iter().filter(|t| **t > lifted).count(),
    };
    eprintln!(
        "{} kbit/s: states {:?}, {} frames shown squeezed, longest gap {:?}, {} shown after",
        throttle_bps / 1000,
        run.states,
        run.squeezed_frames,
        run.squeezed_video_gap,
        run.frames_after
    );
    run
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "about 40 s of real time"]
async fn last_link_above_the_floor_stays_live() {
    let r = squeezed_last_link(700_000).await;
    assert!(
        !r.states.contains(&FeedHealth::Down),
        "never Down: {:?}",
        r.states
    );
    assert!(
        r.squeezed_frames > 300,
        "the picture keeps moving: {}",
        r.squeezed_frames
    );
    assert!(
        r.frames_after > 200,
        "video after the lift: {}",
        r.frames_after
    );
}
