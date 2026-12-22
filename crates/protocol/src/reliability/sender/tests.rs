// SPDX-License-Identifier: MIT
use super::*;
use crate::body::SeqRange;
use crate::frag::{FrameInfo, fragment_with_size};
use crate::media::FrameType;
use crate::reliability::MIN_LATENCY_US;

fn sender() -> Sender {
    Sender::new(ReliabilityConfig::default()).unwrap()
}

fn send_frame(s: &mut Sender, data: &[u8], next_seq: &mut u32, capture_ts: u64) {
    let info = FrameInfo {
        pts_offset: 0,
        feed_id: 0,
        frame_seq: 0,
        capture_ts,
        frame_type: FrameType::VideoKey,
        priority: 0,
    };
    for p in fragment_with_size(info, data, next_seq, 100).unwrap() {
        s.on_data_sent(&p, capture_ts);
    }
}

fn probes(s: &mut Sender) -> usize {
    std::iter::from_fn(|| s.poll_transmit())
        .filter(|b| matches!(b, Body::Probe(p) if !p.is_reply))
        .count()
}

#[test]
fn plugin_sender_probes_only_while_media_flows() {
    let mut s = Sender::new(ReliabilityConfig::plugin()).unwrap();
    // Idle: no probe and no timer, for any time.
    for t in [0, 250_000, 10_000_000, 60_000_000] {
        s.poll(t);
        assert_eq!(probes(&mut s), 0, "{t}");
    }
    assert_eq!(s.next_timeout(), Some(u64::MAX));
    // A probe request is still answered.
    s.on_probe(
        &Probe {
            probe_id: 3,
            is_reply: false,
            send_ts: 1,
            echo_ts: 0,
        },
        60_000_000,
    );
    assert!(matches!(s.poll_transmit(), Some(Body::Probe(p)) if p.is_reply));
    // Media: probes at the probe interval while it flows...
    let mut seq = 0;
    let t0 = 61_000_000;
    let mut sent = 0;
    for i in 0..40u64 {
        let t = t0 + i * 25_000; // 1 s of frames
        send_frame(&mut s, &[1; 50], &mut seq, t);
        s.poll(t);
        sent += probes(&mut s);
    }
    assert_eq!(sent, 4, "one every 250 ms over 1 s");
    // ...and none 1 s after the last DATA.
    let last = t0 + 39 * 25_000;
    let mut t = last;
    while t < last + 20_000_000 {
        s.poll(t);
        sent += probes(&mut s);
        t = s.next_timeout().unwrap().max(t + 1).min(t + 100_000);
    }
    assert_eq!(sent, 8, "probes stop within 1 s after the media");
    assert_eq!(s.buffered_packets(), 0, "expired after the budget");
    assert_eq!(s.next_timeout(), Some(u64::MAX));
}

#[test]
fn phone_sender_probes_when_idle() {
    let mut s = sender();
    let mut sent = 0;
    for t in (0..2_000_000).step_by(50_000) {
        s.poll(t);
        sent += probes(&mut s);
    }
    assert_eq!(sent, 8);
}

#[test]
fn nack_then_retransmit_then_ack() {
    let mut s = sender();
    let data: Vec<u8> = (0..=255).collect();
    let mut seq = 10;
    send_frame(&mut s, &data, &mut seq, 0);
    assert_eq!(s.buffered_packets(), 3);
    s.on_nack(
        &Nack {
            ranges: vec![SeqRange {
                start: 11,
                count: 1,
            }],
        },
        40_000,
    );
    assert_eq!(s.next_timeout(), Some(0));
    let p = s.poll_retransmit(40_000).unwrap();
    assert_eq!(p.header.seq, 11);
    assert_eq!(p.header.frag_index, 1);
    assert_eq!(p.payload, &data[100..200]);
    assert!(s.poll_retransmit(40_000).is_none());
    s.on_ack(&Ack {
        next_expected: 13,
        ranges: vec![],
    });
    assert_eq!(s.buffered_packets(), 0);
    let st = s.stats();
    assert_eq!((st.retransmit.retransmitted, st.retransmit.acked), (1, 3));
}

#[test]
fn expiry_on_poll_and_before_retransmit() {
    let mut s = sender();
    let mut seq = 0;
    send_frame(&mut s, &[1; 50], &mut seq, 1_000_000);
    // Initial SRTT 100 ms: deadline 1 s + 2 s - 50 ms.
    assert_eq!(s.next_timeout(), Some(0)); // first probe due
    s.poll(0);
    assert!(s.poll_transmit().is_some());
    assert_eq!(s.next_timeout(), Some(250_000));
    s.poll(250_000);
    s.poll_transmit();
    s.on_nack(
        &Nack {
            ranges: vec![SeqRange { start: 0, count: 1 }],
        },
        2_950_000,
    );
    // Queued, but expired by the time it is polled.
    assert!(s.poll_retransmit(2_950_001).is_none());
    assert_eq!(s.stats().retransmit.expired, 1);
}

/// SWIRL-344: a seq NACKed several times while the uplink is too slow to
/// send it leaves the queue once, and its once-per-SRTT timer starts at the
/// send, not at the NACK.
#[test]
fn seq_nacked_before_its_send_leaves_once_timed_from_the_send() {
    let mut s = sender();
    let mut seq = 10;
    send_frame(&mut s, &[7; 300], &mut seq, 0);
    let nack11 = Nack {
        ranges: vec![SeqRange {
            start: 11,
            count: 1,
        }],
    };
    let srtt = s.rtt().srtt_us();
    // Three NACKs, each more than one SRTT apart, before any send.
    for t in [40_000, 40_000 + srtt + 1, 40_000 + 2 * (srtt + 1)] {
        s.on_nack(&nack11, t);
    }
    let sent_at = 400_000;
    let out: Vec<u32> =
        std::iter::from_fn(|| s.poll_retransmit(sent_at).map(|p| p.header.seq)).collect();
    assert_eq!(out, [11]);
    let st = s.stats().retransmit;
    assert_eq!((st.retransmitted, st.suppressed), (1, 2));
    // Within one SRTT of the send: still suppressed.
    s.on_nack(&nack11, sent_at + srtt - 1);
    assert!(!s.retransmits_queued());
    // One SRTT after the send: resent again.
    s.on_nack(&nack11, sent_at + srtt);
    assert_eq!(s.poll_retransmit(sent_at + srtt).unwrap().header.seq, 11);
    assert!(s.poll_retransmit(sent_at + srtt).is_none());
}

/// Polls and returns the seqs resent at `now`.
fn resent_at(s: &mut Sender, now: u64) -> Vec<u32> {
    s.poll(now);
    while s.poll_transmit().is_some() {}
    std::iter::from_fn(|| s.poll_retransmit(now).map(|p| p.header.seq)).collect()
}

fn rtt_sample(s: &mut Sender, rtt_us: u64, at: u64) {
    let reply = |p: &Probe| probe_reply(p, 0).unwrap();
    s.poll(at);
    let Some(Body::Probe(p)) = s.poll_transmit() else {
        panic!("probe due");
    };
    s.on_probe(&reply(&p), at + rtt_us);
}

#[test]
fn pto_is_rto_plus_ack_delay() {
    let mut s = sender();
    // Initial RTT 100 ms: RTO = 100 + 4 × 50 = 300 ms, plus the 100 ms
    // ACK interval.
    assert_eq!(s.rtt().rto_us(), 300_000);
    assert_eq!(s.pto_us(), 400_000);
    // On localhost (RTT 500 us, no variance) the RTO is 1.5 ms, but the
    // PTO still waits for the receiver's ACK interval.
    let mut t = 0;
    for _ in 0..40 {
        rtt_sample(&mut s, 500, t);
        t += 250_000;
    }
    assert_eq!(s.rtt().srtt_us(), 500);
    assert_eq!(s.rtt().rto_us(), 1_500);
    assert_eq!(s.pto_us(), 101_500);
}

#[test]
fn tail_loss_probe_after_quiet_pto_with_backoff() {
    let mut s = sender();
    let mut seq = 0;
    send_frame(&mut s, &[1; 250], &mut seq, 1_000);
    s.poll(1_000);
    s.poll_transmit();
    // PTO 400 ms after the last send.
    assert_eq!(s.next_timeout(), Some(251_000)); // RTT probe first
    assert!(resent_at(&mut s, 400_999).is_empty());
    assert_eq!(s.next_timeout(), Some(401_000));
    assert_eq!(resent_at(&mut s, 401_000), [2]);
    // No ACK progress: the next probe waits 2 × PTO, then 4 × PTO.
    assert_eq!(s.pto_us(), 800_000);
    assert!(resent_at(&mut s, 1_200_999).is_empty());
    assert_eq!(resent_at(&mut s, 1_201_000), [2]);
    assert_eq!(s.pto_us(), 1_600_000);
    // An ACK without progress (nothing new covered) keeps the backoff.
    s.on_ack(&Ack {
        next_expected: 0,
        ranges: vec![],
    });
    assert_eq!(s.pto_us(), 1_600_000);
    // ACK progress resets it.
    s.on_ack(&Ack {
        next_expected: 1,
        ranges: vec![],
    });
    assert_eq!(s.pto_us(), 400_000);
    // Once everything is ACKed there is nothing to probe.
    s.on_ack(&Ack {
        next_expected: 3,
        ranges: vec![],
    });
    assert!(resent_at(&mut s, 2_900_000).is_empty());
    assert_eq!(s.stats().retransmit.tail_probes, 2);
}

#[test]
fn pto_backoff_is_capped_at_the_latency_budget() {
    let mut s = Sender::new(ReliabilityConfig::with_latency(MIN_LATENCY_US)).unwrap();
    let mut seq = 0;
    send_frame(&mut s, &[1; 50], &mut seq, 0);
    assert_eq!(resent_at(&mut s, 400_000), [0]);
    assert_eq!(s.pto_us(), MIN_LATENCY_US, "800 ms, not 2 × 400 ms");
    s.pto_count = 40;
    assert_eq!(s.pto_us(), MIN_LATENCY_US);
}

#[test]
fn new_data_resets_the_backoff() {
    let mut s = sender();
    let mut seq = 0;
    send_frame(&mut s, &[1; 50], &mut seq, 0);
    assert_eq!(resent_at(&mut s, 400_000), [0]);
    assert_eq!(s.pto_us(), 800_000);
    send_frame(&mut s, &[2; 50], &mut seq, 500_000);
    assert_eq!(s.pto_us(), 400_000);
    assert!(resent_at(&mut s, 899_999).is_empty());
    assert_eq!(resent_at(&mut s, 900_000), [1]);
}

#[test]
fn steady_stream_sends_no_tail_probes() {
    // 30 fps on a 1 ms link: frames 33 ms apart, ACKs every 100 ms. The
    // old one-RTO probe fired between every two frames.
    let mut s = sender();
    let mut seq = 0;
    let mut t = 0;
    for _ in 0..40 {
        rtt_sample(&mut s, 1_000, t);
        t += 250_000;
    }
    assert!(s.rtt().rto_us() <= 2_000);
    for i in 0..300u64 {
        let now = t + i * 33_333;
        send_frame(&mut s, &[1; 150], &mut seq, now);
        for step in 1..33 {
            resent_at(&mut s, now + step * 1_000);
        }
        if i % 3 == 2 {
            s.on_ack(&Ack {
                next_expected: seq,
                ranges: vec![],
            });
        }
    }
    assert_eq!(s.stats().retransmit.retransmitted, 0);
}

#[test]
fn no_probe_for_a_packet_past_its_deadline() {
    let mut s = sender();
    let mut seq = 0;
    // Captured long ago: deadline 0 + 2 s - 50 ms.
    send_frame(&mut s, &[1; 50], &mut seq, 0);
    s.last_activity_us = 1_900_000;
    assert!(resent_at(&mut s, 2_300_000).is_empty());
    assert_eq!(s.stats().retransmit.tail_probes, 0);
    assert_eq!(s.buffered_packets(), 0, "expired instead");
}

#[test]
fn answers_probes() {
    let mut s = sender();
    s.on_probe(
        &Probe {
            probe_id: 1,
            is_reply: false,
            send_ts: 5,
            echo_ts: 0,
        },
        9,
    );
    assert_eq!(
        s.poll_transmit(),
        Some(Body::Probe(Probe {
            probe_id: 1,
            is_reply: true,
            send_ts: 9,
            echo_ts: 5
        }))
    );
}

#[test]
fn estimates_the_peer_clock_from_probe_replies() {
    // The peer clock is 2 s behind; 1 ms up, 3 ms down (1 ms error).
    let mut s = sender();
    for i in 0..4u64 {
        let t = 10_000_000 + i * 250_000;
        s.poll(t);
        let mine = std::iter::from_fn(|| s.poll_transmit())
            .find_map(|b| match b {
                Body::Probe(p) if !p.is_reply => Some(p),
                _ => None,
            })
            .expect("a probe");
        let reply = probe_reply(&mine, t + 1_000 - 2_000_000).unwrap();
        s.on_probe(&reply, t + 4_000);
    }
    let e = s.clock_sync().estimate(11_000_000).unwrap();
    assert_eq!(e.offset_us, -2_000_000 - 1_000);
    assert_eq!(e.uncertainty_us, 2_000);
    assert_eq!(s.stats().clock_sync.samples, 4);
}
