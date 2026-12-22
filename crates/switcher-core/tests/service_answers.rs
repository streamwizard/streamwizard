//! Answers the service gives besides success and failure (SWIRL-487): an
//! outcome it cannot know, and a scene set the node's guard refused.

mod common;

use common::*;
use switcher_core::{CmdError, Effect, Input, Mode};

#[test]
fn an_unknown_outcome_is_a_lost_answer_not_a_failure() {
    let (mut e, t, id) = engine_with_set_in_flight();
    let out = e.handle(
        Input::CommandDone {
            id,
            result: Err(CmdError::Unknown),
        },
        t + 10_000,
    );
    assert!(out.iter().all(|x| !matches!(x, Effect::SetScene { .. })));
    // It may have run: seen on air within 15 s it is ours, not manual.
    e.handle(Input::SceneChanged(live()), t + 10_500);
    assert_eq!(e.status(t + 10_600).mode, Mode::Auto);
    // And OBS is read before anything else, once the backoff is over.
    let out = e.handle(Input::Tick, t + 12_000);
    assert!(
        matches!(out.first(), Some(Effect::ReadScene { .. })),
        "{out:?}"
    );
}

#[test]
fn a_guard_refusal_takes_the_scene_obs_named_as_a_manual_change() {
    let (mut e, t, id) = engine_with_set_in_flight();
    assert_eq!(e.on_air(), Some(&offline()));
    // The user moved OBS to low meanwhile: the service sends that scene first.
    e.handle(Input::SceneChanged(low()), t + 100);
    let out = e.handle(
        Input::CommandDone {
            id,
            result: Err(CmdError::SceneGuard),
        },
        t + 150,
    );
    let st = e.status(t + 150);
    assert_eq!(st.mode, Mode::Paused);
    assert_eq!(st.pause_reason, Some("manual_change"));
    assert_eq!(st.last_error, None, "a refusal is not an error");
    assert_eq!(e.on_air(), Some(&low()));
    assert!(out.iter().all(|x| !matches!(x, Effect::SetScene { .. })));
    // No backoff: OBS is read again at once.
    assert!(
        out.iter().any(|x| matches!(x, Effect::ReadScene { .. })),
        "{out:?}"
    );
}

#[test]
fn a_guard_refusal_without_a_scene_reads_obs() {
    let (mut e, t, id) = engine_with_set_in_flight();
    let out = e.handle(
        Input::CommandDone {
            id,
            result: Err(CmdError::SceneGuard),
        },
        t + 150,
    );
    assert!(
        matches!(out.first(), Some(Effect::ReadScene { .. })),
        "{out:?}"
    );
}

#[test]
fn read_obs_reads_before_anything_else() {
    let (mut sim, live_at) = live_sim(common::presets::MOVE);
    sim.at(live_at + 2_000);
    let n = sim.effects.len();
    sim.input(Input::ReadObs);
    assert!(
        matches!(sim.effects.get(n), Some((_, Effect::ReadScene { .. }))),
        "{:?}",
        &sim.effects[n..]
    );
}

#[test]
fn the_status_and_the_report_name_the_watched_session() {
    let (mut sim, live_at) = live_sim(common::presets::MOVE);
    let t = sim.transitions.last().unwrap();
    assert_eq!(
        (t.session_id.as_deref(), t.label.as_deref()),
        (Some("s1"), Some("Camera 1"))
    );
    let s = sim.engine.status(live_at).session.unwrap();
    assert_eq!(
        (s.session_id.as_str(), s.label.as_deref()),
        ("s1", Some("Camera 1"))
    );
    // Another camera without a pin: the newest one is watched.
    let other = switcher_core::Sample {
        session_id: "s2".into(),
        stream_key_id: Some("cam2".into()),
        label: Some("Camera 2".into()),
        ..good("s2")
    };
    sim.sample(live_at + 500, other);
    let s = sim.engine.status(live_at + 600).session.unwrap();
    assert_eq!(s.label.as_deref(), Some("Camera 2"));
    // Silent for 5 s: no session shown.
    sim.at(live_at + 6_000);
    assert!(sim.engine.status(live_at + 6_000).session.is_none());
    // Ended: none either, at once.
    sim.sample(live_at + 7_000, good("s1"));
    assert!(sim.engine.status(live_at + 7_000).session.is_some());
    ended(&mut sim, live_at + 7_100, "s1", "stopped");
    assert!(sim.engine.status(live_at + 7_100).session.is_none());
}
