// SPDX-License-Identifier: MIT
use super::*;
use crate::frag::{FrameInfo, fragment_with_size};
use crate::media::FrameType;

const LAT: u64 = 1_000_000;

fn receiver() -> Receiver {
    Receiver::new(ReliabilityConfig::with_latency(LAT)).unwrap()
}

fn info(frame_seq: u32, capture_ts: u64) -> FrameInfo {
    FrameInfo {
        pts_offset: 0,
        feed_id: 0,
        frame_seq,
        capture_ts,
        frame_type: FrameType::VideoDelta,
        priority: 0,
    }
}

fn drain_tx(r: &mut Receiver) -> Vec<Body<'static>> {
    std::iter::from_fn(|| r.poll_transmit()).collect()
}

fn drain_events(r: &mut Receiver) -> Vec<ReceiverEvent> {
    std::iter::from_fn(|| r.poll_event()).collect()
}

#[test]
fn plugin_receiver_probes_only_while_media_flows() {
    let mut r = Receiver::new(ReliabilityConfig::plugin()).unwrap();
    let probes = |r: &mut Receiver| {
        drain_tx(r)
            .iter()
            .filter(|b| matches!(b, Body::Probe(p) if !p.is_reply))
            .count()
    };
    for t in [0, 1_000_000, 30_000_000] {
        r.poll(t);
        assert_eq!(probes(&mut r), 0);
    }
    assert_eq!(r.next_timeout(), None);
    let mut seq = 0;
    let data = [5u8; 10];
    let f = fragment_with_size(info(0, 0), &data, &mut seq, 100).unwrap();
    r.on_data(&f.into_iter().next().unwrap(), 0, 30_000_000);
    r.poll(30_000_000);
    assert_eq!(probes(&mut r), 1);
    r.poll(30_250_000);
    assert_eq!(probes(&mut r), 1);
    // 1 s after the last DATA: quiet.
    for t in [31_000_000, 31_250_000, 40_000_000] {
        r.poll(t);
        assert_eq!(probes(&mut r), 0, "{t}");
    }
}

#[test]
fn external_probing_sends_no_probes_and_takes_the_callers_rtt() {
    let mut r = receiver();
    r.set_external_probing();
    r.poll(0);
    assert!(drain_tx(&mut r).is_empty());
    assert_eq!(r.next_timeout(), None);
    let mut rtt = RttEstimator::new(100_000);
    rtt.on_sample(20_000);
    r.set_rtt(rtt);
    assert_eq!(r.rtt().srtt_us(), 20_000);
    // Requests are still answered.
    let req = Probe {
        probe_id: 1,
        is_reply: false,
        send_ts: 5,
        echo_ts: 0,
    };
    r.on_probe(&req, 10);
    assert!(matches!(&drain_tx(&mut r)[..], [Body::Probe(p)] if p.is_reply));
}

#[test]
fn rejects_bad_config() {
    assert!(matches!(
        Receiver::new(ReliabilityConfig::with_latency(100)),
        Err(ConfigError::LatencyOutOfRange { .. })
    ));
}

#[test]
fn loss_nack_recovery_and_release() {
    let mut r = receiver();
    let data = vec![7u8; 300];
    let mut seq = 0;
    let frags: Vec<_> = fragment_with_size(info(0, 0), &data, &mut seq, 100)
        .unwrap()
        .collect();
    // Arrive 10 ms after capture; fragment 1 is lost.
    r.on_data(&frags[0], 0, 10_000);
    r.on_data(&frags[2], 2, 10_000);
    r.poll(10_000);
    let tx = drain_tx(&mut r);
    // The first ACK waits one ACK interval; the first probe goes now.
    assert!(!tx.iter().any(|b| matches!(b, Body::Ack(_))));
    assert!(tx.iter().any(|b| matches!(b, Body::Probe(_))));
    assert!(!tx.iter().any(|b| matches!(b, Body::Nack(_))));
    // After the reorder delay: NACK for seq 1.
    assert_eq!(r.next_timeout(), Some(20_000));
    r.poll(20_000);
    let nacks: Vec<_> = drain_tx(&mut r)
        .into_iter()
        .filter_map(|b| match b {
            Body::Nack(n) => Some(n),
            _ => None,
        })
        .collect();
    assert_eq!(nacks.len(), 1);
    assert_eq!(nacks[0].ranges[0].start, 1);
    // Retransmit arrives; the frame is held until capture + offset +
    // latency = 0 + 10 ms + 1 s.
    r.on_data(&frags[1], 3, 60_000);
    r.poll(60_000);
    assert!(drain_events(&mut r).is_empty());
    assert_eq!(r.release_at(0), Some(1_010_000));
    r.poll(1_009_999);
    assert!(drain_events(&mut r).is_empty());
    r.poll(1_010_000);
    match &drain_events(&mut r)[..] {
        [ReceiverEvent::Frame(f)] => assert_eq!(f.data, data),
        other => panic!("{other:?}"),
    }
}

#[test]
fn incomplete_frame_dropped_at_deadline() {
    let mut r = receiver();
    let data = vec![1u8; 200];
    let mut seq = 0;
    let frags: Vec<_> = fragment_with_size(info(0, 0), &data, &mut seq, 100)
        .unwrap()
        .collect();
    r.on_data(&frags[0], 0, 5_000);
    assert_eq!(r.release_at(0), Some(1_005_000));
    r.poll(1_005_000);
    assert!(drain_events(&mut r).is_empty());
    assert_eq!(r.next_timeout(), Some(1_005_001));
    r.poll(1_005_001);
    let ev = drain_events(&mut r);
    assert_eq!(
        ev,
        [
            ReceiverEvent::Lost {
                feed_id: 0,
                first_frame_seq: 0,
                count: 1,
                frame_type: Some(FrameType::VideoDelta)
            },
            ReceiverEvent::KeyframeNeeded { feed_id: 0 }
        ]
    );
    assert!(r.keyframe_needed(0));
    // The missing fragment arriving now is too late.
    r.on_data(&frags[1], 1, 1_005_002);
    assert_eq!(r.stats().too_late_packets, 1);
}

#[test]
fn link_hello_first_seq_recovers_a_lost_first_frame() {
    let mut r = receiver();
    let mut seq = 1_000;
    let first: Vec<_> = fragment_with_size(info(0, 0), &[1u8; 300], &mut seq, 100)
        .unwrap()
        .collect();
    let second: Vec<_> = fragment_with_size(info(1, 20_000), &[2u8; 100], &mut seq, 100)
        .unwrap()
        .collect();
    r.on_link_hello(
        &LinkHello {
            link_kind: crate::LinkKind::Wifi,
            client_version: crate::ClientVersion {
                major: 0,
                minor: 1,
                patch: 0,
            },
            send_ts: 0,
            first_seq: 1_000,
        },
        0,
    );
    // All of frame 0 is lost; frame 1 arrives first.
    r.on_data(&second[0], 3, 30_000);
    r.poll(40_000);
    let nacked: Vec<u32> = drain_tx(&mut r)
        .into_iter()
        .filter_map(|b| match b {
            Body::Nack(n) => Some(n),
            _ => None,
        })
        .flat_map(|n| n.ranges)
        .flat_map(|g| (0..u32::from(g.count)).map(move |i| g.start + i))
        .collect();
    assert_eq!(nacked, [1_000, 1_001, 1_002]);
    for (i, p) in first.iter().enumerate() {
        r.on_data(p, 4 + i as u64, 60_000);
    }
    r.poll(2_000_000);
    let frames: Vec<u32> = drain_events(&mut r)
        .into_iter()
        .filter_map(|e| match e {
            ReceiverEvent::Frame(f) => Some(f.frame_seq),
            _ => None,
        })
        .collect();
    assert_eq!(frames, [0, 1]);
}

#[test]
fn answers_probes_and_measures_rtt() {
    let mut r = receiver();
    let req = Probe {
        probe_id: 3,
        is_reply: false,
        send_ts: 42,
        echo_ts: 0,
    };
    r.on_probe(&req, 1_000);
    assert_eq!(
        drain_tx(&mut r),
        [Body::Probe(Probe {
            probe_id: 3,
            is_reply: true,
            send_ts: 1_000,
            echo_ts: 42
        })]
    );
    r.poll(2_000);
    let Some(Body::Probe(mine)) = r.poll_transmit() else {
        panic!("expected a probe");
    };
    r.on_probe(&probe_reply(&mine, 0).unwrap(), 52_000);
    assert_eq!(r.rtt().srtt_us(), 50_000);
}

#[test]
fn estimates_the_peer_clock_from_probe_replies() {
    // The peer clock is 9 s ahead; 5 ms each way.
    let mut r = receiver();
    let peer = |local: u64| local + 9_000_000;
    for i in 0..4u64 {
        let t = i * 250_000;
        r.poll(t);
        let mine = drain_tx(&mut r)
            .into_iter()
            .find_map(|b| match b {
                Body::Probe(p) if !p.is_reply => Some(p),
                _ => None,
            })
            .expect("a probe");
        assert!(!r.clock_sync().is_synced());
        let reply = probe_reply(&mine, peer(t + 5_000)).unwrap();
        r.on_probe(&reply, t + 10_000);
    }
    let sync = r.clock_sync();
    assert_eq!(sync.offset_us(1_000_000), Some(9_000_000));
    assert_eq!(sync.to_local(peer(2_000_000)), Some(2_000_000));
    assert_eq!(sync.estimate(1_000_000).unwrap().uncertainty_us, 5_000);
    assert_eq!(r.stats().clock_sync.samples, 4);
    // Requests from the peer are answered but are no sample.
    r.on_probe(
        &Probe {
            probe_id: 1,
            is_reply: false,
            send_ts: 5,
            echo_ts: 0,
        },
        1_100_000,
    );
    assert_eq!(r.stats().clock_sync.samples, 4);
}

#[test]
fn outside_samples_feed_the_clock_but_not_the_rtt() {
    let mut r = receiver();
    let rtt_before = *r.rtt();
    for i in 0..4u64 {
        let t = i * 5_000_000;
        r.on_clock_sample(&ProbeSample {
            sent_us: t,
            peer_us: t + 7_000_000 + 1_000,
            received_us: t + 2_000,
        });
    }
    assert_eq!(r.clock_sync().offset_us(15_000_000), Some(7_000_000));
    assert_eq!(*r.rtt(), rtt_before, "no RTT sample");
    assert_eq!(r.stats().probes.replies, 0);
}

#[test]
fn peer_clock_step_restarts_the_playout_baseline() {
    let mut r = receiver();
    let data = [5u8; 10];
    let mut seq = 0;
    // 3 s of frames, 10 ms after capture, every 100 ms.
    for i in 0..30u32 {
        let t = u64::from(i) * 100_000;
        let f = fragment_with_size(info(i, t), &data, &mut seq, 100).unwrap();
        r.on_data(&f.into_iter().next().unwrap(), u64::from(i), t + 10_000);
    }
    let now = 3_000_000;
    assert!(r.clock().baseline_us(now).is_some());
    let sample = |t: u64, step: u64| ProbeSample {
        sent_us: t,
        peer_us: t + 1_000 + step,
        received_us: t + 2_000,
    };
    for i in 0..4 {
        r.on_clock_sample(&sample(i * 250_000, 0));
    }
    // One odd reply changes nothing.
    r.on_clock_sample(&sample(1_000_000, 50_000_000));
    r.on_clock_sample(&sample(1_250_000, 0));
    assert!(r.clock().baseline_us(now).is_some());
    // The peer clock steps 50 s: the sync restarts after 8 replies, and
    // so does the baseline.
    for i in 0..8 {
        r.on_clock_sample(&sample(1_500_000 + i * 250_000, 50_000_000));
    }
    assert_eq!(r.stats().clock_sync.resets, 1);
    assert!(r.clock().baseline_us(now).is_none());
}

#[test]
fn reassembly_limits_cover_the_largest_budget() {
    use crate::reliability::{DEFAULT_LATENCY_US, MAX_LATENCY_US};
    let c = reassembler_config(MAX_LATENCY_US);
    assert_eq!(c.max_frame_age_us, 11_000_000);
    // 11 s of 60 fps video plus audio.
    assert_eq!(c.max_frames_in_flight, 1_320);
    assert!(c.max_frames_in_flight as u64 >= 11 * (60 + 50));
    // Short budgets keep the old floor.
    assert_eq!(
        reassembler_config(DEFAULT_LATENCY_US).max_frames_in_flight,
        512
    );
}

/// SWIRL-375: a raised budget delays the held frames; lowering it again
/// drops the ones already past their new release time (no burst) and asks
/// for a keyframe, and the next frame goes out on the new schedule.
#[test]
fn budget_grows_and_jumps_back_without_a_burst() {
    let mut r = Receiver::with_latency_max(ReliabilityConfig::with_latency(LAT), 3 * LAT).unwrap();
    let mut seq = 0;
    for i in 0..20u32 {
        let capture = u64::from(i) * 100_000;
        let mut fi = info(i, capture);
        if i == 0 {
            fi.frame_type = FrameType::VideoKey;
        }
        let frags: Vec<_> = fragment_with_size(fi, &[1u8; 50], &mut seq, 100)
            .unwrap()
            .collect();
        for f in &frags {
            r.on_data(f, u64::from(f.header.seq), capture + 10_000);
        }
    }
    assert_eq!(r.set_latency_us(3 * LAT, 1_000_000), 0);
    assert_eq!(r.latency_us(), 3 * LAT);
    r.poll(2_000_000);
    assert!(
        !drain_events(&mut r)
            .iter()
            .any(|e| matches!(e, ReceiverEvent::Frame(_)))
    );
    // Back to 1 s at 2.0 s: frames released before 2.0 s on the 1 s
    // schedule (captured up to 0.9 s) are dropped.
    assert_eq!(r.set_latency_us(LAT, 2_000_000), 10);
    let ev = drain_events(&mut r);
    assert_eq!(
        ev.iter()
            .filter(|e| matches!(e, ReceiverEvent::Lost { .. }))
            .count(),
        10
    );
    assert!(ev.contains(&ReceiverEvent::KeyframeNeeded { feed_id: 0 }));
    r.poll(2_000_000);
    assert!(drain_events(&mut r).is_empty(), "no burst");
    r.poll(2_010_000);
    match &drain_events(&mut r)[..] {
        [ReceiverEvent::Frame(f)] => assert_eq!(f.capture_ts, 1_000_000),
        other => panic!("{other:?}"),
    }
}

#[test]
fn growable_receiver_refuses_a_bad_max() {
    let c = ReliabilityConfig::with_latency(LAT);
    assert!(Receiver::with_latency_max(c, 11_000_000).is_err());
    let r = Receiver::with_latency_max(c, 10_000_000).unwrap();
    assert_eq!(r.latency_us(), LAT);
}
