use super::*;
use crate::bitrate::{DataPacket, wire_bps};
use crate::bitrate_trace::{EventSink, PacketLine, header};
use crate::session::SessionId;
use protocol::FrameType;

/// A sans-IO session: 30 fps video at the target (after 200 ms) plus
/// audio through a bottleneck whose capacity follows `cap(t)`, with
/// cellular-like delivery bursts every `burst_us`; the session steps
/// the control every 10 ms and records everything as the session task
/// does.
fn session(config: BitrateConfig, secs: u64, cap: impl Fn(u64) -> u64) -> TraceFile {
    let mut bc = BitrateControl::new(config, 0);
    let mut sink: Vec<Event> = Vec::new();
    let mut pending: Vec<DataPacket> = Vec::new();
    let (mut busy, mut seq, mut frame_seq) = (0u64, 0u32, 0u32);
    let mut kbps = 2_500u32;
    let mut applied: Vec<(u64, u32)> = Vec::new();
    let frame_us = 33_333;
    let mut next_frame = 0u64;
    let mut n = 0u64;
    let burst_us = 60_000;
    for tick in 0..secs * 100 {
        let now = tick * 10_000;
        while next_frame <= now {
            while applied.first().is_some_and(|&(at, _)| at <= next_frame) {
                kbps = applied.remove(0).1;
            }
            let gop = u64::from(kbps) * 1000 / 8;
            let (ft, bytes) = if n.is_multiple_of(30) {
                (FrameType::VideoKey, gop / 35 * 6)
            } else {
                (FrameType::VideoDelta, gop / 35)
            };
            for (ft, bytes) in [(ft, bytes), (FrameType::Audio, 400)] {
                let frags = (bytes as usize).div_ceil(1141).max(1);
                for i in 0..frags {
                    let start = busy.max(next_frame);
                    busy = start + 1200 * 8 * 1_000_000 / cap(next_frame);
                    // Delivery in bursts: held to the next grant.
                    let arrival = (busy + 30_000).div_ceil(burst_us) * burst_us;
                    pending.push(DataPacket {
                        arrival_us: arrival,
                        tx_counter: u64::from(seq),
                        seq,
                        capture_ts: 9_000_000_000 + next_frame,
                        frame_seq,
                        frame_type: ft,
                        frag_index: i as u16,
                        frag_count: frags as u16,
                        wire_len: 1200,
                    });
                    seq += 1;
                }
                frame_seq += 1;
            }
            next_frame += frame_us;
            n += 1;
        }
        pending.sort_by_key(|p| p.arrival_us);
        while pending.first().is_some_and(|p| p.arrival_us <= now) {
            let p = pending.remove(0);
            bc.on_data(&p);
            sink.event(Event::Data(PacketLine::from(&p)));
        }
        let step = bitrate_trace::step(&mut bc, now, Some(&mut sink));
        if let Some(k) = step.due.filter(|&k| k > 0) {
            applied.push((now + 200_000, k));
        }
    }
    sink.push(Event::End {
        t: secs * 1_000_000,
        dropped: 0,
        cuts: bc.controller().cuts(),
    });
    let h = header(
        SessionId::new(1).unwrap(),
        time::OffsetDateTime::UNIX_EPOCH,
        "env_fallback",
        &config,
    );
    // Through the text format, as the tool reads it.
    let mut text = serde_json::to_string(&Event::Start(Box::new(h))).unwrap();
    for e in &sink {
        text.push('\n');
        text.push_str(&serde_json::to_string(e).unwrap());
    }
    bitrate_trace::parse(&text).unwrap()
}

fn drop_at_8s(t: u64) -> u64 {
    if (8_000_000..14_000_000).contains(&t) {
        2_000_000
    } else {
        20_000_000
    }
}

#[test]
fn replay_with_the_recorded_tuning_makes_the_recorded_decisions() {
    let trace = session(BitrateConfig::default(), 20, drop_at_8s);
    let rec_cuts = recorded_cuts(&trace);
    assert!(!rec_cuts.is_empty(), "the drop cuts");
    assert!(rec_cuts.iter().all(|c| c.to_kbps < c.from_kbps));
    let result = replay(&trace, trace.header.config.tuning);
    assert_eq!(result.emits, recorded_emits(&trace));
    assert_eq!(result.cuts, rec_cuts);
    assert_eq!(
        exactness(&trace, &result),
        Exactness {
            emits: Some(true),
            cuts: Some(true)
        }
    );
    // 100 ms samples over the whole session.
    assert_eq!(result.samples.len(), 201);
    assert!(
        result
            .samples
            .iter()
            .all(|s| s.recorded_kbps == s.replayed_kbps)
    );
    // Another tuning decides differently on the same input.
    let lax = replay(
        &trace,
        Tuning {
            q_hi_us: 400_000,
            ..Tuning::default()
        },
    );
    assert!(lax.cuts.len() < result.cuts.len(), "{}", lax.cuts.len());
    assert_eq!(exactness(&trace, &lax).cuts, Some(false));
}

#[test]
fn fixed_target_records_the_cuts_it_did_not_apply() {
    let config = BitrateConfig {
        fixed_kbps: Some(4_000),
        ..BitrateConfig::default()
    };
    let trace = session(config, 20, drop_at_8s);
    let emits = recorded_emits(&trace);
    assert_eq!(emits.first().map(|e| e.1), Some(4_000), "from the first on");
    assert!(emits.iter().all(|&(_, k)| k == 4_000));
    let applied: Vec<bool> = trace
        .events
        .iter()
        .filter_map(|e| match e {
            Event::Cut { applied, .. } => Some(*applied),
            _ => None,
        })
        .collect();
    assert!(
        !applied.is_empty() && applied.iter().all(|a| !a),
        "{applied:?}"
    );
    // The replay runs the controller: its cuts are the recorded ones.
    let result = replay(&trace, Tuning::default());
    assert_eq!(
        exactness(&trace, &result),
        Exactness {
            emits: None,
            cuts: Some(true)
        }
    );
    assert!(result.emits.iter().any(|&(_, k)| k != 4_000 && k > 0));
}

#[test]
fn control_off_recording_replays_on_a_10_ms_clock() {
    let config = BitrateConfig {
        enabled: false,
        ..BitrateConfig::default()
    };
    let trace = session(config, 20, drop_at_8s);
    assert!(recorded_emits(&trace).is_empty() && recorded_cuts(&trace).is_empty());
    assert!(!trace.events.iter().any(|e| matches!(e, Event::Step { .. })));
    let result = replay(&trace, Tuning::default());
    assert!(!result.cuts.is_empty(), "the drop cuts in the replay");
    assert!(result.emits.len() > 150, "{}", result.emits.len());
    assert_eq!(
        exactness(&trace, &result),
        Exactness {
            emits: None,
            cuts: None
        }
    );
}

#[test]
fn summaries() {
    let p = Percentiles::of(&(1..=100).map(f64::from).collect::<Vec<_>>()).unwrap();
    assert_eq!((p.p50, p.p90, p.p99, p.max), (50.0, 90.0, 99.0, 100.0));
    assert_eq!(Percentiles::of(&[]), None);
    // 0 for 1 s, 3000 for 2 s, 1000 for 1 s.
    let s = summarize(
        &[(0, 0), (1_000_000, 3000), (3_000_000, 1000)],
        1,
        None,
        (0, 4_000_000),
        2000,
    );
    assert_eq!(s.target_min, Some(1000));
    assert_eq!(s.target_max, Some(3000));
    assert!((s.target_mean.unwrap() - 7000.0 / 3.0).abs() < 1e-9);
    assert!((s.below_s - 1.0).abs() < 1e-9);
    assert!((s.cuts_per_min - 15.0).abs() < 1e-9);
    let trace = session(BitrateConfig::default(), 20, drop_at_8s);
    let r = replay(&trace, Tuning::default());
    let sig = signals(&trace, &r.samples);
    // Bursts every 60 ms: many gaps of 40 ms and more, none of 80.
    assert!(sig.gaps_ge[0] > 100, "{sig:?}");
    assert_eq!(sig.gaps_ge[2], 0, "{sig:?}");
    let r500 = sig.recv500_kbps.unwrap();
    assert!(r500.max <= 21_000.0 && r500.p50 > 1_000.0, "{r500:?}");
    let _ = wire_bps(500);
}
