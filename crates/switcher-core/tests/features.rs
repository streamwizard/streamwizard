//! The kept features of §17.7 (hold, warning source, auto stop, 2 scenes,
//! pin, chat) plus flap protection and the JSON contract with phase 3.

mod common;

use common::presets::MOVE;
use common::*;
use switcher_core::sim::Sim;
use switcher_core::{ChatNotice, CmdError, Effect, Hold, Input, Reason, Sample, Settings};

fn outage(sim: &mut Sim, last_good: u64, session: &str) {
    feed(sim, last_good + 1000, last_good + 4000, |t| {
        down(session, BUDGET.saturating_sub(t - last_good))
    });
    ended(sim, last_good + 5000, session, "idle");
}

fn reconfigure(sim: &mut Sim, cfg: switcher_core::Config) {
    sim.input(Input::Config(Some(Box::new(cfg))));
}

#[test]
fn hold_sets_its_scene_once_then_expiry_clears_it_and_takes_over() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    let hold = Hold {
        scene: other(),
        expires_at_ms: Some(40_000),
    };
    reconfigure(
        &mut sim,
        switcher_core::Config {
            hold: Some(hold),
            ..config(MOVE)
        },
    );
    assert_eq!(sim.transitions.last().unwrap().reason, Reason::Override);
    sim.at(32_000);
    sim.manual(live()); // the user moves away: the hold scene is set only once
    sim.sample(32_000, good("s1"));
    outage(&mut sim, 32_000, "s1"); // gone at 37 s, but held
    sim.at(45_000);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(30_000, "other".into()), (40_000, "offline".into())]
    );
    assert_eq!(sim.hold_clears, 1);
}

#[test]
fn auto_stop_after_n_minutes_offline_retried_on_failure() {
    let (mut sim, live_at) = live_sim(MOVE);
    reconfigure(
        &mut sim,
        switcher_core::Config {
            auto_stop_minutes: Some(1),
            ..config(MOVE)
        },
    );
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    outage(&mut sim, 30_000, "s1"); // offline at 35 s
    sim.at(94_000);
    sim.obs_error = Some(CmdError::Unreachable);
    sim.at(95_500);
    sim.obs_error = None;
    sim.at(100_000);
    let stops = effect_times(&sim, 0, |e| matches!(e, Effect::StopStream { .. }));
    assert_eq!(stops, vec![95_000, 96_000]);
    assert!(!sim.streaming);
    assert_eq!(sim.transitions.last().unwrap().reason, Reason::AutoStop);
}

#[test]
fn auto_stop_is_skipped_when_obs_is_not_streaming() {
    let (mut sim, live_at) = live_sim(MOVE);
    reconfigure(
        &mut sim,
        switcher_core::Config {
            auto_stop_minutes: Some(1),
            ..config(MOVE)
        },
    );
    sim.streaming = false;
    outage(&mut sim, live_at, "s1");
    sim.at(200_000);
    let stops = effect_times(&sim, 0, |e| matches!(e, Effect::StopStream { .. }));
    assert_eq!(stops.len(), 1, "asked once, not retried");
    assert_ne!(sim.transitions.last().unwrap().reason, Reason::AutoStop);
}

#[test]
fn two_scene_model_poor_goes_to_the_offline_scene() {
    let cfg = switcher_core::Config {
        low_scene: None,
        ..config(MOVE)
    };
    let mut sim = Sim::new(cfg, live(), START);
    feed(&mut sim, START, 30_000, |_| good("s1"));
    feed(&mut sim, 31_000, 36_000, |_| squeeze("s1", 300.0, 7.0));
    assert_eq!(switches_after(&sim, 0), vec![(34_000, "offline".into())]);
    let t = sim.transitions.last().unwrap();
    assert_eq!(
        (t.reason, t.chat),
        (Reason::AutoFallback, Some(ChatNotice::Degraded))
    );
}

#[test]
fn pinned_camera_is_the_only_one_watched() {
    let cfg = switcher_core::Config {
        pinned_stream_key_id: Some("cam2".into()),
        ..config(MOVE)
    };
    let mut sim = Sim::new(cfg, live(), START);
    let cam2 = |_| Sample {
        stream_key_id: Some("cam2".into()),
        ..good("b")
    };
    for t in (START..40_000).step_by(1000) {
        sim.sample(t, down("a", 0)); // the other camera is dead
        sim.sample(t + 10, cam2(t));
    }
    assert_eq!(switches_after(&sim, 0), vec![]);
}

#[test]
fn quick_repeated_fallbacks_double_the_recover_time() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    feed(&mut sim, 31_000, 34_000, |_| squeeze("s1", 300.0, 7.0)); // low at 34
    feed(&mut sim, 35_000, 42_000, |_| good("s1")); // good at 40, live at 42 (min scene)
    feed(&mut sim, 43_000, 46_000, |_| squeeze("s1", 300.0, 7.0)); // quick fallback
    feed(&mut sim, 47_000, 70_000, |_| good("s1")); // needs 2 x 6 s now
    assert_eq!(
        switches_after(&sim, live_at),
        vec![
            (34_000, "low".into()),
            (42_000, "live".into()),
            (46_000, "low".into()),
            (58_000, "live".into())
        ]
    );
}

#[test]
fn all_clear_is_owed_for_ten_minutes_only() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    outage(&mut sim, 30_000, "s1");
    feed(&mut sim, 700_000, 720_000, |_| good("s2"));
    let t = sim.transitions.last().unwrap();
    assert_eq!((t.reason, t.chat), (Reason::AutoRecover, None));
}

#[test]
fn settings_json_uses_the_table_names_and_is_clamped() {
    let json = r#"{"low_bitrate_kbps":450,"min_fps":12,"max_drop_pct":3,"rtt_limit_ms":0,
        "fallback_after_s":4,"offline_grace_s":3,"recover_after_s":6,"startup_after_s":4,
        "min_scene_time_s":8,"flap_backoff_max":4}"#;
    let s: Settings = serde_json::from_str(json).unwrap();
    assert_eq!(s, MOVE);
    let missing = r#"{"low_bitrate_kbps":450}"#;
    assert!(serde_json::from_str::<Settings>(missing).is_err());
    let wild = Settings {
        recover_after_s: 9999.0,
        rtt_limit_ms: 20.0,
        ..MOVE
    };
    let mut sim = Sim::new(config(wild), live(), START);
    sim.at(START + 1);
    let st = sim.engine.status(START + 1).settings.unwrap();
    assert_eq!((st.recover_after_s, st.rtt_limit_ms), (300.0, 50.0));
}

#[test]
fn sample_json_reads_ingest_stats_with_absent_and_unknown_fields() {
    let json = r#"{"session_id":"s","protocol":"swl","kbps":1743.0,"rtt_ms":41,"drop_pct":0,
        "latency_ms":2000,"ms_rcv_buf":1990,"feed_state":"live","pkt_recv":180,"label":"Cam"}"#;
    let s: Sample = serde_json::from_str(json).unwrap();
    assert_eq!((s.kbps, s.fps, s.links), (Some(1743.0), None, None));
    assert!(s.present());
}

#[test]
fn status_json_has_the_contract_fields() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    let v = serde_json::to_value(sim.engine.status(30_000)).unwrap();
    assert_eq!(v["mode"], "auto");
    assert_eq!(v["verdict"], "good");
    assert_eq!(v["state"], "live");
    assert_eq!(v["actual_scene"]["kind"], "live");
    assert_eq!(v["wanted_scene"]["uuid"], "live-uuid");
    assert_eq!(v["progress"]["toward"], serde_json::Value::Null);
    assert_eq!(v["signals"]["bitrate"]["limit"], 450.0);
    assert_eq!(v["signals"]["rtt"]["limit"], serde_json::Value::Null);
    assert_eq!(v["signals"]["feed_state"], "live");
    assert_eq!(v["settings"]["min_scene_time_s"], 8.0);
    for key in [
        "pause_reason",
        "buffer_ms",
        "latency_ms",
        "links",
        "links_alive",
    ] {
        let at = if key == "pause_reason" {
            &v
        } else {
            &v["signals"]
        };
        assert!(at.get(key).is_some(), "{key}");
    }
}

/// The decision log's question (§17.12): a switch health asks for that the
/// engine does not make, and why. Never while switches are made.
#[test]
fn skipped_names_what_keeps_a_wanted_switch() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    assert_eq!(sim.engine.skipped(sim.now), None, "a normal stream");

    // The user's own move between managed scenes: good health asks for
    // Live and is not obeyed while health stays the same.
    sim.manual(low());
    feed(&mut sim, 31_000, 33_000, |_| good("s1"));
    let (t, why) = sim.engine.skipped(sim.now).unwrap();
    assert_eq!(
        (why, t.reason, t.from, t.to),
        ("manual", Reason::AutoRecover, Some(low()), Some(live()))
    );
    assert_eq!(t.session_id.as_deref(), Some("s1"));

    // An unmanaged scene and an outage: offline is wanted, not made.
    sim.manual(other());
    outage(&mut sim, 33_000, "s1");
    let (t, why) = sim.engine.skipped(sim.now).unwrap();
    assert_eq!(
        (why, t.reason, t.to),
        ("unmanaged_scene", Reason::AutoOffline, Some(offline()))
    );

    // A long minimum scene time holds back the way up.
    let set = Settings {
        min_scene_time_s: 30.0,
        ..MOVE
    };
    let (mut sim, b) = live_sim(set);
    feed(&mut sim, b, b + 30_000, |_| good("s1"));
    outage(&mut sim, b + 30_000, "s1");
    feed(&mut sim, b + 38_000, b + 50_000, |_| good("s2"));
    assert_eq!(sim.scene, offline());
    let (t, why) = sim.engine.skipped(sim.now).unwrap();
    assert_eq!((why, t.to), ("min_scene_time", Some(live())));
    feed(&mut sim, b + 51_000, b + 70_000, |_| good("s2"));
    assert_eq!(sim.scene, live());
    assert_eq!(sim.engine.skipped(sim.now), None);
}

/// A scene set waiting for its answer, for the decision log of a failure.
#[test]
fn pending_switch_is_the_set_in_flight() {
    let (e, _, id) = engine_with_set_in_flight();
    let t = e.pending_switch(id).unwrap();
    assert_eq!((t.from, t.to), (Some(offline()), Some(live())));
    assert_eq!(e.pending_switch(id + 100), None);
}

/// The other two skip causes: a hold, and OBS not running.
#[test]
fn skipped_by_a_hold_and_by_obs_not_running() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    let hold = Hold {
        scene: low(),
        expires_at_ms: None,
    };
    reconfigure(
        &mut sim,
        switcher_core::Config {
            hold: Some(hold),
            ..config(MOVE)
        },
    );
    feed(&mut sim, 31_000, 33_000, |_| good("s1"));
    assert_eq!(sim.scene, low());
    let (t, why) = sim.engine.skipped(sim.now).unwrap();
    assert_eq!((why, t.from, t.to), ("hold", Some(low()), Some(live())));

    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.input(Input::ObsStopped);
    let (t, why) = sim.engine.skipped(sim.now).unwrap();
    assert_eq!((why, t.from, t.to), ("obs_unavailable", None, Some(live())));
}

/// (time, scene, visible) of the warning commands after `t`.
fn warnings(sim: &Sim, t: u64) -> Vec<(u64, String, bool)> {
    sim.effects
        .iter()
        .filter(|(at, _)| *at > t)
        .filter_map(|(at, e)| match e {
            Effect::SetWarning { scene, visible, .. } => Some((*at, scene.name.clone(), *visible)),
            _ => None,
        })
        .collect()
}

fn with_warning() -> switcher_core::Config {
    switcher_core::Config {
        warning_source: true,
        ..config(MOVE)
    }
}

/// A new engine cannot know what an earlier one left on screen.
#[test]
fn a_warning_left_visible_is_hidden_once_per_live_scene() {
    let mut sim = Sim::new(with_warning(), live(), START);
    assert_eq!(warnings(&sim, 0), vec![(START, "live".into(), false)]);
    feed(&mut sim, START, 40_000, |_| good("s1"));
    for scene in [live2(), live(), live2()] {
        sim.manual(other()); // from there a managed scene is no pause
        sim.manual(scene);
    }
    assert_eq!(
        warnings(&sim, START),
        vec![(40_000, "live2".into(), false)],
        "each live scene once, when it is on air"
    );
}

#[test]
fn a_live_scene_without_the_source_has_nothing_to_hide() {
    let mut sim = Sim::new(with_warning(), other(), START);
    sim.warning_error = Some(CmdError::Missing);
    sim.manual(live2());
    sim.warning_error = None;
    assert_eq!(warnings(&sim, 0), vec![(START, "live2".into(), false)]);
    assert_eq!(sim.engine.status(START).last_error, None);
    feed(&mut sim, START, 30_000, |_| good("s1"));
    sim.manual(other());
    sim.manual(live());
    feed(&mut sim, 31_000, 33_000, |_| low_rate("s1", 300.0));
    assert_eq!(sim.warning, Some(live()), "still works on the other one");
}

#[test]
fn an_unmanaged_scene_or_a_config_without_a_source_gets_no_hide() {
    let mut sim = Sim::new(with_warning(), other(), START);
    feed(&mut sim, START, 30_000, |_| good("s1"));
    assert_eq!(warnings(&sim, 0), vec![]);
    let mut sim = Sim::new(config(MOVE), live(), START);
    feed(&mut sim, START, 30_000, |_| good("s1"));
    assert_eq!(warnings(&sim, 0), vec![]);
}
