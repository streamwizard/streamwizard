//! One test per row of the §17.7 edge case table, in table order. The
//! samples carry a 2 s budget; the preset is `move` unless the row needs
//! another (offline after budget + 3 s grace, recover 6 s, min scene 8 s).

mod common;

use common::presets::{MOVE, REMOTE};
use common::*;
use switcher_core::sim::Sim;
use switcher_core::{
    ChatNotice, CmdError, Config, Effect, Hold, Input, Mode, Reason, SceneRef, Settings, Verdict,
};

/// Outage from `last_good` on: down samples until the ingest ends the
/// report after 5 s of silence (reason idle).
fn outage(sim: &mut Sim, last_good: u64, session: &str) {
    feed(sim, last_good + 1000, last_good + 4000, |t| {
        down(session, BUDGET.saturating_sub(t - last_good))
    });
    ended(sim, last_good + 5000, session, "idle");
}

#[test]
fn row01_drop_back_before_the_buffer_ran_dry_does_nothing() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.sample(31_000, down("s1", 1000));
    sim.sample(31_800, good("s1"));
    feed(&mut sim, 32_000, 60_000, |_| good("s1"));
    assert_eq!(switches_after(&sim, live_at), vec![]);
}

#[test]
fn row02_drop_back_later_offline_after_buffer_and_grace_back_after_recover() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    outage(&mut sim, 30_000, "s1");
    // First good video arrives in the second before 38 s: live 6 s later.
    feed(&mut sim, 38_000, 60_000, |_| good("s2"));
    assert_eq!(
        switches_after(&sim, live_at),
        vec![
            (30_000 + BUDGET + 3_000, "offline".into()),
            (43_000, "live".into())
        ]
    );
}

#[test]
fn row03_back_under_a_new_session_id_is_the_same_stream() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    feed(&mut sim, 31_000, 33_000, |_| good("s2"));
    ended(&mut sim, 33_500, "s1", "replaced");
    ended(&mut sim, 34_000, "s1", "idle"); // a late end of the old session
    feed(&mut sim, 35_000, 60_000, |_| good("s2"));
    assert_eq!(switches_after(&sim, live_at), vec![]);
    assert_eq!(sim.engine.status(sim.now).verdict, Some(Verdict::Good));
}

#[test]
fn row04_streamer_presses_stop_offline_when_buffer_empty_without_chat() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    ended(&mut sim, 30_200, "s1", "stopped");
    sim.at(40_000);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(30_000 + BUDGET, "offline".into())]
    );
    let t = sim.transitions.last().unwrap();
    assert_eq!((t.reason, t.chat), (Reason::AutoOffline, None));
    // The next broadcast comes back without a "back live" for an outage nobody heard of.
    feed(&mut sim, 60_000, 80_000, |_| good("s2"));
    let t = sim.transitions.last().unwrap();
    assert_eq!((t.reason, t.chat), (Reason::AutoRecover, None));
}

#[test]
fn row05_stream_dies_just_after_going_live_offline_on_time() {
    // Remote: min_scene_time_s 15 must not delay a switch to a worse scene.
    let (mut sim, live_at) = live_sim(REMOTE);
    sim.sample(live_at + 1000, good("s1"));
    let last_good = live_at + 1000;
    feed(&mut sim, last_good + 1000, last_good + 4000, |t| {
        down("s1", BUDGET.saturating_sub(t - last_good))
    });
    sim.at(live_at + 30_000);
    let offline_at = last_good + BUDGET + 6_000;
    assert!(offline_at < live_at + 15_000);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(offline_at, "offline".into())]
    );
}

#[test]
fn row06_total_outage_three_scenes_one_switch_one_chat_message() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    let before = sim.transitions.len();
    outage(&mut sim, 30_000, "s1");
    sim.at(50_000);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(35_000, "offline".into())]
    );
    let chats: Vec<_> = sim.transitions[before..]
        .iter()
        .filter_map(|t| t.chat)
        .collect();
    assert_eq!(chats, vec![ChatNotice::Offline]);
    feed(&mut sim, 50_000, 70_000, |_| good("s2"));
    assert_eq!(
        sim.transitions.last().unwrap().chat,
        Some(ChatNotice::Recovered)
    );
}

#[test]
fn row07_ingest_restarts_blind_for_the_gap_then_normal() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.at(34_000);
    assert_eq!(sim.engine.status(34_000).verdict, Some(Verdict::Blind));
    feed(&mut sim, 38_000, 60_000, |_| good("s2"));
    assert_eq!(sim.engine.status(60_000).verdict, Some(Verdict::Good));
    assert_eq!(switches_after(&sim, live_at), vec![]);
}

#[test]
fn row08_feed_down_blind_for_everyone_scenes_stay() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.at(30_500);
    sim.input(Input::FeedDown);
    sim.at(120_000);
    assert_eq!(sim.engine.status(120_000).verdict, Some(Verdict::Blind));
    sim.input(Input::FeedUp);
    feed(&mut sim, 120_500, 130_000, |_| good("s1"));
    assert_eq!(sim.engine.status(130_000).verdict, Some(Verdict::Good));
    assert_eq!(switches_after(&sim, live_at), vec![]);
}

#[test]
fn row09_one_sessions_samples_stop_on_a_healthy_feed_gone_after_15s() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.at(60_000);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(45_000, "offline".into())]
    );
}

#[test]
fn row10_rest_api_unreachable_retries_1_2_4_8_then_10s_and_status_shows_it() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.rest_ok = false;
    outage(&mut sim, 30_000, "s1");
    sim.at(59_000);
    let sends = effect_times(&sim, 30_000, |e| {
        matches!(e, Effect::ReportTransition { .. })
    });
    assert_eq!(sends, vec![35_000, 36_000, 38_000, 42_000, 50_000]);
    assert!(sim.engine.status(59_000).last_error.is_some());
    sim.rest_ok = true;
    sim.at(60_000);
    assert_eq!(sim.transitions.last().unwrap().reason, Reason::AutoOffline);
    assert!(sim.engine.status(60_000).last_error.is_none());
}

#[test]
fn row11_obs_not_running_no_retries_back_on_started_or_30s_probe() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.obs_error = Some(CmdError::ObsNotRunning);
    outage(&mut sim, 30_000, "s1");
    sim.at(70_000);
    assert_eq!(sim.engine.status(70_000).mode, Mode::ObsUnavailable);
    let reads = effect_times(&sim, 30_000, |e| matches!(e, Effect::ReadScene { .. }));
    assert_eq!(
        reads,
        vec![35_000, 65_000],
        "one probe after 30 s, nothing else"
    );
    sim.obs_error = None;
    sim.at(70_000);
    sim.input(Input::ObsStarted);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(70_000, "offline".into())]
    );
}

#[test]
fn row12_obs_unreachable_502_retries_as_above() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.obs_error = Some(CmdError::Unreachable);
    outage(&mut sim, 30_000, "s1");
    sim.at(69_000);
    let reads = effect_times(&sim, 30_000, |e| matches!(e, Effect::ReadScene { .. }));
    assert_eq!(reads, vec![35_000, 36_000, 38_000, 42_000, 50_000, 60_000]);
    assert!(sim.engine.status(69_000).last_error.is_some());
    sim.obs_error = None;
    sim.at(70_000);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(70_000, "offline".into())]
    );
}

#[test]
fn row13_scene_deleted_reported_once_falls_to_the_next_scene_no_retry() {
    // Low scene missing: the offline scene instead, low not tried again.
    let (mut sim, live_at) = live_sim(MOVE);
    sim.missing.push(low().uuid);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    feed(&mut sim, 31_000, 60_000, |_| squeeze("s1", 300.0, 7.0));
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(34_000, "offline".into())]
    );
    let low_tries = effect_times(
        &sim,
        0,
        |e| matches!(e, Effect::SetScene { scene, .. } if *scene == low()),
    );
    assert_eq!(low_tries, vec![34_000]);
    assert!(
        sim.engine
            .status(60_000)
            .last_error
            .unwrap()
            .contains("low")
    );

    // Live scene missing: another live scene.
    let mut sim = Sim::new(config(MOVE), offline(), START);
    sim.missing.push(live().uuid);
    feed(&mut sim, START, START + 20_000, |_| good("s1"));
    assert_eq!(switches_after(&sim, 0).last().unwrap().1, "live2");
}

#[test]
fn row14_user_goes_to_an_unmanaged_scene_paused_until_managed_is_back() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.manual(other());
    outage(&mut sim, 30_000, "s1");
    sim.at(60_000);
    assert_eq!(switches_after(&sim, live_at), vec![]);
    assert_eq!(
        sim.engine.status(60_000).pause_reason,
        Some("unmanaged_scene")
    );
    sim.manual(live());
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(60_000, "offline".into())]
    );
}

#[test]
fn row15_user_changes_between_managed_scenes_left_alone_until_health_changes() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.manual(low());
    feed(&mut sim, 31_000, 60_000, |_| good("s1"));
    assert_eq!(switches_after(&sim, live_at), vec![]);
    assert_eq!(
        sim.engine.status(60_000).pause_reason,
        Some("manual_change")
    );
    feed(&mut sim, 61_000, 64_000, |_| squeeze("s1", 300.0, 7.0)); // poor: already on low
    feed(&mut sim, 65_000, 80_000, |_| good("s1"));
    assert_eq!(switches_after(&sim, live_at), vec![(70_000, "live".into())]);
}

#[test]
fn row16_switcher_restarts_reads_the_scene_runs_the_startup_check_goes_on() {
    let mut sim = Sim::new(config(MOVE), live(), START);
    assert!(matches!(
        sim.effects.first(),
        Some((_, Effect::ReadScene { .. }))
    ));
    feed(&mut sim, START, START + 30_000, |_| good("s1"));
    assert_eq!(switches_after(&sim, 0), vec![]);
    assert_eq!(sim.engine.status(sim.now).verdict, Some(Verdict::Good));

    // Restarted during an outage: proof of it still brings the offline scene.
    let mut sim = Sim::new(config(MOVE), live(), START);
    feed(&mut sim, START, START + 4000, |_| down("s1", 0));
    assert_eq!(
        switches_after(&sim, 0),
        vec![(START + 3_000, "offline".into())]
    );
}

#[test]
fn row17_settings_changed_mid_stream_applied_at_once_progress_kept() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    feed(&mut sim, 31_000, 32_000, |_| low_rate("s1", 300.0)); // 2 s of 4
    sim.at(32_500);
    let faster = Settings {
        fallback_after_s: 2.0,
        ..MOVE
    };
    sim.input(Input::Config(Some(Box::new(config(faster)))));
    sim.sample(33_000, low_rate("s1", 300.0));
    assert_eq!(switches_after(&sim, live_at), vec![(33_000, "low".into())]);
}

#[test]
fn row18_disabled_during_an_outage_obs_stays_as_it_is() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.sample(31_000, down("s1", 1000));
    sim.input(Input::Config(None));
    feed(&mut sim, 32_000, 90_000, |_| down("s1", 0));
    assert_eq!(switches_after(&sim, live_at), vec![]);
    let acts = effect_times(&sim, 31_000, |e| !matches!(e, Effect::PublishStatus(_)));
    assert_eq!(acts, vec![]);
    assert_eq!(sim.scene, live());
}

/// The `move` config with these live scenes.
fn with_live_scenes(scenes: Vec<SceneRef>) -> Input {
    Input::Config(Some(Box::new(Config {
        live_scenes: scenes,
        ..config(MOVE)
    })))
}

#[test]
fn row19_the_scene_on_air_added_as_a_live_scene_ends_the_pause() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.manual(other());
    feed(&mut sim, 31_000, 40_000, |_| good("s1"));
    sim.input(with_live_scenes(vec![live(), live2(), other()]));
    assert_eq!(sim.engine.status(40_000).mode, Mode::Auto);
    // It is the live scene last on air: nothing to switch, and back to it.
    feed(&mut sim, 41_000, 50_000, |_| good("s1"));
    outage(&mut sim, 50_000, "s1");
    feed(&mut sim, 58_000, 90_000, |_| good("s2"));
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(55_000, "offline".into()), (63_000, "other".into())]
    );
}

#[test]
fn row19_the_scene_on_air_taken_out_of_the_config_pauses() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.manual(live2());
    sim.input(with_live_scenes(vec![live()]));
    let st = sim.engine.status(30_000);
    assert_eq!(
        (st.mode, st.pause_reason),
        (Mode::Paused, Some("unmanaged_scene"))
    );
    feed(&mut sim, 31_000, 60_000, |_| good("s1"));
    outage(&mut sim, 60_000, "s1");
    assert_eq!(switches_after(&sim, live_at), vec![]);
}

#[test]
fn row19_a_change_that_leaves_the_scene_on_air_alone_keeps_a_takeover() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.sample(31_000, down("s1", 1000));
    let held = |scene| {
        Input::Config(Some(Box::new(Config {
            hold: Some(Hold {
                scene,
                expires_at_ms: None,
            }),
            ..config(MOVE)
        })))
    };
    sim.input(held(other()));
    sim.input(Input::Config(Some(Box::new(config(MOVE))))); // released
    sim.at(32_000);
    sim.input(Input::Config(Some(Box::new(config(REMOTE))))); // still on `other`
    assert_eq!(sim.engine.status(32_000).mode, Mode::Auto);
    sim.at(60_000);
    assert_eq!(sim.scene, offline(), "takes over from the hold scene");
}

#[test]
fn row20_enabled_again_judges_the_scene_on_air_afresh() {
    // Moved to an unmanaged scene while off: paused.
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.input(Input::Config(None));
    sim.manual(other());
    feed(&mut sim, 31_000, 40_000, |_| good("s1"));
    sim.input(Input::Config(Some(Box::new(config(MOVE)))));
    feed(&mut sim, 41_000, 60_000, |_| good("s1"));
    assert_eq!(switches_after(&sim, live_at), vec![]);
    assert_eq!(sim.engine.status(60_000).mode, Mode::Paused);

    // Moved from an unmanaged to another live scene while off: that one stays.
    sim.input(Input::Config(None));
    sim.manual(live2());
    sim.input(Input::Config(Some(Box::new(config(MOVE)))));
    assert_eq!(sim.engine.status(60_000).mode, Mode::Auto);
    feed(&mut sim, 61_000, 90_000, |_| good("s1"));
    assert_eq!(switches_after(&sim, live_at), vec![]);
}

/// The ingest dials ws-server on its own backoff, so its samples can come
/// back well after the switcher's feed.
#[test]
fn row08_the_ingest_may_be_back_later_than_the_feed() {
    for late in [17_000, 29_000, 41_000] {
        let (mut sim, live_at) = live_sim(MOVE);
        feed(&mut sim, live_at, 30_000, |_| good("s1"));
        sim.input(Input::FeedDown);
        sim.at(61_000);
        sim.input(Input::FeedUp);
        feed(&mut sim, 61_000 + late, 180_000, |_| good("s1"));
        assert_eq!(switches_after(&sim, live_at), vec![], "{late} ms");
    }
}

#[test]
fn row08_silence_after_the_feed_is_back_is_gone_in_the_end() {
    // No sample at all since the feed is back: gone after 45 s.
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.input(Input::FeedDown);
    sim.at(61_000);
    sim.input(Input::FeedUp);
    sim.at(180_000);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(106_000, "offline".into())]
    );

    // The ingest was back, then silent: 15 s, as ever.
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.input(Input::FeedDown);
    sim.at(61_000);
    sim.input(Input::FeedUp);
    sim.sample(63_000, good("s1"));
    sim.at(180_000);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(78_000, "offline".into())]
    );
}
