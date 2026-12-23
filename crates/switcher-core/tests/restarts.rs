//! Restarts around the switcher (SW-830): its own in the middle of an
//! outage, ws-server's, and an ingest node whose samples do not get here.
//! None of them may change a scene or lose the auto stop.

mod common;

use common::presets::MOVE;
use common::*;
use switcher_core::sim::Sim;
use switcher_core::{Config, Effect, Input, Mode, NodePath, Outage, Sample, Verdict};

const MINUTE: u64 = 60_000;

/// Auto stop after 10 minutes.
fn auto_stop() -> Config {
    Config {
        auto_stop_minutes: Some(10),
        ..config(MOVE)
    }
}

/// Live until 30 s, then no video, and the session ends 5 s later: gone at
/// 35 s (budget 2 s, grace 3 s).
fn gone_at_35s() -> Sim {
    let (mut sim, live_at) = live_sim(MOVE);
    sim.input(Input::Config(Some(Box::new(auto_stop()))));
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    feed(&mut sim, 31_000, 34_000, |t| {
        down("s1", BUDGET.saturating_sub(t - 30_000))
    });
    ended(&mut sim, 35_000, "s1", "idle");
    sim.at(36_000);
    assert_eq!(sim.scene, offline());
    sim
}

fn stops(sim: &Sim) -> Vec<u64> {
    effect_times(sim, 0, |e| matches!(e, Effect::StopStream { .. }))
}

#[test]
fn a_restart_during_an_outage_stops_the_stream_at_the_same_time() {
    let mut without = gone_at_35s();
    without.at(20 * MINUTE);
    assert_eq!(stops(&without), vec![35_000 + 10 * MINUTE]);

    let mut sim = gone_at_35s();
    sim.restart(auto_stop(), 2 * MINUTE);
    sim.at(20 * MINUTE);
    assert_eq!(stops(&sim), stops(&without));
    assert_eq!(sim.sets.len(), without.sets.len(), "no scene change");
    assert_eq!(sim.outage, None, "over once the stream is stopped");
}

#[test]
fn a_stop_that_came_due_while_the_switcher_was_down_follows_soon() {
    // The ingest gets its 45 s to say that the video is back.
    let mut sim = gone_at_35s();
    sim.restart(auto_stop(), 15 * MINUTE);
    sim.at(20 * MINUTE);
    assert_eq!(stops(&sim), vec![15 * MINUTE + 45_000]);

    // A sample without video settles it.
    let mut sim = gone_at_35s();
    sim.restart(auto_stop(), 15 * MINUTE);
    sim.sample(15 * MINUTE + 10_000, down("s1", 0));
    assert_eq!(stops(&sim), vec![15 * MINUTE + 10_000]);
}

/// The switcher and ws-server restart together, and the stream came back
/// before the ingest found its way to ws-server again.
#[test]
fn a_stream_that_is_heard_late_after_the_restart_is_not_stopped() {
    let mut sim = gone_at_35s();
    sim.restart(auto_stop(), 15 * MINUTE);
    feed(&mut sim, 15 * MINUTE + 40_000, 40 * MINUTE, |_| good("s2"));
    assert_eq!(stops(&sim), Vec::<u64>::new());
    assert_eq!(sim.scene, live());
}

/// The new process's clock starts at 0, so the outage began before it.
#[test]
fn an_outage_from_before_the_clock_began_counts_in_full() {
    let mut sim = Sim::new(auto_stop(), offline(), 0);
    sim.outage = Some(Outage {
        since: -(4 * MINUTE as i64),
        camera: "cam".into(),
    });
    sim.restart(auto_stop(), 0);
    sim.at(20 * MINUTE);
    assert_eq!(stops(&sim), vec![6 * MINUTE]);
}

#[test]
fn a_stream_that_came_back_during_the_restart_is_not_stopped() {
    let mut sim = gone_at_35s();
    sim.restart(auto_stop(), 15 * MINUTE);
    feed(&mut sim, 15 * MINUTE + 500, 40 * MINUTE, |_| good("s2"));
    assert_eq!(stops(&sim), Vec::<u64>::new());
    assert_eq!(sim.scene, live());
    assert_eq!(sim.outage, None);
}

/// The session is still open and reports that nothing arrives.
#[test]
fn samples_without_video_after_the_restart_go_on_with_the_outage() {
    let (mut sim, live_at) = live_sim(MOVE);
    sim.input(Input::Config(Some(Box::new(auto_stop()))));
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    feed(&mut sim, 31_000, 2 * MINUTE, |_| down("s1", 0));
    // Dry at once (empty buffer), then 3 s of grace.
    let since = sim.outage.clone().expect("stored").since as u64;
    sim.restart(auto_stop(), 2 * MINUTE + 500);
    feed(&mut sim, 2 * MINUTE + 1_000, 12 * MINUTE, |_| down("s1", 0));
    let stopped = stops(&sim);
    assert_eq!(stopped.len(), 1);
    assert_eq!(stopped[0], since + 10 * MINUTE);
}

#[test]
fn a_scene_the_user_picked_during_the_outage_stays_after_a_restart() {
    let mut sim = gone_at_35s();
    sim.at(MINUTE);
    sim.manual(live());
    let sets = sim.sets.len();
    sim.restart(auto_stop(), 2 * MINUTE);
    sim.at(9 * MINUTE);
    assert_eq!(sim.scene, live());
    assert_eq!(sim.sets.len(), sets);
    assert_eq!(sim.engine.status(sim.now).mode, Mode::Paused);
    sim.at(20 * MINUTE);
    assert_eq!(stops(&sim), vec![35_000 + 10 * MINUTE], "still stops");
}

#[test]
fn the_store_may_fail_or_be_out_of_date() {
    // It does not answer: this run goes on as ever, and tries again.
    let (mut sim, live_at) = live_sim(MOVE);
    sim.outage_ok = false;
    sim.input(Input::Config(Some(Box::new(auto_stop()))));
    feed(&mut sim, live_at, 30_000, |_| good("s1"));
    ended(&mut sim, 31_000, "s1", "idle");
    sim.at(MINUTE);
    assert_eq!((sim.scene.clone(), sim.outage.clone()), (offline(), None));
    let tried = effect_times(&sim, 0, |e| matches!(e, Effect::StoreOutage { .. })).len();
    assert!((3..10).contains(&tried), "{tried} tries in a minute");
    sim.outage_ok = true;
    sim.at(2 * MINUTE);
    assert_eq!(
        sim.outage.as_ref().map(|o| o.camera.as_str()),
        Some("cam"),
        "stored once it works again"
    );
    sim.at(20 * MINUTE);
    assert_eq!(stops(&sim).len(), 1);

    // Far too old, or of another camera than the one pinned now: dropped.
    let hours = |h: i64| h * 60 * MINUTE as i64;
    let old = (hours(-13), auto_stop());
    let pinned = Config {
        pinned_stream_key_id: Some("cam2".into()),
        ..auto_stop()
    };
    for (since, cfg) in [old, (-1_000, pinned)] {
        let mut sim = Sim::new(cfg.clone(), live(), 0);
        sim.outage = Some(Outage {
            since,
            camera: "cam".into(),
        });
        sim.restart(cfg, 0);
        assert_eq!(sim.outage, None);
        sim.at(60 * MINUTE);
        assert_eq!(stops(&sim), Vec::<u64>::new());
        assert!(sim.sets.is_empty());
    }
}

/// ws-server restarts in the middle of a short dip: the last word was "no
/// video", and nobody can say that the video is back.
#[test]
fn a_ws_server_restart_during_a_short_dip_changes_no_scene() {
    for ingest_late in [500, 20_000, 40_000] {
        let (mut sim, live_at) = live_sim(MOVE);
        feed(&mut sim, live_at, 30_000, |_| good("s1"));
        sim.sample(31_000, down("s1", 1_000));
        sim.input(Input::FeedDown);
        sim.at(45_000);
        sim.input(Input::FeedUp);
        feed(&mut sim, 45_000 + ingest_late, 180_000, |_| good("s1"));
        assert_eq!(switches_after(&sim, live_at), vec![], "{ingest_late} ms");
    }
}

fn on_node(s: Sample) -> Sample {
    Sample {
        node_id: Some("node-1".into()),
        ..s
    }
}

/// Feeds good samples and tells the engine about its node, as the service
/// does. `others`: until when another stream of the node reports.
fn node_feed(sim: &mut Sim, from: u64, to: u64, own: bool, others: bool, path: &mut NodePath) {
    for t in (from..=to).step_by(1000) {
        if own || others {
            *path = NodePath::heard(Some(*path), t);
        }
        sim.at(t);
        sim.engine.node_path(Some(*path));
        if own {
            sim.sample(t, on_node(good("s1")));
        }
    }
}

#[test]
fn a_node_that_goes_quiet_as_a_whole_is_not_an_outage_of_its_streams() {
    // Its socket is lost for 30 s, all streams go on.
    let (mut sim, live_at) = live_sim(MOVE);
    let mut path = NodePath::heard(None, live_at);
    node_feed(&mut sim, live_at, 30_000, true, false, &mut path);
    assert_eq!(sim.engine.node(), Some("node-1"));
    node_feed(&mut sim, 31_000, 60_000, false, false, &mut path);
    assert_eq!(sim.engine.status(sim.now).verdict, Some(Verdict::Blind));
    // Back: another stream of the node is heard first.
    node_feed(&mut sim, 61_000, 62_000, false, true, &mut path);
    node_feed(&mut sim, 63_000, 90_000, true, true, &mut path);
    assert_eq!(switches_after(&sim, live_at), vec![]);

    // It stays away: gone in the end.
    node_feed(&mut sim, 91_000, 180_000, false, false, &mut path);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(90_000 + 45_000, "offline".into())]
    );
}

#[test]
fn one_stream_that_goes_quiet_on_a_node_that_reports_is_gone_after_15s() {
    let (mut sim, live_at) = live_sim(MOVE);
    let mut path = NodePath::heard(None, live_at);
    node_feed(&mut sim, live_at, 30_000, true, true, &mut path);
    node_feed(&mut sim, 31_000, 60_000, false, true, &mut path);
    assert_eq!(
        switches_after(&sim, live_at),
        vec![(45_000, "offline".into())]
    );
}
