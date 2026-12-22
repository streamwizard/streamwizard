//! SWIRL-159: the bitrate control on real cellular input. A few seconds of
//! the S24's 5G recordings (`tests/fixtures/cellular-excerpts.csv`: arrival
//! time, seq, frame, capture time, type, fragment and size of every `DATA`
//! packet; no session id) run open loop through the production
//! [`BitrateControl`], stepped every 10 ms as the session task does:
//!
//! - `A` (the controlled run, 4.6–7.6 s) and `C`, `C2` (the fixed
//!   4000 kbit/s run that carried it cleanly, 9–11 s and 13–15.4 s): the
//!   SWIRL-38 tuning cut on delivery gaps and keyframe bursts there; the
//!   default tuning must not.
//! - `D` (the fixed 6000 kbit/s run, 55.6–58.2 s): the link's capacity
//!   falls from about 5.5 to 2.8 Mbit/s at 56.80 s and the queue grows to
//!   seconds; the default tuning must cut within 350 ms.
//!
//! Open loop: the recorded phone did not follow these targets; what counts
//! is whether and when a cut fires on this input (§4.7).

use ingest::bitrate::{BitrateConfig, BitrateControl, DataPacket, Limits, Tuning};
use protocol::FrameType;

const FIXTURE: &str = include_str!("fixtures/cellular-excerpts.csv");

/// One excerpt: its name, its start in the recording (s) and its packets
/// (arrival from 0).
fn excerpts() -> Vec<(String, f64, Vec<DataPacket>)> {
    let mut out: Vec<(String, f64, Vec<DataPacket>)> = Vec::new();
    let mut acc = [0i64; 4];
    for line in FIXTURE.lines() {
        if line.starts_with('#') || line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("= ") {
            let (name, start) = rest.split_once(' ').expect("= name start");
            out.push((name.to_owned(), start.parse().expect("start"), Vec::new()));
            acc = [0; 4];
            continue;
        }
        let v: Vec<i64> = line
            .split(',')
            .map(|x| x.parse().expect("number"))
            .collect();
        assert_eq!(v.len(), 8, "{line}");
        for (a, d) in acc.iter_mut().zip(&v[..4]) {
            *a += d;
        }
        let seq = acc[1] as u32;
        out.last_mut().expect("block").2.push(DataPacket {
            arrival_us: acc[0] as u64,
            tx_counter: u64::from(seq),
            seq,
            capture_ts: acc[3] as u64,
            frame_seq: acc[2] as u32,
            frame_type: FrameType::try_from(v[4] as u8).expect("frame type"),
            frag_index: v[5] as u16,
            frag_count: v[6] as u16,
            wire_len: v[7] as usize,
        });
    }
    out
}

/// Cut times (s in the recording) of `tuning` on one excerpt. The
/// controller starts at the ceiling, so whenever it finds congestion it
/// cuts (as a controller that had grown to the ceiling would).
fn cuts(tuning: Tuning, start_s: f64, packets: &[DataPacket]) -> Vec<f64> {
    let config = BitrateConfig {
        tuning,
        limits: Limits {
            start_kbps: 6_000,
            ..Limits::default()
        },
        no_target_us: 0,
        ..BitrateConfig::default()
    };
    let mut bc = BitrateControl::new(config, 0);
    let mut out = Vec::new();
    let mut next = 0;
    let end = packets.last().expect("packets").arrival_us;
    let mut step = 0u64;
    while step <= end {
        while packets.get(next).is_some_and(|p| p.arrival_us <= step) {
            bc.on_data(&packets[next]);
            next += 1;
        }
        let before = bc.controller().cuts();
        bc.update(step);
        bc.poll(step);
        if bc.controller().cuts() != before {
            out.push(start_s + step as f64 / 1e6);
        }
        step += 10_000;
    }
    out
}

#[test]
fn no_cut_on_cellular_noise_and_a_fast_cut_on_real_overload() {
    let ex = excerpts();
    assert_eq!(
        ex.iter().map(|e| e.0.as_str()).collect::<Vec<_>>(),
        ["A", "C", "C2", "D"]
    );
    for (name, start, packets) in &ex {
        let old = cuts(Tuning::swirl38(), *start, packets);
        let new = cuts(Tuning::default(), *start, packets);
        println!("{name}: SWIRL-38 cuts at {old:.3?}, default at {new:.3?}");
        assert!(!old.is_empty(), "{name}: the SWIRL-38 tuning cut here");
        if name == "D" {
            let onset = 56.80;
            let first = new.first().copied().expect("D: a cut");
            assert!(
                (onset..onset + 0.35).contains(&first),
                "D: first cut at {first:.3} s, overload from {onset} s"
            );
        } else {
            assert!(new.is_empty(), "{name}: no cut on cellular noise");
        }
    }
}
