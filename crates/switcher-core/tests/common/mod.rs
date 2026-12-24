//! Shared helpers: scenes, a config, samples and a sim that is live.

#![allow(dead_code)]

#[path = "../../examples/switcher-replay/presets.rs"]
pub mod presets;

use switcher_core::sim::Sim;
use switcher_core::{Config, Effect, Engine, FeedState, Input, Sample, SceneRef, Settings};

/// The latency budget of the samples.
pub const BUDGET: u64 = 2_000;
pub const START: u64 = 10_000;

pub fn scene(name: &str) -> SceneRef {
    SceneRef {
        uuid: format!("{name}-uuid"),
        name: name.into(),
    }
}
pub fn live() -> SceneRef {
    scene("live")
}
pub fn live2() -> SceneRef {
    scene("live2")
}
pub fn low() -> SceneRef {
    scene("low")
}
pub fn offline() -> SceneRef {
    scene("offline")
}
pub fn other() -> SceneRef {
    scene("other")
}

pub fn config(settings: Settings) -> Config {
    Config {
        live_scenes: vec![live(), live2()],
        low_scene: Some(low()),
        offline_scene: Some(offline()),
        pinned_stream_key_id: None,
        hold: None,
        warning_source: false,
        auto_stop_minutes: None,
        chat_notices: true,
        settings,
    }
}

pub fn good(session: &str) -> Sample {
    Sample {
        session_id: session.into(),
        stream_key_id: Some("cam".into()),
        label: Some("Camera 1".into()),
        node_id: None,
        kbps: Some(2500.0),
        rtt_ms: Some(80.0),
        drop_pct: Some(0.0),
        latency_ms: Some(BUDGET as f64),
        ms_rcv_buf: Some(BUDGET as f64),
        feed_state: Some(FeedState::Live),
        fps: Some(30.0),
        links: Some(2.0),
        links_alive: Some(2.0),
    }
}

/// No video: what the ingest reports in an outage, `buf` ms left.
pub fn down(session: &str, buf: u64) -> Sample {
    Sample {
        kbps: Some(0.0),
        fps: Some(0.0),
        ms_rcv_buf: Some(buf as f64),
        feed_state: Some(FeedState::Down),
        links_alive: Some(0.0),
        ..good(session)
    }
}

/// A low bitrate from a sender that reports no frame rate (SRT, SRTLA):
/// bad from its arrival on.
pub fn low_rate(session: &str, kbps: f64) -> Sample {
    Sample {
        kbps: Some(kbps),
        fps: None,
        ..good(session)
    }
}

pub fn squeeze(session: &str, kbps: f64, fps: f64) -> Sample {
    Sample {
        kbps: Some(kbps),
        fps: Some(fps),
        ..good(session)
    }
}

/// One sample per second at `from`, `from + 1000`, ... up to `to` inclusive.
pub fn feed(sim: &mut Sim, from: u64, to: u64, f: impl Fn(u64) -> Sample) {
    for t in (from..=to).step_by(1000) {
        sim.sample(t, f(t));
    }
}

/// A sim on the offline scene, fed good samples from `START` until the
/// live scene is on air; returns it and that time.
pub fn live_sim(set: Settings) -> (Sim, u64) {
    let mut sim = Sim::new(config(set), offline(), START);
    let mut t = START;
    while sim.scene != live() {
        sim.sample(t, good("s1"));
        t += 1000;
        assert!(t < START + 60_000, "never went live");
    }
    let at = sim.sets.last().unwrap().at;
    (sim, at)
}

/// Scene changes the engine made after `t`: (time, scene name).
pub fn switches_after(sim: &Sim, t: u64) -> Vec<(u64, String)> {
    sim.sets
        .iter()
        .filter(|s| s.at > t)
        .map(|s| (s.at, s.scene.name.clone()))
        .collect()
}

/// Times of effects after `t` that match.
pub fn effect_times(sim: &Sim, t: u64, f: impl Fn(&Effect) -> bool) -> Vec<u64> {
    sim.effects
        .iter()
        .filter(|(at, e)| *at > t && f(e))
        .map(|(at, _)| *at)
        .collect()
}

pub fn ended(sim: &mut Sim, t: u64, session: &str, reason: &str) {
    sim.at(t);
    sim.input(Input::SessionEnded {
        session_id: session.into(),
        reason: switcher_core::EndReason::parse(reason),
    });
}

/// An engine with its first switch (offline → live) in flight: (engine, time, id).
pub fn engine_with_set_in_flight() -> (Engine, u64, u64) {
    let mut e = Engine::new(Some(config(presets::MOVE)), START);
    let mut q = e.handle(Input::Tick, START);
    let mut t = START;
    loop {
        let mut next = Vec::new();
        for eff in q.drain(..) {
            match eff {
                Effect::ReadScene { id } => {
                    next.extend(e.handle(
                        Input::SceneRead {
                            id,
                            result: Ok(offline()),
                        },
                        t,
                    ));
                }
                Effect::SetScene { id, scene } => {
                    assert_eq!(scene, live());
                    return (e, t, id);
                }
                Effect::ReportTransition { id, .. } | Effect::ClearHold { id } => {
                    next.extend(e.handle(Input::ReportDone { id, ok: true }, t));
                }
                _ => {}
            }
        }
        if next.is_empty() {
            t += 1000;
            assert!(t < START + 60_000, "never switched");
            next = e.handle(Input::Sample(Box::new(good("s1"))), t);
        }
        q = next;
    }
}
