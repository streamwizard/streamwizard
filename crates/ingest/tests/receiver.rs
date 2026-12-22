//! SWIRL-19: the receiver against a wiremock rest-api and a fake phone over
//! real localhost UDP.

mod common;

use std::collections::BTreeSet;
use std::time::{Duration, Instant};

use base64::Engine as _;
use common::*;
use ingest::fake_phone;
use time::OffsetDateTime;
use tokio::net::UdpSocket;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};
#[path = "receiver/path_check.rs"]
mod path_check;
#[path = "receiver/session_end.rs"]
mod session_end;
#[path = "receiver/sessions.rs"]
mod sessions;

/// Streams the fixture and returns the server stats after shutdown.
async fn stream_fixture(
    ingest: &TestIngest,
    id: ingest::session::SessionId,
    secret: [u8; 32],
    loss: f64,
    drop_first_data: u64,
    rebind_after: Option<usize>,
) -> fake_phone::FakePhoneReport {
    let frames = fixture_frames();
    let n = frames.len() as u64;
    let mut config = phone_config(ingest.addr, id, secret, frames);
    config.loss = loss;
    config.drop_first_data = drop_first_data;
    config.seed = 19;
    config.rebind_after_frames = rebind_after;
    let report = fake_phone::run(config).await.expect("fake phone runs");
    // Every frame is released at its playout time, before shutdown.
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().frames_released
            >= n)
        .await,
        "all {n} frames released: {:?} / phone {report:?}",
        stats.snapshot()
    );
    report
}

fn assert_recording_matches_fixture(dir: &std::path::Path) {
    let video_in = fixture("av.h264");
    let video_out = std::fs::read(dir.join("feed0.h264")).expect("video recorded");
    assert_eq!(video_out.len(), video_in.len(), "video size");
    assert!(
        video_out == video_in,
        "video bytes (parameter sets included) identical to the input"
    );

    let audio_in = fixture("av.aac");
    let audio_out = std::fs::read(dir.join("feed0.aac")).expect("audio recorded");
    assert_eq!(
        adts_payloads(&audio_out),
        adts_payloads(&audio_in),
        "AAC access units identical"
    );

    for (out, input) in [("feed0.h264", "av.h264"), ("feed0.aac", "av.aac")] {
        let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
        match (ffprobe(&dir.join(out)), ffprobe(&fixtures.join(input))) {
            (Some(got), Some(want)) => {
                assert_eq!(got, want, "ffprobe codec and frame count of {out}")
            }
            _ => eprintln!("ffprobe not on PATH; skipping the decode check of {out}"),
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fake_phone_stream_with_loss_is_recorded_exactly() {
    let mock = MockServer::start().await;
    let id = session_id(1);
    let key = secret(1);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("e2e", &mock, |_| {}).await;

    let started = Instant::now();
    let report = stream_fixture(&ingest, id, key, 0.05, 0, None).await;
    let dir = ingest.recording_dir();
    let trace_dir = ingest.trace_dir.clone();
    let s = ingest.stop().await;
    eprintln!(
        "phone: {report:?}\nserver: {s:?}\ntook {:?}",
        started.elapsed()
    );

    assert!(report.datagrams_dropped > 0, "loss was injected");
    assert!(
        report.retransmits > 0 && report.nacks > 0,
        "losses were repaired by NACK"
    );
    check_overhead(&report);
    assert_eq!(s.lookups, 1, "one lookup for the session");
    assert_eq!(s.sessions_started, 1);
    assert_eq!(s.sessions_stopped, 1, "the phone's stop ended it");
    assert_eq!((s.frames_lost, s.frames_late), (0, 0));
    assert_eq!(s.auth_failed, 0);
    assert_recording_matches_fixture(&dir);
    assert!(
        dir.file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with(&id.to_string()),
        "recording named after the session"
    );
    check_trace(&trace_dir, &key);
}

/// Retransmits stay close to the injected loss (SWIRL-95: the old
/// one-RTO tail probe resent the newest packet between almost every two
/// frames on localhost).
fn check_overhead(report: &fake_phone::FakePhoneReport) {
    assert!(
        report.retransmits as f64 <= 1.5 * report.datagrams_dropped as f64 + 3.0,
        "retransmits {} for {} dropped datagrams: {report:?}",
        report.retransmits,
        report.datagrams_dropped
    );
    assert!(report.tail_probes <= 3, "{report:?}");
}

/// DATA packets of the fixture up to and including the first keyframe.
fn packets_through_first_keyframe() -> u64 {
    let frames = fixture_frames();
    let key = frames
        .iter()
        .position(|f| f.frame_type == protocol::FrameType::VideoKey)
        .expect("a keyframe");
    frames[..=key]
        .iter()
        .map(|f| f.data.len().div_ceil(protocol::MAX_FRAGMENT_PAYLOAD) as u64)
        .sum()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lost_stream_start_is_recovered_from_first_seq() {
    // Everything up to and including the first keyframe (both config
    // frames too) is dropped on its first send, on top of 5 % loss. The
    // ingest knows the first seq from LINK_HELLO and NACKs it, so the
    // recording is still identical to the input.
    let mock = MockServer::start().await;
    let id = session_id(10);
    let key = secret(10);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("start-loss", &mock, |c| c.trace_dir = None).await;
    let drop = packets_through_first_keyframe();
    assert!(drop >= 3, "configs and keyframe: {drop} packets");
    let report = stream_fixture(&ingest, id, key, 0.05, drop, None).await;
    let dir = ingest.recording_dir();
    let s = ingest.stop().await;
    eprintln!("dropped first {drop} DATA\nphone: {report:?}\nserver: {s:?}");
    assert!(report.datagrams_dropped >= drop);
    assert!(report.retransmits >= drop, "the start was retransmitted");
    check_overhead(&report);
    assert_eq!((s.frames_lost, s.frames_late), (0, 0));
    assert_eq!(s.keyframe_requests, 0, "the first keyframe arrived");
    assert_recording_matches_fixture(&dir);
}

/// The trace holds headers and stats only: known keys, no secret in any
/// encoding, no payload.
fn check_trace(trace_dir: &std::path::Path, key: &[u8; 32]) {
    let files: Vec<_> = std::fs::read_dir(trace_dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(files.len(), 1, "{files:?}");
    let text = std::fs::read_to_string(&files[0]).unwrap();
    let allowed: BTreeSet<&str> = [
        "ts_us",
        "dir",
        "link_id",
        "addr",
        "type",
        "tx_counter",
        "seq",
        "size",
        "verdict",
        "stats",
        "truncated",
        // SWIRL-194: the media header of authentic DATA and the frame lines.
        "frame_type",
        "capture_ts",
        "frame_seq",
        "frag_index",
        "frag_count",
        "ev",
        "feed",
        "now_us",
        "release_us",
        "pts",
        "stamp_us",
        "fill",
        "first_frame_seq",
        "count",
    ]
    .into();
    let mut lines = 0;
    let mut data_in = 0;
    let mut out = 0;
    let mut stats = None;
    for line in text.lines() {
        let v: serde_json::Value = serde_json::from_str(line).expect("each line is JSON");
        let obj = v.as_object().expect("each line is an object");
        for (k, val) in obj {
            assert!(allowed.contains(k.as_str()), "unexpected trace field {k}");
            if k != "stats" {
                assert!(
                    val.is_number()
                        || val.as_str().is_some_and(|s| s.len() <= 48)
                        || val.is_boolean()
                        || val.is_null(),
                    "field {k} is a short scalar: {val}"
                );
            }
        }
        if obj.get("type").and_then(|t| t.as_str()) == Some("DATA") && obj["dir"] == "in" {
            data_in += 1;
            assert!(obj["seq"].is_number());
            if obj["verdict"] == "ok" {
                assert!(obj["frame_type"].is_string() && obj["capture_ts"].is_number());
            }
        }
        if obj.get("dir").and_then(|d| d.as_str()) == Some("out") {
            out += 1;
        }
        if let Some(s) = obj.get("stats") {
            stats = Some(s.clone());
        }
        lines += 1;
    }
    assert!(
        lines > 100 && data_in > 100 && out > 10,
        "trace has traffic both ways"
    );
    let stats = stats.expect("final stats line");
    assert_eq!(stats["reason"], "stopped", "the phone's stop ended it");
    assert!(stats["frames_released"].as_u64().unwrap() > 0);
    let hex: String = key.iter().map(|b| format!("{b:02x}")).collect();
    for needle in [
        hex.clone(),
        hex.to_uppercase(),
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(key),
        base64::engine::general_purpose::STANDARD.encode(key),
        format!("{:?}", &key[..8])
            .trim_matches(['[', ']'])
            .to_owned(),
    ] {
        assert!(
            !text.contains(&needle),
            "trace must not contain the secret ({needle})"
        );
    }
}
