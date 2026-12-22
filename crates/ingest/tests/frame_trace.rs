//! SWIRL-194: the frame timing traces end to end. A fake phone streams the
//! fixture at real time for about 15 s with every 250th audio frame
//! withheld (`--drop-audio-every 250`: the frame gets its `frame_seq`, but
//! the phone's send filter drops every datagram of it) into an ingest with
//! the packet trace on and the plugin feed's audio stamps in `release`
//! mode, with the sender's frame trace on. Then
//! `scripts/trace/join-frames.py` joins the two traces and must name the
//! phone stage and the withheld frame for each lost audio frame, and the
//! ingest stage for the silent frames that fill those holes.

mod common;

use std::path::Path;
use std::process::Command;

use common::*;
use ingest::fake_phone;
use protocol::FrameType;
use wiremock::MockServer;

fn script() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/trace/join-frames.py")
}

fn python_available() -> bool {
    Command::new("python3")
        .arg("-I")
        .arg("-c")
        .arg("pass")
        .status()
        .is_ok_and(|s| s.success())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn join_names_the_phone_stage_for_every_withheld_audio_frame() {
    if !python_available() {
        eprintln!("python3 not found: join-frames.py part skipped");
        return;
    }
    let mock = MockServer::start().await;
    let id = session_id(194);
    let key = secret(194);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("frame-trace-join", &mock, |c| {
        c.record = false;
        // Real time: the plugin feed's default audio stamps (fills holes).
        c.plugin_audio = ingest::plugin::PluginAudioMode::Release;
    })
    .await;
    let trace_dir = ingest.trace_dir.clone();
    let phone_dir = trace_dir.parent().unwrap().join("phone");

    let clip = fixture_frames();
    let clip_us = clip.iter().map(|f| f.ts_us).max().unwrap();
    let times = (15_000_000 / clip_us + 1) as usize;
    let frames = fake_phone::repeat_av(&clip, 30.0, times);
    let withheld = fake_phone::every_nth_audio(&frames, 250);
    assert!(withheld.len() >= 2, "{} withheld", withheld.len());
    let mut config = phone_config(ingest.addr, id, key, frames.clone());
    config.speed = 1.0;
    config.withhold_frames = withheld.clone();
    config.frame_trace = Some(sender::FrameTraceConfig::new(&phone_dir));
    let report = fake_phone::run(config).await.expect("fake phone runs");
    // Shutdown releases what the jitter buffer still holds and closes the
    // trace with its stats line.
    ingest.stop().await;

    let phone_trace = report.sessions[0]
        .frame_trace
        .clone()
        .expect("phone frame trace");
    let want: Vec<u64> = withheld
        .iter()
        .map(|&i| {
            assert_eq!(frames[i].frame_type, FrameType::Audio);
            report.capture_base_us + frames[i].ts_us
        })
        .collect();
    let out = trace_dir.parent().unwrap().join("join.json");
    let run = Command::new("python3")
        .arg("-I")
        .arg(script())
        .arg("--phone")
        .arg(&phone_trace)
        .arg("--ingest")
        .arg(&trace_dir)
        .arg("--json")
        .arg(&out)
        .output()
        .expect("join-frames.py runs");
    let stdout = String::from_utf8_lossy(&run.stdout);
    eprintln!("{stdout}{}", String::from_utf8_lossy(&run.stderr));
    assert!(run.status.success(), "join-frames.py failed");
    let r: serde_json::Value = serde_json::from_slice(&std::fs::read(&out).unwrap()).unwrap();
    let frame_us = r["audio_frame_us"].as_f64().unwrap();
    assert!(
        (frame_us - 21_333.0).abs() <= 2.0,
        "audio frame {frame_us} us"
    );
    let events = r["events"].as_array().unwrap();
    for &ts in &want {
        // The phone stage names the withheld frame, one frame early (-21.3 ms).
        let phone: Vec<_> = events
            .iter()
            .filter(|e| {
                e["stage"] == "phone"
                    && e["missing"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|m| m["capture_ts"] == ts)
            })
            .collect();
        assert_eq!(phone.len(), 1, "phone event for capture_ts {ts}:\n{stdout}");
        let e = phone[0];
        assert_eq!(e["kind"], "dropped");
        let shift = e["shift_ms"].as_f64().unwrap();
        assert!((shift + 21.333).abs() < 0.5, "{e}");
        let m = e["missing"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["capture_ts"] == ts)
            .unwrap();
        assert!(
            m["reason"]
                .as_str()
                .unwrap()
                .starts_with("every first send dropped by the send filter"),
            "{m}"
        );
        assert!(
            m["frame_seq"].is_u64(),
            "the withheld frame got a frame_seq"
        );
        // No later stage counts it again, and the ingest fills the hole at
        // the frame after it.
        let after = &e["frame"]["capture_ts"];
        assert!(
            !events.iter().any(|x| x["stage"] == "network"
                && x["missing"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|m| m["capture_ts"] == ts)),
            "counted once"
        );
        let fill: Vec<_> = events
            .iter()
            .filter(|x| {
                x["stage"] == "ingest"
                    && x["kind"] == "filled"
                    && &x["frame"]["capture_ts"] == after
            })
            .collect();
        assert_eq!(fill.len(), 1, "ingest fill after {ts}:\n{stdout}");
        assert!((fill[0]["shift_ms"].as_f64().unwrap() - 21.333).abs() < 0.5);
    }
    // Nothing the sender itself dropped.
    assert!(
        !events.iter().any(
            |e| e["missing"].as_array().unwrap().iter().any(|m| m["reason"]
                .as_str()
                .unwrap()
                .starts_with("dropped by the sender"))
        ),
        "{stdout}"
    );
    let stages: Vec<_> = r["stages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["stage"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(stages, ["phone", "network", "ingest"]);
    assert_eq!(r["ingest_audio_ts"], "plugin stamps");
}
