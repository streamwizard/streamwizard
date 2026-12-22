//! SWIRL-201: the fake phone streams to the real ingest over two shaped
//! links (userspace relays, `FakePhoneConfig::links`): Wi-Fi at 20 ms and
//! cellular at 80 ms one way, ephemeral ports. Each link has an outage in
//! turn (the video link first, then the other one); the other link has
//! enough capacity, so no frame is lost or late.

mod common;

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use common::*;
use ingest::fake_phone::{self, LinkShape};
use protocol::LinkKind;
use wiremock::MockServer;

/// Runs the stream and returns the video shares (permille) of Wi-Fi and
/// cellular.
async fn two_links(name: &str, n: u64, wifi: &str, cell: &str) -> (u32, u32) {
    let mock = MockServer::start().await;
    let (id, key) = (session_id(0x2010 + n), secret(0x60 + n as u8));
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start(name, &mock, |_| {}).await;
    // About 10 s of the fixture in real time.
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 2);
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    config.seed = 7 + n;
    config.links = vec![wifi.parse().unwrap(), cell.parse().unwrap()];
    let report = fake_phone::run(config).await.expect("fake phone runs");
    let s = ingest.stop().await;
    for l in &report.links {
        eprintln!("{l:?}");
    }
    eprintln!(
        "phone frames {}, retransmits {}, nacks {}; ingest released {}, lost {}, late {}",
        report.frames_sent,
        report.retransmits,
        report.nacks,
        s.frames_released,
        s.frames_lost,
        s.frames_late
    );
    assert_eq!(report.links.len(), 2);
    assert_eq!(report.links[0].kind, LinkKind::Wifi);
    assert_eq!(report.links[1].kind, LinkKind::Cellular);
    for l in &report.links {
        assert!(l.shaper.outage_up > 0, "the outage hit link {}", l.link_id);
        let st = l.stats.expect("link stats");
        assert!(st.datagrams_sent > 0 && st.rtt_samples > 0, "{st:?}");
    }
    let wifi = report.links[0].stats.unwrap();
    let cell = report.links[1].stats.unwrap();
    assert!(
        wifi.srtt_us >= 20_000 && cell.srtt_us >= 80_000 && wifi.srtt_us < cell.srtt_us,
        "{wifi:?} {cell:?}"
    );
    assert!(
        report.retransmits > 0,
        "the outage on the video link was repaired"
    );
    assert_eq!(s.frames_lost, 0, "{s:?}");
    assert_eq!(s.frames_late, 0, "{s:?}");
    assert_eq!(s.frames_released, report.frames_sent, "{s:?}");
    (wifi.video_share_permille, cell.video_share_permille)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_shaped_links_ride_out_an_outage_on_each() {
    let (wifi, cell) = two_links(
        "links-two",
        1,
        "wifi,delay=20,jitter=2,outage=2.5+1.5",
        "cell,delay=80,jitter=5,outage=6+1.5",
    )
    .await;
    // Without loss only an outage cuts an allowance (it recovers within
    // about 0.5 s); with equal allowances the faster link has more free
    // room (less in flight per byte sent), so it carries most video.
    assert!(
        wifi > cell,
        "the video goes on the faster link outside its outage"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_shaped_links_with_loss_and_a_rate_cap() {
    // No check of which link leads (SWIRL-320): `Auto` puts video on the
    // calm link with the most free room, not the lowest RTT (§4.6). Loss of
    // 1 % or more halves a link's allowance at each new NACK, at most once
    // per its base RTT (Wi-Fi more often than cellular), and Wi-Fi's 1 %
    // sits on that threshold: measured splits 463-623 per mille either way
    // round. Both links carry a real part of the video originals, more than
    // keyframe copies alone (about 9 % of the video) would give.
    let (wifi, cell) = two_links(
        "links-lossy",
        2,
        "wifi,delay=20,jitter=5,loss=1,rate=8000,outage=3+1",
        "cell,delay=80,loss=2,rate=8000,outage=6.5+1",
    )
    .await;
    assert!(
        wifi >= 200 && cell >= 200,
        "video share wifi {wifi}, cell {cell}"
    );
}

/// When the fake phone changes the shares (real time from the stream
/// start, which is media time at speed 1).
const SHARES_CHANGE: Duration = Duration::from_secs(5);

/// SWIRL-212: manual link shares end to end. The fake phone's real sender
/// streams over two shaped links (20 and 50 ms one way) with shares 90/10,
/// then 50/50 from 5 s on. The ingest's packet trace shows the video
/// originals per `link_id` in that ratio (within 3 percentage points), and
/// no frame is lost or late although the video now crosses two paths of
/// different delay.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn manual_link_shares_split_the_video_at_the_ingest() {
    let mock = MockServer::start().await;
    let (id, key) = (session_id(0x2120), secret(0x72));
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("links-shares", &mock, |_| {}).await;
    let trace_dir = ingest.trace_dir.clone();
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 2);
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    config.seed = 212;
    config.links = vec![
        "wifi,delay=20,jitter=2".parse().unwrap(),
        "cell,delay=50,jitter=2".parse().unwrap(),
    ];
    config.link_shares = vec![
        (Duration::ZERO, vec![(0, 90), (1, 10)]),
        (SHARES_CHANGE, vec![(0, 50), (1, 50)]),
    ];
    let report = fake_phone::run(config).await.expect("fake phone runs");
    let s = ingest.stop().await;
    eprintln!(
        "phone frames {}, retransmits {}; ingest released {}, lost {}, late {}",
        report.frames_sent, report.retransmits, s.frames_released, s.frames_lost, s.frames_late
    );
    assert_eq!((s.frames_lost, s.frames_late), (0, 0), "{s:?}");
    assert_eq!(s.frames_released, report.frames_sent, "{s:?}");

    // Video DATA per seq as the ingest received it: the links it came on
    // and its media time.
    let files: Vec<_> = std::fs::read_dir(&trace_dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(files.len(), 1, "{files:?}");
    let text = std::fs::read_to_string(&files[0]).unwrap();
    let mut seqs: BTreeMap<u64, (BTreeSet<u64>, u64)> = BTreeMap::new();
    for v in text
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
    {
        let video = matches!(v["frame_type"].as_str(), Some("video_key" | "video_delta"));
        if v["dir"] != "in" || v["type"] != "DATA" || v["verdict"] != "ok" || !video {
            continue;
        }
        let (Some(seq), Some(link), Some(ts)) = (
            v["seq"].as_u64(),
            v["link_id"].as_u64(),
            v["capture_ts"].as_u64(),
        ) else {
            continue;
        };
        let e = seqs.entry(seq).or_default();
        e.0.insert(link);
        e.1 = ts.saturating_sub(report.capture_base_us);
    }
    // An original that came on one link only (a retransmit goes on both).
    let split = |from: Duration, to: Duration| {
        let (mut l0, mut l1, mut both) = (0u64, 0u64, 0u64);
        for (links, t) in seqs.values() {
            if !(from.as_micros() as u64..to.as_micros() as u64).contains(t) {
                continue;
            }
            match links.iter().copied().collect::<Vec<_>>()[..] {
                [0] => l0 += 1,
                [1] => l1 += 1,
                _ => both += 1,
            }
        }
        eprintln!("{from:?}..{to:?}: link 0 {l0}, link 1 {l1}, on both {both}");
        assert!(l0 + l1 > 100, "{l0} {l1}");
        assert!(both * 20 < l0 + l1, "few retransmits: {both}");
        l0 as f64 / (l0 + l1) as f64
    };
    let first = split(
        Duration::from_millis(300),
        SHARES_CHANGE - Duration::from_millis(100),
    );
    assert!((first - 0.9).abs() <= 0.03, "90/10 gave {first:.3}");
    let second = split(
        SHARES_CHANGE + Duration::from_millis(200),
        Duration::from_millis(9_800),
    );
    assert!((second - 0.5).abs() <= 0.03, "50/50 gave {second:.3}");

    // The phone's own numbers say the same.
    let wifi = report.links[0].stats.expect("link stats");
    let cell = report.links[1].stats.expect("link stats");
    let share = wifi.video_sent as f64 / (wifi.video_sent + cell.video_sent) as f64;
    assert!((0.6..0.8).contains(&share), "{share} {wifi:?} {cell:?}");
}

/// SWIRL-37: a per-link limit end to end. The fake phone's real sender
/// streams over two shaped links under the automatic split, cellular the
/// faster one (10 ms one way, Wi-Fi 30 ms) but limited to 10 % of the
/// video; Wi-Fi has an outage of 1.5 s from 4 s on (`UseFully`: cellular
/// carries everything then). The ingest's packet trace shows at most about
/// 10 % of the video datagrams on cellular outside the outage and nearly
/// all of them during it; no frame is lost or late.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_link_limit_holds_at_the_ingest_and_lifts_when_alone() {
    let mock = MockServer::start().await;
    let (id, key) = (session_id(0x2370), secret(0x37));
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("links-limit", &mock, |_| {}).await;
    let trace_dir = ingest.trace_dir.clone();
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 2);
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    config.seed = 37;
    config.links = vec![
        "wifi,delay=30,jitter=2,outage=4+1.5".parse().unwrap(),
        "cell,delay=10,jitter=2".parse().unwrap(),
    ];
    config.link_limits = Some((vec![(1, 10)], sender::WhenAlone::UseFully));
    let report = fake_phone::run(config).await.expect("fake phone runs");
    let s = ingest.stop().await;
    eprintln!(
        "phone frames {}, retransmits {}; ingest released {}, lost {}, late {}",
        report.frames_sent, report.retransmits, s.frames_released, s.frames_lost, s.frames_late
    );
    assert_eq!((s.frames_lost, s.frames_late), (0, 0), "{s:?}");
    assert_eq!(s.frames_released, report.frames_sent, "{s:?}");

    // Video DATA datagrams as the ingest received them: (media time, link).
    let files: Vec<_> = std::fs::read_dir(&trace_dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(files.len(), 1, "{files:?}");
    let text = std::fs::read_to_string(&files[0]).unwrap();
    let mut arrivals: Vec<(u64, u64)> = Vec::new();
    for v in text
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
    {
        let video = matches!(v["frame_type"].as_str(), Some("video_key" | "video_delta"));
        if v["dir"] != "in" || v["type"] != "DATA" || v["verdict"] != "ok" || !video {
            continue;
        }
        if let (Some(link), Some(ts)) = (v["link_id"].as_u64(), v["capture_ts"].as_u64()) {
            arrivals.push((ts.saturating_sub(report.capture_base_us), link));
        }
    }
    let share = |from_ms: u64, to_ms: u64| {
        let (mut cell, mut all) = (0u64, 0u64);
        for &(t, link) in &arrivals {
            if (from_ms * 1000..to_ms * 1000).contains(&t) {
                all += 1;
                cell += u64::from(link == 1);
            }
        }
        eprintln!("{from_ms}..{to_ms} ms: cellular {cell} of {all}");
        assert!(all > 20, "{all}");
        cell as f64 / all as f64
    };
    let before = share(1_000, 3_900);
    let alone = share(4_500, 5_400);
    let after = share(6_500, 9_800);
    eprintln!("cellular share: before {before:.3}, alone {alone:.3}, after {after:.3}");
    assert!(before <= 0.12, "{before}");
    assert!(after <= 0.12, "{after}");
    assert!(alone >= 0.9, "{alone}");
    let cell = report.links[1].stats.expect("link stats");
    assert_eq!(cell.limit_percent, 10, "{cell:?}");
}

#[test]
fn link_spec_round_trip() {
    let l: LinkShape = "cell,delay=80,loss=2,outage=30+15".parse().unwrap();
    assert_eq!(l.kind, LinkKind::Cellular);
    assert_eq!(l.delay, Duration::from_millis(80));
}
