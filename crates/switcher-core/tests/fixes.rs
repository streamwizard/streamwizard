//! Regression tests of the SWIRL-484 review, one or more per point
//! (`fixNN_`); each fails on the code before the fix.

mod common;

use common::presets::{FIXED, MOVE};
use common::*;
use switcher_core::sim::Sim;
use switcher_core::{
    ChatNotice, CmdError, Config, Effect, EndReason, FeedState, Input, Mode, Sample, Settings,
};

fn outage(sim: &mut Sim, last_good: u64, session: &str) {
    feed(sim, last_good + 1000, last_good + 4000, |t| {
        down(session, BUDGET.saturating_sub(t - last_good))
    });
    ended(sim, last_good + 5000, session, "idle");
}

fn with(f: impl FnOnce(&mut Config)) -> Config {
    let mut c = config(MOVE);
    f(&mut c);
    c
}

fn live_with(cfg: Config) -> (Sim, u64) {
    let (mut sim, live_at) = live_sim(cfg.settings);
    sim.input(Input::Config(Some(Box::new(cfg))));
    (sim, live_at)
}

fn count(sim: &Sim, after: u64, f: impl Fn(&Effect) -> bool) -> usize {
    effect_times(sim, after, f).len()
}

#[test]
fn fix01_missing_warning_source_is_not_retried_forever() {
    let (mut sim, live_at) = live_with(with(|c| c.warning_source = true));
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    feed(&mut sim, 31_000, 32_000, |_| low_rate("s1", 300.0));
    assert_eq!(sim.warning, Some(live()));
    sim.warning_error = Some(CmdError::Missing);
    feed(&mut sim, 33_000, 60_000, |_| good("s1"));
    assert_eq!(
        count(&sim, 32_000, |e| matches!(e, Effect::SetWarning { .. })),
        1
    );
    assert_eq!(
        sim.engine.status(60_000).last_error.as_deref(),
        Some("warning source missing")
    );
}

#[test]
fn fix02_auto_stop_never_while_the_feed_is_down_nor_45s_after() {
    let (mut sim, live_at) = live_with(with(|c| c.auto_stop_minutes = Some(1)));
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    outage(&mut sim, 30_000, "s1"); // offline at 35 s, stop due at 95 s
    sim.at(40_000);
    sim.input(Input::FeedDown);
    sim.at(200_000);
    sim.input(Input::FeedUp);
    sim.at(250_000);
    let stops = effect_times(&sim, 0, |e| matches!(e, Effect::StopStream { .. }));
    assert_eq!(stops, vec![245_000]);
}

#[test]
fn fix03_reenable_on_a_healthy_stream_does_not_go_offline() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.input(Input::Config(None));
    feed(&mut sim, 31_000, 300_000, |_| good("s1"));
    sim.input(Input::Config(Some(Box::new(config(MOVE)))));
    feed(&mut sim, 301_000, 330_000, |_| good("s1"));
    assert_eq!(switches_after(&sim, live_at), vec![]);
}

#[test]
fn fix04_a_lost_answer_times_out_after_15s_and_is_retried() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.lose_commands = true;
    outage(&mut sim, 30_000, "s1");
    sim.at(60_000);
    sim.lose_commands = false;
    sim.at(80_000);
    let reads = effect_times(&sim, 30_000, |e| matches!(e, Effect::ReadScene { .. }));
    assert_eq!(reads, vec![35_000, 51_000, 68_000]);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(68_000, "offline".into())]
    );
}

#[test]
fn fix04_a_set_whose_answer_is_lost_reads_before_the_next_switch() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.lose_set_answers = true;
    outage(&mut sim, 30_000, "s1"); // the set to offline runs, its answer is lost
    sim.at(50_000);
    let n = sim.effects.len();
    sim.at(51_000);
    assert!(matches!(
        sim.effects[n..].first(),
        Some((_, Effect::ReadScene { .. }))
    ));
    assert_eq!(
        sim.engine.status(51_000).mode,
        Mode::Auto,
        "our own change, not manual"
    );
    sim.lose_set_answers = false;
    feed(&mut sim, 60_000, 80_000, |_| good("s2"));
    assert_eq!(switches_after(&sim, 50_000), vec![(65_000, "live".into())]);
}

#[test]
fn fix05_a_failing_set_backs_off_even_when_reads_work() {
    let mut sim = Sim::new(config(MOVE), offline(), START);
    sim.set_error = Some(CmdError::Unreachable);
    feed(&mut sim, START, START + 120_000, |_| good("s1"));
    let sets = effect_times(&sim, 0, |e| matches!(e, Effect::SetScene { .. }));
    let gaps: Vec<u64> = sets.windows(2).map(|w| w[1] - w[0]).take(6).collect();
    assert_eq!(gaps, vec![1_000, 2_000, 4_000, 8_000, 10_000, 10_000]);
}

#[test]
fn fix06_manual_change_after_our_switch_landed_is_kept() {
    let (mut e, t, id) = engine_with_set_in_flight();
    e.handle(Input::SceneChanged(live()), t + 50); // ours lands
    e.handle(Input::SceneChanged(other()), t + 100); // then the user's
    e.handle(Input::CommandDone { id, result: Ok(()) }, t + 150);
    let st = e.status(t + 200);
    assert_eq!(st.actual_scene.map(|a| a.name), Some("other".into()));
    assert_eq!(st.mode, Mode::Paused);
}

#[test]
fn fix06_order_unknown_reads_the_scene() {
    let (mut e, t, id) = engine_with_set_in_flight();
    e.handle(Input::SceneChanged(other()), t + 100);
    let out = e.handle(Input::CommandDone { id, result: Ok(()) }, t + 150);
    assert!(out.iter().any(|x| matches!(x, Effect::ReadScene { .. })));
}

#[test]
fn fix06_our_late_event_after_a_lost_answer_is_not_manual() {
    let (mut e, t, _) = engine_with_set_in_flight();
    e.handle(Input::Tick, t + 15_000); // the answer never came
    e.handle(Input::SceneChanged(live()), t + 16_000);
    assert_eq!(e.status(t + 16_000).mode, Mode::Auto);
}

#[test]
fn fix07_real_ingest_outage_degraded_then_down_is_one_switch() {
    // 5 s budget: `degraded` after 0.5 s, zero rate with a full buffer, `down` after 3 s.
    let s5 = |s: &str| Sample {
        latency_ms: Some(5000.0),
        ms_rcv_buf: Some(5000.0),
        ..good(s)
    };
    let mut sim = Sim::new(config(FIXED), offline(), START);
    feed(&mut sim, START, 40_000, |_| s5("s1"));
    let n = sim.transitions.len();
    let deg = |kbps, buf| Sample {
        kbps: Some(kbps),
        feed_state: Some(FeedState::Degraded),
        ms_rcv_buf: Some(buf),
        ..s5("s1")
    };
    let dn = |buf| Sample {
        kbps: Some(0.0),
        feed_state: Some(FeedState::Down),
        ms_rcv_buf: Some(buf),
        ..s5("s1")
    };
    sim.sample(40_550, deg(1200.0, 4500.0));
    sim.sample(41_000, deg(0.0, 4000.0));
    sim.sample(42_000, deg(0.0, 3000.0));
    sim.sample(43_000, deg(0.0, 2000.0));
    sim.sample(43_050, dn(1950.0));
    sim.sample(44_000, dn(1000.0));
    ended(&mut sim, 45_000, "s1", "idle");
    sim.at(60_000);
    // Dry when the buffer runs out (45 s), plus 1 s grace.
    assert_eq!(
        switches_after(&sim, 40_000),
        vec![(46_000, "offline".into())]
    );
    let chats: Vec<_> = sim.transitions[n..].iter().filter_map(|t| t.chat).collect();
    assert_eq!(chats, vec![ChatNotice::Offline]);
}

#[test]
fn fix08_no_auto_stop_on_silence_alone() {
    let (mut sim, live_at) = live_with(with(|c| c.auto_stop_minutes = Some(1)));
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.at(300_000);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(45_000, "offline".into())]
    );
    assert_eq!(
        count(&sim, 0, |e| matches!(e, Effect::StopStream { .. })),
        0
    );
}

#[test]
fn fix09_warning_shows_after_2s_bad_hides_after_5s_calm_and_on_a_switch() {
    let (mut sim, live_at) = live_with(with(|c| c.warning_source = true));
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    feed(&mut sim, 31_000, 32_000, |_| low_rate("s1", 300.0));
    feed(&mut sim, 33_000, 49_000, |_| good("s1")); // calm from 36 s
    feed(&mut sim, 50_000, 53_000, |_| low_rate("s1", 300.0)); // low at 53 s
    let shows = effect_times(&sim, 30_000, |e| {
        matches!(e, Effect::SetWarning { visible: true, .. })
    });
    let hides = effect_times(&sim, 30_000, |e| {
        matches!(e, Effect::SetWarning { visible: false, .. })
    });
    assert_eq!((shows, hides), (vec![32_000, 51_000], vec![41_000, 53_000]));
    assert_eq!(switches_after(&sim, live_at), vec![(53_000, "low".into())]);
    assert_eq!(sim.warning, None);
}

#[test]
fn fix09_a_due_switch_goes_before_the_warning() {
    // Fallback after 2 s, the same moment the warning would show.
    let (mut sim, live_at) = live_with(Config {
        warning_source: true,
        ..config(Settings {
            fallback_after_s: 2.0,
            ..FIXED
        })
    });
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    feed(&mut sim, 31_000, 33_000, |_| low_rate("s1", 300.0));
    assert_eq!(switches_after(&sim, live_at), vec![(32_000, "low".into())]);
    assert_eq!(
        count(&sim, 30_000, |e| matches!(e, Effect::SetWarning { .. })),
        0
    );
}

#[test]
fn fix10_wild_numbers_neither_overflow_nor_poison() {
    let (mut sim, live_at) = live_sim(MOVE);
    sim.sample(
        live_at + 1000,
        Sample {
            ms_rcv_buf: Some(1e30),
            latency_ms: Some(1e30),
            ..down("s1", 0)
        },
    );
    let (mut sim2, live_at2) = live_sim(MOVE);
    sim2.sample(
        live_at2 + 1000,
        Sample {
            drop_pct: Some(f64::NAN),
            ..good("s1")
        },
    );
    feed(&mut sim2, live_at2 + 2000, live_at2 + 30_000, |_| {
        good("s1")
    });
    assert_eq!(
        switches_after(&sim2, live_at2),
        vec![],
        "a NaN drop is skipped"
    );
    assert!(!sim2.engine.status(sim2.now).signals.drop.bad);
    sim.at(live_at + 60_000);
}

#[test]
fn fix12_late_samples_of_a_replaced_session_are_ignored() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.sample(31_000, good("s2"));
    sim.at(31_500);
    sim.input(Input::SessionEnded {
        session_id: "s1".into(),
        reason: Some(EndReason::Replaced),
    });
    // s2 loses its video; late s1 samples still say all is well.
    for t in (32_000..=40_000).step_by(1000) {
        sim.sample(t, down("s2", 0));
        sim.sample(t + 300, good("s1"));
    }
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(35_000, "offline".into())]
    );
}

#[test]
fn fix13_feed_down_after_proof_switches_nothing_until_it_is_back() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.sample(31_000, down("s1", 1000));
    sim.at(31_100);
    sim.input(Input::FeedDown);
    sim.at(60_000);
    assert_eq!(switches_after(&sim, live_at), vec![]);
    sim.input(Input::FeedUp);
    sim.at(180_000);
    // Back without a sample: the proof is from before, so the ingest gets
    // its 45 s to come back and say how it is now.
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(105_000, "offline".into())]
    );
}

/// One run: good, a bitrate squeeze to low, good again; with `now`, an
/// `ingest_stats_now` sample 400 ms after every 1 s sample.
fn squeeze_run(now: bool) -> (Sim, Vec<switcher_core::Progress>) {
    let (mut sim, live_at) = live_sim(MOVE);
    let mut progress = Vec::new();
    for t in (live_at..=60_000).step_by(1000) {
        let s = if (31_000..=34_000).contains(&t) {
            low_rate("s1", 300.0)
        } else {
            good("s1")
        };
        sim.sample(t, s);
        progress.push(sim.engine.status(t).progress);
        if now {
            let odd = Sample {
                kbps: Some(300.0),
                drop_pct: Some(50.0),
                feed_state: Some(FeedState::Degraded),
                ..good("s1")
            };
            sim.sample_now(t + 400, odd);
        }
    }
    (sim, progress)
}

#[test]
fn now_samples_mixed_into_a_stream_never_change_the_timers() {
    let (plain, p1) = squeeze_run(false);
    let (mixed, p2) = squeeze_run(true);
    assert_eq!(p1, p2);
    assert_eq!(switches_after(&plain, 0), switches_after(&mixed, 0));
    assert_eq!(
        switches_after(&mixed, 30_000),
        vec![(34_000, "low".into()), (42_000, "live".into())]
    );
}

#[test]
fn now_sample_with_down_starts_the_offline_path_at_once() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.sample_now(30_400, down("s1", 1600));
    let st = sim.engine.status(30_400);
    assert_eq!(st.progress.toward, Some(switcher_core::Toward::Offline));
    // The 1 s samples after it are lost: the offline path still runs on it.
    sim.at(40_000);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(32_000 + 3_000, "offline".into())]
    );
}

/// Found by the property test: with video missing, only the offline scene
/// may follow (here: a hold ends while an ended session drains).
#[test]
fn prop_found_no_switch_to_low_or_live_while_video_is_missing() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 29_000, |_| good("s1"));
    let hold = switcher_core::Hold {
        scene: other(),
        expires_at_ms: Some(36_000),
    };
    sim.at(30_000);
    sim.input(Input::Config(Some(Box::new(with(|c| {
        c.hold = Some(hold.clone())
    })))));
    feed(&mut sim, 30_000, 34_000, |_| squeeze("s1", 300.0, 7.0)); // poor while held
    ended(&mut sim, 35_000, "s1", "idle"); // dry at 36 s, gone at 39 s
    sim.at(45_000);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(30_000, "other".into()), (39_000, "offline".into())]
    );
}

// Second review (`r2_NN`).

#[test]
fn r2_01_a_stale_unconfirmed_set_does_not_make_a_manual_change_ours() {
    let mut sim = Sim::new(config(MOVE), offline(), START);
    sim.lose_set_answers = true; // the set to live runs and is seen, its answer is lost
    feed(&mut sim, START, 40_000, |_| good("s1"));
    sim.lose_set_answers = false;
    feed(&mut sim, 41_000, 45_000, |_| squeeze("s1", 300.0, 7.0)); // low at 44 s
    sim.at(46_000);
    sim.manual(live()); // the user's choice
    feed(&mut sim, 46_000, 70_000, |_| squeeze("s1", 300.0, 7.0));
    assert_eq!(switches_after(&sim, 40_000), vec![(44_000, "low".into())]);
    assert_eq!(sim.scene, live());
}

#[test]
fn r2_02_a_hold_changed_while_disabled_is_applied_on_enable() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    let hold = |scene| switcher_core::Hold {
        scene,
        expires_at_ms: None,
    };
    sim.input(Input::Config(Some(Box::new(with(|c| {
        c.hold = Some(hold(other()))
    })))));
    sim.input(Input::Config(None));
    sim.at(31_000);
    sim.input(Input::Config(Some(Box::new(with(|c| {
        c.hold = Some(hold(live2()))
    })))));
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(30_000, "other".into()), (31_000, "live2".into())]
    );
}

#[test]
fn r2_03_a_working_read_ends_the_backoff_of_a_failed_read() {
    let mut sim = Sim::new(config(MOVE), offline(), START);
    sim.obs_error = Some(CmdError::Unreachable);
    sim.at(START + 100);
    sim.input(Input::ObsStarted); // reads again: fails
    sim.obs_error = None;
    sim.at(START + 1_100); // works
    assert_eq!(sim.engine.status(sim.now).last_error, None);
    sim.obs_error = Some(CmdError::Unreachable);
    // Due 8 s (min scene time) after the read at 11.1 s.
    feed(&mut sim, START + 2_000, START + 10_000, |_| good("s1"));
    sim.at(START + 10_500);
    let reads = effect_times(&sim, START + 1_100, |e| {
        matches!(e, Effect::ReadScene { .. })
    });
    assert_eq!(
        reads,
        vec![START + 9_100, START + 10_100],
        "starts again at 1 s"
    );
}

/// A show without an answer may have run: hidden once the link is good.
#[test]
fn r2_04_a_show_that_timed_out_is_hidden_again() {
    let (mut sim, live_at) = live_with(with(|c| c.warning_source = true));
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.sample(31_000, low_rate("s1", 300.0));
    sim.lose_warnings = true;
    sim.sample(32_000, low_rate("s1", 300.0)); // the answer is lost ...
    sim.warning = Some(live()); // ... but it ran
    sim.lose_warnings = false;
    feed(&mut sim, 33_000, 60_000, |_| good("s1"));
    assert!(!sim.engine.status(60_000).warning_shown);
    let hides = effect_times(&sim, 30_000, |e| {
        matches!(e, Effect::SetWarning { visible: false, .. })
    });
    assert_eq!(hides, vec![48_000], "after the 15 s timeout and 1 s");
    assert_eq!(sim.warning, None);
}

#[test]
fn r2_05_a_due_switch_does_not_wait_for_a_warning_answer() {
    let (mut sim, live_at) = live_with(with(|c| c.warning_source = true));
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    sim.lose_warnings = true; // the show at 32 s never gets an answer
    feed(&mut sim, 31_000, 36_000, |_| low_rate("s1", 300.0));
    assert_eq!(switches_after(&sim, live_at), vec![(34_000, "low".into())]);
}

/// The phone streams on under the same session while the stats are away.
#[test]
fn r3_a_long_feed_outage_does_not_cut_a_healthy_stream() {
    for secs in [60, 180, 3600] {
        let (mut sim, live_at) = live_sim(MOVE);
        feed(&mut sim, live_at, 30_000, |_| good("s1"));
        sim.at(30_100);
        sim.input(Input::FeedDown);
        let up = 30_000 + secs * 1000;
        sim.at(up);
        sim.input(Input::FeedUp);
        feed(&mut sim, up + 500, up + 60_500, |_| good("s1"));
        assert_eq!(switches_after(&sim, live_at), vec![], "{secs} s");
    }
}

/// Measured on the full stack (SWIRL-487): the second after a 2 s dropout
/// reports 20 % drops and no new frame, then all is well. One bad second is
/// no `fallback_after_s` of poor picture.
#[test]
fn r4_the_drops_after_a_short_dropout_do_not_trigger_a_fallback() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    for (t, buf) in [(31_000, 969), (32_000, 0)] {
        sim.sample(t, down("s1", buf));
    }
    sim.sample(
        33_000,
        Sample {
            kbps: Some(5130.0),
            fps: Some(0.0),
            drop_pct: Some(20.49),
            ..good("s1")
        },
    );
    feed(&mut sim, 34_000, 60_000, |_| good("s1"));
    assert_eq!(switches_after(&sim, live_at), vec![]);
}

/// Drops a minute apart are new drops, not flapping: the way back takes the
/// same time every time (SWIRL-487).
#[test]
fn r5_drops_a_minute_apart_do_not_slow_the_way_back() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("d0"));
    let mut back = Vec::new();
    for i in 0..4 {
        let t = 30_000 + i * 60_000;
        let (old, new) = (format!("d{i}"), format!("d{}", i + 1));
        outage(&mut sim, t, &old);
        feed(&mut sim, t + 12_000, t + 60_000, |_| good(&new));
        let live = switches_after(&sim, t);
        assert_eq!(live.len(), 2, "offline and back: {live:?}");
        back.push(live[1].0 - (t + 12_000));
    }
    assert!(back.iter().all(|b| *b == back[0]), "{back:?}");
}

/// Stop, then go live again: a new stream, however bad the last one was.
#[test]
fn r5_a_stop_starts_afresh() {
    let (mut sim, live_at) = live_sim(MOVE);
    // Two drops right after going back: real flapping, the guard is up.
    let mut t = live_at + 5_000;
    feed(&mut sim, live_at, t, |_| good("s1"));
    for (old, new) in [("s1", "d1"), ("d1", "d2"), ("d2", "d3")] {
        outage(&mut sim, t, old);
        let from = t + 8_000;
        t = from;
        while sim.scene != live() {
            sim.sample(t, good(new));
            t += 1_000;
            assert!(t < from + 60_000, "never back");
        }
        feed(&mut sim, t, t + 4_000, |_| good(new));
        t += 4_000;
    }
    ended(&mut sim, t + 1_000, "d3", "stopped");
    let again = t + 10_000;
    feed(&mut sim, again, again + 40_000, |_| good("d4"));
    let on = switches_after(&sim, again);
    let startup = (MOVE.startup_after_s * 1000.0) as u64;
    assert!(
        on.len() == 1 && on[0].0 <= again + startup + 1_000,
        "{again}: {on:?}"
    );
}

/// Measured on the S24 (SWIRL-487): after a 2 s dropout the app sends 200 to
/// 500 kbit/s for some seconds at a smooth 30 fps. The user's choice: stay.
#[test]
fn r6_a_smooth_picture_at_a_low_bitrate_stays_on_live() {
    let (mut sim, live_at) = live_sim(MOVE);
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    feed(&mut sim, 31_000, 90_000, |_| squeeze("s1", 210.0, 30.0));
    assert_eq!(switches_after(&sim, live_at), vec![]);
    // Not smooth any more: away.
    feed(&mut sim, 91_000, 100_000, |_| squeeze("s1", 210.0, 5.0));
    assert_eq!(switches_after(&sim, live_at).len(), 1);
}
