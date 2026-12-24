//! Sample traces: synthetic ones built here, or JSON lines from a file.
//!
//! A synthetic trace is a list of arrival conditions, kept as the truth for
//! the scorecard. Samples are made the way the real ingest reports them
//! (§5.4, §17.3, SWIRL-485): `kbps` and `feed_state` on arrival, `fps` and
//! `drop_pct` at release (one budget later), a 1 s sample, and an
//! `ingest_stats_now` sample at once when the feed state changes. In an
//! outage the state is `degraded` from 0.5 s with a zero rate while the
//! buffer drains 1 ms per ms, `down` from 3 s; after 5 s the report ends
//! (reason idle) and the stream comes back under a new session id.

use std::path::Path;

use switcher_core::{FeedState, Sample};

#[derive(Debug, Clone)]
pub enum Event {
    /// A sample; `true`: an `ingest_stats_now` one.
    Sample(Box<Sample>, bool),
    End {
        session: String,
        reason: Option<String>,
    },
}

#[derive(Debug, Clone)]
pub struct Trace {
    pub name: String,
    pub events: Vec<(u64, Event)>,
    pub end_ms: u64,
    /// Synthetic traces: (from, to, what arrived) on the arrival clock.
    pub truth: Option<Vec<(u64, u64, Cond)>>,
}

/// What arrives during a stretch of a synthetic trace.
#[derive(Debug, Clone, Copy)]
pub enum Cond {
    Up {
        kbps: f64,
        fps: f64,
    },
    /// No video arrives.
    Down,
    /// Video is fine but no samples reach the switcher.
    NoSamples,
}

pub const GOOD: Cond = Cond::Up {
    kbps: 2500.0,
    fps: 30.0,
};
const DEGRADED_AFTER_MS: u64 = 500;
const DOWN_AFTER_MS: u64 = 3_000;
const IDLE_END_MS: u64 = 5_000;

pub fn cond_at(stretches: &[(u64, u64, Cond)], t: u64) -> Cond {
    stretches
        .iter()
        .find(|s| t >= s.0 && t < s.1)
        .map_or(GOOD, |s| s.2)
}

fn build(name: &str, budget: u64, parts: &[(u64, Cond)]) -> Trace {
    let mut stretches = Vec::new();
    let mut t0 = 0;
    for &(len, c) in parts {
        stretches.push((t0, t0 + len, c));
        t0 += len;
    }
    let cond = |t: u64| cond_at(&stretches, t);
    // When the outage that covers `t` started.
    let out_start = |t: u64| {
        stretches
            .iter()
            .find(|s| t >= s.0 && t < s.1 && matches!(s.2, Cond::Down))
            .map(|s| s.0)
    };
    // 1 s samples, and `_now` samples where the feed state changes.
    let mut times: Vec<(u64, bool)> = (1000..t0).step_by(1000).map(|t| (t, false)).collect();
    for w in stretches.windows(2) {
        let (start, len) = (w[1].0, w[1].1 - w[1].0);
        match (w[0].2, w[1].2) {
            (_, Cond::Down) => {
                times.push((start + DEGRADED_AFTER_MS, true));
                if len > DOWN_AFTER_MS {
                    times.push((start + DOWN_AFTER_MS, true));
                }
            }
            (Cond::Down, _) => times.push((start + 50, true)),
            _ => {}
        }
    }
    times.sort_unstable();
    let mut events = Vec::new();
    let (mut session, mut sessions, mut ended) = (String::from("s0"), 0, false);
    for (t, now) in times {
        // A 1 s sample reports the second before it; a `_now` one the moment.
        let at = if now { t } else { t - 1 };
        let c = cond(at);
        if matches!(c, Cond::NoSamples) {
            continue;
        }
        let out = out_start(at);
        if out.is_none() && ended {
            ended = false;
            sessions += 1;
            session = format!("s{sessions}");
        }
        if ended {
            continue;
        }
        if let Some(o) = out
            && t - o >= IDLE_END_MS
        {
            ended = true;
            let reason = Some("idle".to_owned());
            events.push((
                t,
                Event::End {
                    session: session.clone(),
                    reason,
                },
            ));
            continue;
        }
        let (kbps, state, buf) = match (c, out) {
            (Cond::Up { kbps, .. }, _) => (kbps, FeedState::Live, budget),
            (_, Some(o)) => {
                let e = at - o;
                let state = if e >= DOWN_AFTER_MS {
                    FeedState::Down
                } else if e >= DEGRADED_AFTER_MS {
                    FeedState::Degraded
                } else {
                    FeedState::Live
                };
                // A 1 s window that began before the outage still had video.
                let up_part = if now {
                    0.0
                } else {
                    1000u64.saturating_sub(e + 1) as f64 / 1000.0
                };
                (2500.0 * up_part, state, budget.saturating_sub(t - o))
            }
            _ => (0.0, FeedState::Down, 0),
        };
        let fps = match cond(at.saturating_sub(budget)) {
            Cond::Up { fps, .. } => fps,
            Cond::NoSamples => 30.0,
            Cond::Down if buf > 0 => 30.0, // the buffer still plays
            Cond::Down => 0.0,
        };
        let s = Sample {
            session_id: session.clone(),
            stream_key_id: Some("cam".into()),
            label: None,
            node_id: None,
            kbps: Some(kbps),
            rtt_ms: Some(60.0),
            drop_pct: Some(0.0),
            latency_ms: Some(budget as f64),
            ms_rcv_buf: Some(buf as f64),
            feed_state: Some(state),
            fps: Some(fps),
            links: Some(2.0),
            links_alive: Some(if state == FeedState::Live { 2.0 } else { 0.0 }),
        };
        events.push((t, Event::Sample(Box::new(s), now)));
    }
    Trace {
        name: name.into(),
        events,
        end_ms: t0,
        truth: Some(stretches),
    }
}

/// The synthetic set of §17.9 / SWIRL-484.
pub fn synthetic(budget: u64) -> Vec<Trace> {
    let s = |s: u64| s * 1000;
    let mut out = Vec::new();
    for secs in [2, 8, 20, 90] {
        let parts = [(s(30), GOOD), (s(secs), Cond::Down), (s(60), GOOD)];
        out.push(build(&format!("outage_{secs}s"), budget, &parts));
    }
    for (kbps, fps) in [(700.0, 28.0), (300.0, 7.0)] {
        let parts = [
            (s(30), GOOD),
            (s(60), Cond::Up { kbps, fps }),
            (s(60), GOOD),
        ];
        out.push(build(&format!("squeeze_{kbps}"), budget, &parts));
    }
    let flap = |bad| {
        let mut p = vec![(s(30), GOOD)];
        p.extend((0..10).flat_map(|_| [(s(3), GOOD), (s(3), bad)]));
        p.push((s(60), GOOD));
        p
    };
    out.push(build(
        "flap_3s_squeeze",
        budget,
        &flap(Cond::Up {
            kbps: 300.0,
            fps: 7.0,
        }),
    ));
    out.push(build("flap_3s_outage", budget, &flap(Cond::Down)));
    out.push(build(
        "gap_10s_no_samples",
        budget,
        &[(s(30), GOOD), (s(10), Cond::NoSamples), (s(60), GOOD)],
    ));
    out
}

/// JSON lines: `{"t_ms": .., <ingest_stats fields>}` per sample, or
/// `{"t_ms": .., "end": "<reason>", "session_id": ..}` for a session end.
pub fn load(path: &Path) -> Result<Trace, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut events = Vec::new();
    for (n, line) in text
        .lines()
        .enumerate()
        .filter(|(_, l)| !l.trim().is_empty())
    {
        let bad = |e: String| format!("{}:{}: {e}", path.display(), n + 1);
        let v: serde_json::Value = serde_json::from_str(line).map_err(|e| bad(e.to_string()))?;
        let t = v["t_ms"].as_u64().ok_or_else(|| bad("no t_ms".into()))?;
        let event = if let Some(reason) = v.get("end") {
            let session = v["session_id"].as_str().unwrap_or_default().to_owned();
            Event::End {
                session,
                reason: reason.as_str().map(str::to_owned),
            }
        } else {
            let now = v
                .get("now")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            Event::Sample(
                Box::new(serde_json::from_value(v).map_err(|e| bad(e.to_string()))?),
                now,
            )
        };
        events.push((t, event));
    }
    events.sort_by_key(|e| e.0);
    // Recorded walks (SWITCHER_FEED_LOG) carry wall-clock ms: start them at
    // 1 s, like the hand-made files, so the scoring grid does not span 1970..now.
    let shift = events.first().map_or(0, |e| e.0.saturating_sub(1000));
    for e in &mut events {
        e.0 -= shift;
    }
    let end_ms = events.last().map_or(0, |e| e.0) + 1000;
    let name = path
        .file_stem()
        .map_or_else(String::new, |s| s.to_string_lossy().into_owned());
    Ok(Trace {
        name,
        events,
        end_ms,
        truth: None,
    })
}
