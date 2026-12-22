//! Property tests of the §17.7 "Never" list and of auto stop, judged by the
//! fake's own record (see `fake.rs`), not by the engine's mode or verdict:
//! no switch while blind, paused or held (only the hold scene); none to a
//! better scene inside `min_scene_time_s`; a stop only on evidence, never
//! while the feed is down or just back. And: the same inputs always give
//! the same output. (Leaving the privacy scene is phase 9.)
//!
//! The fake OBS answers at once, late and out of order, with errors
//! (unreachable, 409, 600, not streaming) or not at all; events come late;
//! samples come duplicated, several at one moment, in every feed state,
//! with changing budgets; the config is disabled and enabled again.

#[path = "../common/mod.rs"]
mod common;
mod fake;

use common::presets::ALL;
use common::*;
use fake::{Fake, Policy};
use proptest::prelude::*;
use switcher_core::{CmdError, Config, EndReason, FeedState, Hold, Sample, SceneRef};

#[derive(Debug, Clone)]
enum Op {
    /// `now`: an `ingest_stats_now` sample.
    Sample {
        st: u8,
        kbps: u16,
        fps: u8,
        drop: u8,
        session: u8,
        wait: u16,
        dup: bool,
        lat: u8,
        now: bool,
    },
    /// `n` samples a second apart, all good or all squeezed (300 kbit/s, 7 fps).
    Run {
        good: bool,
        n: u8,
        session: u8,
    },
    Gap(u16),
    End {
        session: u8,
        reason: u8,
    },
    Feed(bool),
    Manual(u8),
    Hold(Option<(u8, u16)>),
    /// (preset, warning source, auto stop, pin: none / k0 / k1).
    Enable(Option<(u8, bool, bool, u8)>),
    Policy(u8),
    DelayEvents(bool),
    Deliver(u8),
    FlushEvents,
    Obs(bool),
}

fn op() -> impl Strategy<Value = Op> {
    let sample = (
        0u8..5,
        0u16..4000,
        0u8..40,
        0u8..5,
        0u8..3,
        0u16..1500,
        any::<bool>(),
        0u8..3,
        proptest::bool::weighted(0.2),
    )
        .prop_map(
            |(st, kbps, fps, drop, session, wait, dup, lat, now)| Op::Sample {
                st,
                kbps,
                fps,
                drop,
                session,
                wait,
                dup,
                lat,
                now,
            },
        );
    prop_oneof![
        16 => sample,
        8 => (any::<bool>(), 1u8..10, 0u8..5).prop_map(|(good, n, session)| Op::Run { good, n, session }),
        2 => (0u16..30_000).prop_map(Op::Gap),
        1 => (0u8..5, 0u8..5).prop_map(|(session, reason)| Op::End { session, reason }),
        1 => any::<bool>().prop_map(Op::Feed),
        1 => (0u8..5).prop_map(Op::Manual),
        1 => proptest::option::of((0u8..5, 0u16..30_000)).prop_map(Op::Hold),
        1 => proptest::option::weighted(0.8, (0u8..4, any::<bool>(), any::<bool>(), 0u8..3)).prop_map(Op::Enable),
        2 => (0u8..9).prop_map(Op::Policy),
        1 => any::<bool>().prop_map(Op::DelayEvents),
        2 => any::<u8>().prop_map(Op::Deliver),
        1 => Just(Op::FlushEvents),
        1 => any::<bool>().prop_map(Op::Obs),
    ]
}

fn scenes() -> [SceneRef; 5] {
    [live(), live2(), low(), offline(), other()]
}

/// Sessions 0..2 are camera `k0`, 3..4 camera `k1`.
fn key_of(session: u8) -> String {
    if session >= 3 {
        "k1".into()
    } else {
        "k0".into()
    }
}

fn sample(st: u8, kbps: u16, fps: u8, drop: u8, session: u8, lat: u8) -> Sample {
    let budget = [800.0, 2000.0, 5000.0][usize::from(lat)];
    Sample {
        session_id: format!("s{session}"),
        stream_key_id: Some(key_of(session)),
        kbps: Some(f64::from(kbps)),
        fps: Some(f64::from(fps)),
        drop_pct: Some(f64::from(drop)),
        latency_ms: Some(budget),
        ms_rcv_buf: Some(budget),
        feed_state: [
            Some(FeedState::Live),
            Some(FeedState::Degraded),
            Some(FeedState::Down),
            Some(FeedState::Recovering),
            None,
        ][usize::from(st)],
        ..good("x")
    }
}

/// Runs `ops`; the fake panics on the first broken rule.
fn run(ops: &[Op]) -> Fake {
    let mut cfg = Config {
        warning_source: true,
        auto_stop_minutes: Some(1),
        ..config(ALL[2].1)
    };
    let mut f = Fake::new(cfg.clone(), offline());
    let mut t = START;
    for op in ops {
        match *op {
            Op::Sample {
                st,
                kbps,
                fps,
                drop,
                session,
                wait,
                dup,
                lat,
                now,
            } => {
                t += u64::from(wait);
                f.at(t);
                let s = sample(st, kbps, fps, drop, session, lat);
                if dup {
                    f.sample(s.clone(), now);
                }
                f.sample(s, now);
            }
            Op::Run {
                good: ok,
                n,
                session,
            } => {
                for _ in 0..n {
                    t += 1000;
                    f.at(t);
                    let s = if ok {
                        good("x")
                    } else {
                        squeeze("x", 300.0, 7.0)
                    };
                    f.sample(
                        Sample {
                            session_id: format!("s{session}"),
                            stream_key_id: Some(key_of(session)),
                            ..s
                        },
                        false,
                    );
                }
            }
            Op::Gap(ms) => {
                t += u64::from(ms);
                f.at(t);
            }
            Op::End { session, reason } => {
                let reason = ["stopped", "idle", "expired", "replaced", "?"][usize::from(reason)];
                f.ended(&format!("s{session}"), EndReason::parse(reason));
            }
            Op::Feed(up) => f.feed(up),
            Op::Manual(i) => f.manual(scenes()[usize::from(i)].clone()),
            Op::Hold(h) => {
                cfg.hold = h.map(|(i, d)| Hold {
                    scene: scenes()[usize::from(i)].clone(),
                    expires_at_ms: (d > 0).then_some(t + u64::from(d)),
                });
                if f.cfg.is_some() {
                    f.configure(Some(cfg.clone()));
                }
            }
            Op::Enable(e) => match e {
                None => f.configure(None),
                Some((p, warning, stop, pin)) => {
                    cfg.pinned_stream_key_id =
                        [None, Some("k0".into()), Some("k1".into())][usize::from(pin)].clone();
                    cfg.settings = ALL[usize::from(p)].1;
                    cfg.warning_source = warning;
                    cfg.auto_stop_minutes = stop.then_some(1);
                    f.configure(Some(cfg.clone()));
                }
            },
            Op::Policy(p) => {
                f.set_policy(
                    [
                        Policy::Instant,
                        Policy::Instant,
                        Policy::Fail(CmdError::Unreachable),
                        Policy::Fail(CmdError::ObsNotRunning),
                        Policy::SetMissing,
                        Policy::WarningMissing,
                        Policy::Lose,
                        Policy::LoseAnswer,
                        Policy::Delay,
                    ][usize::from(p)],
                );
            }
            Op::DelayEvents(d) => f.delay_events = d,
            Op::Deliver(i) => f.deliver(usize::from(i)),
            Op::FlushEvents => f.flush_events(),
            Op::Obs(up) => f.obs(up),
        }
        f.check_hold();
    }
    f.at(t + 120_000);
    f
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 512, ..ProptestConfig::default() })]

    #[test]
    fn never_list_and_auto_stop_hold_against_the_record(ops in prop::collection::vec(op(), 1..150)) {
        run(&ops);
    }

    #[test]
    fn same_inputs_same_output(ops in prop::collection::vec(op(), 1..100)) {
        prop_assert_eq!(run(&ops).log, run(&ops).log);
    }
}
