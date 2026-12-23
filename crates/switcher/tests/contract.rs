//! Contract fixtures shared with the streamwizard repository (§17.9).
//! `tests/fixtures/contract/` here is the source; the streamwizard repo
//! keeps a copy (`apps/rest-api/src/modules/auto-switcher/switcher-contract/`)
//! that its `bun test` checks with Zod and compares with this one.
//!
//! Files the service reads (consumer frames, config answers, OBS answers)
//! are parsed here with the service's own code. Files it writes (command
//! bodies, a transition body, status payloads) are built here and must
//! equal the file; `UPDATE_CONTRACT=1 cargo test -p switcher --test
//! contract` rewrites them (then copy them to the other repository).

use std::path::PathBuf;

use serde_json::{Value, json};
use switcher::configs;
use switcher::feed::{self, Event};
use switcher::obs::{self, WarningSource};
use switcher::rest::RestError;
use switcher::status::{self, View};
use switcher_core::sim::Sim;
use switcher_core::{
    ChatNotice, CmdError, EndReason, FeedState, Input, Reason, Sample, SceneRef, Transition,
};

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/contract")
}

fn read(name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(dir().join(name)).unwrap()).unwrap()
}

/// What the code emits must equal the fixture.
fn emitted(name: &str, value: Value) {
    let path = dir().join(name);
    if std::env::var_os("UPDATE_CONTRACT").is_some() {
        std::fs::write(&path, serde_json::to_string_pretty(&value).unwrap() + "\n").unwrap();
    }
    assert_eq!(
        value,
        read(name),
        "{name} differs from what the switcher emits; UPDATE_CONTRACT=1 rewrites it \
         (then copy it to the streamwizard repo)"
    );
}

fn scene(n: u32, name: &str) -> SceneRef {
    SceneRef {
        uuid: format!("10000000-0000-4000-8000-{n:012}"),
        name: name.into(),
    }
}

#[test]
fn consumer_frames_parse() {
    let f = read("consumer-frames.json");
    let parse = |k: &str| feed::parse(&f[k].to_string()).unwrap().unwrap();
    for k in ["ingest_stats", "ingest_stats_now"] {
        let (user, Event::Input(Input::Sample(s) | Input::SampleNow(s), None)) = parse(k) else {
            panic!("{k}");
        };
        assert_eq!(user, "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d");
        assert_eq!(s.latency_ms, Some(2000.0));
    }
    let (_, Event::Input(Input::Sample(s), _)) = parse("ingest_stats") else {
        panic!()
    };
    assert_eq!(
        (s.feed_state, s.fps, s.links_alive),
        (Some(FeedState::Live), Some(30.0), Some(2.0))
    );
    assert_eq!(
        parse("ingest_session_ended").1,
        Event::Input(
            Input::SessionEnded {
                session_id: "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d".into(),
                reason: Some(EndReason::Stopped)
            },
            None
        )
    );
    assert_eq!(parse("auto_switcher_config").1, Event::Reload);
    assert_eq!(
        parse("obs_scene_changed").1,
        Event::Input(
            Input::SceneChanged(scene(4, "BRB")),
            Some(1_797_336_000_250)
        )
    );
    assert_eq!(
        parse("obs_instance_lifecycle").1,
        Event::Input(Input::ObsStarted, Some(1_797_336_000_000))
    );
}

#[test]
fn config_answers_parse() {
    let list = read("configs-answer.json")["configs"]
        .as_array()
        .unwrap()
        .clone();
    let (ok, bad) = configs::parse_all(list);
    assert!(bad.is_empty());
    let a = &ok["6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"];
    assert_eq!(a.core.live_scenes[1].name, "", "a null name");
    assert_eq!(a.core.settings.min_scene_time_s, 8.0);
    assert_eq!(
        a.hold.as_ref().unwrap().expires_ms(),
        Some(1_797_339_600_000)
    );
    assert!(a.core.warning_source);
    assert_eq!(
        a.warning.as_ref().unwrap().name.as_deref(),
        Some("Unstable connection")
    );
    assert_eq!(a.core.auto_stop_minutes, Some(10));
    // The outage goes back to rest-api as it came.
    assert_eq!(
        json!({ "outage": a.outage.as_ref().unwrap() }),
        read("outage.json")
    );
    let b = &ok["5f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"];
    assert!(b.core.low_scene.is_none() && b.hold.is_none() && !b.core.warning_source);
    assert_eq!(b.outage, None);
    assert_eq!(b.core.settings.max_drop_pct, 0.5);
}

#[test]
fn obs_answers_map_to_the_engine() {
    let f = read("obs-answers.json");
    let first = |k: &str| f[k]["results"][0].clone();
    assert_eq!(obs::read_answer(first("read")), Ok(scene(4, "BRB")));
    let set = |k: &str| obs::set_answer(1, Ok(first(k)));
    assert_eq!(
        set("set_ok"),
        vec![Input::CommandDone {
            id: 1,
            result: Ok(())
        }]
    );
    assert_eq!(
        set("scene_guard"),
        vec![
            Input::SceneChanged(scene(9, "Chatting")),
            Input::CommandDone {
                id: 1,
                result: Err(CmdError::SceneGuard)
            }
        ]
    );
    let err = |k: &str| match set(k).as_slice() {
        [Input::CommandDone { result: Err(e), .. }] => *e,
        other => panic!("{k}: {other:?}"),
    };
    assert_eq!(err("scene_guard_unknown"), CmdError::SceneGuard);
    assert_eq!(err("timeout"), CmdError::Unknown);
    assert_eq!(err("missing"), CmdError::Missing);
    assert_eq!(err("skipped"), CmdError::Unreachable);
    assert_eq!(
        obs::stop_answer(first("not_streaming")),
        Err(CmdError::NotStreaming)
    );
    let warning = WarningSource {
        uuid: None,
        name: Some("Unstable connection".into()),
    };
    assert_eq!(obs::item_id(&first("scene_items"), &warning), Some(7));
    let status = |code: u16, k: &str| {
        let e = f[k]["error"].as_str().map(str::to_owned);
        obs::call_error(&RestError::Status(code, e))
    };
    assert_eq!(status(409, "obs_not_running_409"), CmdError::ObsNotRunning);
    assert_eq!(status(504, "node_timeout_504"), CmdError::Unknown);
    assert_eq!(status(503, "node_busy_503"), CmdError::Unreachable);
}

#[test]
fn command_bodies_are_the_contract() {
    let (brb, live) = (scene(4, "BRB"), scene(1, "Live"));
    let not_canonical = SceneRef {
        uuid: "{0D4E-old-style}".into(),
        name: "Old".into(),
    };
    let upper = SceneRef {
        uuid: "ABCDEF00-0000-4000-8000-000000000004".into(),
        name: "BRB".into(),
    };
    let body = |c: Value| json!({"commands": [c]});
    emitted(
        "obs-command-bodies.json",
        json!({
            "read": body(obs::read_command()),
            "set_guarded": body(obs::set_command(&live, Some(&brb))),
            "set_unguarded_not_canonical": body(obs::set_command(&live, Some(&not_canonical))),
            "set_unguarded_upper_case": body(obs::set_command(&live, Some(&upper))),
            "warning_items": body(obs::items_command(&live)),
            "warning_show": body(obs::item_command(&live, 7, true)),
            "stop": body(obs::stop_command()),
        }),
    );
}

fn transition() -> Transition {
    Transition {
        at_ms: 0,
        from: Some(scene(1, "Live")),
        to: Some(scene(4, "BRB")),
        reason: Reason::AutoOffline,
        chat: Some(ChatNotice::Offline),
        stream_key_id: Some("8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d".into()),
        session_id: Some("7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d".into()),
        label: Some("Camera 1".into()),
        kbps: Some(0.0),
        rtt_ms: None,
        drop_pct: Some(0.0),
    }
}

#[test]
fn the_transition_body_is_the_contract() {
    let id = uuid::Uuid::parse_str("4a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d").unwrap();
    emitted(
        "transition.json",
        switcher::runner::transition_body(&transition(), id, 1_797_336_000_000),
    );
}

#[test]
fn status_payloads_are_the_contract() {
    let list = read("configs-answer.json")["configs"]
        .as_array()
        .unwrap()
        .clone();
    let (ok, _) = configs::parse_all(list);
    let good = || Sample {
        session_id: "s1".into(),
        node_id: None,
        stream_key_id: Some("cam".into()),
        label: Some("Camera 1".into()),
        kbps: Some(2500.0),
        rtt_ms: Some(60.0),
        drop_pct: Some(0.0),
        latency_ms: Some(2000.0),
        ms_rcv_buf: Some(2000.0),
        feed_state: Some(FeedState::Live),
        fps: Some(30.0),
        links: Some(2.0),
        links_alive: Some(2.0),
    };
    // Two scenes, live after a start: the status of a healthy stream.
    let cfg = ok["5f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"].core.clone();
    let brb = cfg.offline_scene.clone().unwrap();
    let mut sim = Sim::new(cfg, brb, 10_000);
    for t in (10_000..=30_000).step_by(1000) {
        sim.sample(t, good());
    }
    let entry =
        switcher::runner::transition_body(&transition(), uuid::Uuid::nil(), 1_797_336_000_000);
    let live = status::payload(
        &sim.engine.status(30_000),
        &View {
            session_at: Some(1_797_336_020_000),
            last_switch: Some(&entry),
            ..View::default()
        },
    );
    // A hold, before any sample, with the feed down.
    let a = &ok["6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"];
    let mut cfg = a.core.clone();
    cfg.hold = Some(switcher_core::Hold {
        scene: scene(3, "Low"),
        expires_at_ms: None,
    });
    let mut sim = Sim::new(cfg, scene(3, "Low"), 10_000);
    sim.input(Input::FeedDown);
    let hold = status::payload(
        &sim.engine.status(10_000),
        &View {
            hold: a.hold.as_ref(),
            offline_since: Some(1_797_336_000_000),
            auto_stop_deadline: Some(1_797_336_600_000),
            ..View::default()
        },
    );
    emitted("status.json", json!({"live": live, "hold": hold}));
}
