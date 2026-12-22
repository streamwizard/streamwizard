use super::*;
use protocol::{Feedback, MAX_FRAGMENT_PAYLOAD, Receiver, ReceiverEvent};

const SID: u64 = 0x1122_3344_5566_7788;
const SECRET: [u8; 32] = [7u8; 32];

fn uplink() -> (Uplink, Sealer) {
    let mut up = Uplink::new(
        SID,
        &SECRET,
        3,
        LinkKind::Wifi,
        ReliabilityConfig::default(),
    )
    .unwrap();
    up.set_pacing(PacingConfig::off());
    (up, SessionKeys::derive(&SECRET, SID, Role::Server).sealer)
}

/// Hands the uplink a `FEEDBACK` carrying `pct`.
fn feedback(up: &mut Uplink, sealer: &mut Sealer, pct: Option<u8>) {
    let packet = Packet {
        link_id: 3,
        session_id: SID,
        tx_counter: 0,
        body: Body::Feedback(Feedback {
            target_bitrate_kbps: 0,
            keyframe_request: false,
            links: Vec::new(),
            fec_parity_pct: pct,
            latency_ms: None,
        }),
    };
    let mut buf = vec![0u8; MAX_DATAGRAM];
    let n = sealer.seal(&packet, &mut buf).unwrap().len;
    buf.truncate(n);
    up.on_datagram(&mut buf, 0).unwrap();
}

fn drain(up: &mut Uplink, now_us: u64) -> Vec<Outgoing> {
    std::iter::from_fn(|| up.poll_send(now_us).unwrap()).collect()
}

fn kinds(out: &[Outgoing]) -> (usize, usize) {
    let data = out
        .iter()
        .filter(|o| o.packet_type == PacketType::Data)
        .count();
    let rep = out
        .iter()
        .filter(|o| o.packet_type == PacketType::FecRepair)
        .count();
    (data, rep)
}

#[test]
fn parity_counts() {
    use protocol::fec_parity_count;
    assert_eq!(fec_parity_count(10, 25), 3);
    assert_eq!(fec_parity_count(1, 10), 1);
    assert_eq!(fec_parity_count(64, 40), 26);
    assert_eq!(fec_parity_count(64, 100), 64);
}

#[test]
fn no_repairs_while_off() {
    let (mut up, mut sealer) = uplink();
    feedback(&mut up, &mut sealer, Some(0));
    up.queue_frame(
        0,
        FrameType::VideoKey,
        0,
        vec![1; 10 * MAX_FRAGMENT_PAYLOAD],
        0,
    )
    .unwrap();
    let out = drain(&mut up, 0);
    assert_eq!(kinds(&out), (10, 0));
    assert_eq!(up.fec_sent(), (0, 0));
}

#[test]
fn repairs_follow_the_frame_and_rebuild_it() {
    let (mut up, mut sealer) = uplink();
    feedback(&mut up, &mut sealer, Some(25));
    // FEEDBACK without the field keeps the value.
    feedback(&mut up, &mut sealer, None);
    assert_eq!(up.fec_parity_pct(), 25);
    let data: Vec<u8> = (0..10 * FEC_FRAGMENT_PAYLOAD).map(|i| i as u8).collect();
    up.queue_frame(0, FrameType::VideoKey, 0, data.clone(), 0)
        .unwrap();
    up.queue_frame(0, FrameType::VideoDelta, 1, vec![9; 100], 0)
        .unwrap();
    let mut out = drain(&mut up, 0);
    // 10 DATA, 3 repairs (ceil(10 × 25 %)), then the next frame (1 DATA, 1 repair).
    let types: Vec<_> = out.iter().map(|o| o.packet_type).collect();
    assert_eq!(&types[10..13], &[PacketType::FecRepair; 3]);
    assert_eq!(types[13], PacketType::Data);
    assert_eq!(kinds(&out), (11, 4));
    assert_eq!(up.fec_sent(), (4, 0));
    // The ingest loses 3 of the first frame's fragments and rebuilds them.
    let keys = SessionKeys::derive(&SECRET, SID, Role::Server);
    let mut opener = keys.opener;
    let mut rx = Receiver::new(ReliabilityConfig::default()).unwrap();
    rx.set_fec_active(true);
    for (i, o) in out.iter_mut().enumerate() {
        let p = opener.open(&mut o.bytes).unwrap();
        match p.body {
            Body::Data(_) if [2, 5, 7].contains(&i) => {}
            Body::Data(m) => rx.on_data(&m, p.tx_counter, 1_000),
            Body::FecRepair(r) => rx.on_fec_repair(&r, p.tx_counter, 1_000),
            other => panic!("{other:?}"),
        }
    }
    assert_eq!(rx.stats().fec.rebuilt, 3);
    rx.poll(10_000_000);
    let frames: Vec<_> = std::iter::from_fn(|| rx.poll_event())
        .filter_map(|e| match e {
            ReceiverEvent::Frame(f) => Some(f),
            _ => None,
        })
        .collect();
    assert_eq!(frames[0].data, data);
}

#[test]
fn big_frames_split_into_blocks_of_64() {
    let (mut up, mut sealer) = uplink();
    feedback(&mut up, &mut sealer, Some(10));
    up.queue_frame(
        0,
        FrameType::VideoDelta,
        0,
        vec![3; 100 * FEC_FRAGMENT_PAYLOAD],
        0,
    )
    .unwrap();
    let out = drain(&mut up, 0);
    // 64 → 7 repairs, 36 → 4.
    assert_eq!(kinds(&out), (100, 11));
}

#[test]
fn audio_is_sent_again_30_ms_later() {
    let (mut up, mut sealer) = uplink();
    feedback(&mut up, &mut sealer, Some(10));
    up.queue_frame(0, FrameType::Audio, 0, vec![5; 300], 1_000)
        .unwrap();
    let first = drain(&mut up, 1_000);
    assert_eq!(kinds(&first), (1, 0));
    assert!(drain(&mut up, 30_999).is_empty());
    assert_eq!(up.next_send_us(), Some(31_000));
    let mut copy = drain(&mut up, 31_000);
    assert_eq!(copy.len(), 1);
    assert_eq!(copy[0].seq, first[0].seq);
    assert!(copy[0].duplicate);
    let mut opener = SessionKeys::derive(&SECRET, SID, Role::Server).opener;
    let mut first = first;
    let a = opener.open(&mut first[0].bytes).unwrap().tx_counter;
    let b = opener.open(&mut copy[0].bytes).unwrap().tx_counter;
    assert!(b > a);
    assert_eq!(up.fec_sent(), (0, 1));
    // Off: no copy.
    feedback(&mut up, &mut sealer, Some(0));
    up.queue_frame(0, FrameType::Audio, 50_000, vec![5; 300], 50_000)
        .unwrap();
    assert_eq!(drain(&mut up, 50_000).len(), 1);
    assert!(drain(&mut up, 90_000).is_empty());
}

#[test]
fn fallback_runs_on_the_bitrate_silence_clock() {
    use crate::{BitrateControl, BitrateLimits};
    let (mut up, mut sealer) = uplink();
    let mut rate = BitrateControl::new(BitrateLimits {
        start_kbps: 4_000,
        ..BitrateLimits::default()
    });
    let mut t = 0;
    // Sending, no FEEDBACK or ACK: nothing for the first second.
    while t < 1_000_000 {
        rate.on_data_sent(t);
        assert_eq!(rate.poll(t), None);
        up.set_fec_fallback(rate.in_fallback());
        assert_eq!(up.fec_parity_pct(), 0, "{t}");
        t += 100_000;
    }
    // At 1 s the bitrate steps down and the parity floor starts with it.
    rate.on_data_sent(t);
    assert!(rate.poll(t).is_some());
    up.set_fec_fallback(rate.in_fallback());
    assert_eq!(up.fec_parity_pct(), 20);
    // max(last, 20 %): a higher ingest value stays.
    feedback(&mut up, &mut sealer, Some(30));
    assert_eq!(up.fec_parity_pct(), 30);
    // A FEEDBACK ends the fallback: back to the ingest's value.
    feedback(&mut up, &mut sealer, Some(0));
    up.set_fec_fallback(true);
    assert_eq!(up.fec_parity_pct(), 20);
    rate.on_feedback(0, t + 1);
    up.set_fec_fallback(rate.in_fallback());
    assert_eq!(up.fec_parity_pct(), 0);
}

/// SWIRL-281 review: the encoder share follows the bytes FEC really adds.
/// 4-packet frames at 10 % get one repair each (the minimum), plus the
/// audio copies: far more than 10 %.
#[test]
fn encoder_share_follows_the_measured_overhead() {
    let (mut up, mut sealer) = uplink();
    feedback(&mut up, &mut sealer, Some(10));
    let mut t = 0;
    let (mut video, mut extra) = (0u64, 0u64);
    while t < 1_000_000 {
        up.queue_frame(
            0,
            FrameType::VideoDelta,
            t,
            vec![7; 4 * FEC_FRAGMENT_PAYLOAD],
            t,
        )
        .unwrap();
        up.queue_frame(0, FrameType::Audio, t, vec![5; 300], t)
            .unwrap();
        for o in drain(&mut up, t) {
            let n = o.bytes.len() as u64;
            match (o.packet_type, o.duplicate, n > 1000) {
                (PacketType::FecRepair, _, _) | (PacketType::Data, true, _) => extra += n,
                (PacketType::Data, false, true) => video += n,
                _ => {}
            }
        }
        t += 33_333;
    }
    let o = up.fec_overhead_permille(t);
    let real = (extra * 1000 / video) as u32;
    assert!(o.abs_diff(real) <= 30, "{o} vs {real}");
    assert!(o > 250, "one repair per 4 packets and the copies: {o}");
    let share = crate::encoder_kbps(1_000, o);
    assert!(share < 800, "not 1000 / 1.1: {share}");
}

/// SWIRL-281 review: repairs of a frame that waited too long are dropped
/// before fresh media goes out.
#[test]
fn stale_repairs_are_dropped_before_fresh_media() {
    let (mut up, mut sealer) = uplink();
    feedback(&mut up, &mut sealer, Some(30));
    up.queue_frame(
        0,
        FrameType::VideoDelta,
        0,
        vec![1; 2 * FEC_FRAGMENT_PAYLOAD],
        0,
    )
    .unwrap();
    // The frame's two DATA go out; then the phone stalls.
    let first: Vec<_> = (0..2).filter_map(|_| up.poll_send(0).unwrap()).collect();
    assert_eq!(kinds(&first), (2, 0));
    let late = 2_000_000;
    up.queue_frame(0, FrameType::VideoDelta, 1, vec![2; 100], late)
        .unwrap();
    let out = drain(&mut up, late);
    assert_eq!(out[0].packet_type, PacketType::Data, "fresh media first");
    assert_eq!(up.fec_repairs_dropped(), 1);
    assert_eq!(up.fec_sent().0, 1, "only the fresh frame's repair");
}

/// SWIRL-281 re-review: a stall leaves audio copies over almost no video.
/// That is no 50x overhead: the encoder share stays near the parity.
#[test]
fn audio_copies_over_a_video_stall_do_not_crush_the_encoder_share() {
    let (mut up, mut sealer) = uplink();
    feedback(&mut up, &mut sealer, Some(20));
    let mut t = 0;
    // 1 s of video and audio, then 3.5 s of audio only (video stalled).
    while t < 4_500_000 {
        if t < 1_000_000 {
            up.queue_frame(
                0,
                FrameType::VideoDelta,
                t,
                vec![7; 4 * FEC_FRAGMENT_PAYLOAD],
                t,
            )
            .unwrap();
        }
        up.queue_frame(0, FrameType::Audio, t, vec![5; 300], t)
            .unwrap();
        drain(&mut up, t);
        t += 21_333;
    }
    let o = up.fec_overhead_permille(t);
    assert!(o <= 600, "clamped: {o}");
    assert!(crate::encoder_kbps(5_000, o) >= 5_000 * 10 / 16, "{o}");
    // Nothing but audio for the whole window: the parity alone.
    while t < 9_000_000 {
        up.queue_frame(0, FrameType::Audio, t, vec![5; 300], t)
            .unwrap();
        drain(&mut up, t);
        t += 21_333;
    }
    assert_eq!(up.fec_overhead_permille(t), 200);
}

/// SWIRL-281 re-review: a steady IPPP stream (keyframe every 2 s, small
/// deltas) with FEC on settles; the encoder target is not sent again for
/// keyframe/delta swings.
#[test]
fn a_steady_gop_does_not_resend_the_encoder_target() {
    let (mut up, mut sealer) = uplink();
    feedback(&mut up, &mut sealer, Some(20));
    let mut sent = None;
    let mut resends_after_settling = 0;
    let mut t = 0;
    let mut n = 0u64;
    while t < 20_000_000 {
        let len = if n.is_multiple_of(60) { 60 } else { 6 } * FEC_FRAGMENT_PAYLOAD;
        let ft = if n.is_multiple_of(60) {
            FrameType::VideoKey
        } else {
            FrameType::VideoDelta
        };
        up.queue_frame(0, ft, t, vec![3; len], t).unwrap();
        up.queue_frame(0, FrameType::Audio, t, vec![5; 300], t)
            .unwrap();
        drain(&mut up, t);
        let o = up.fec_overhead_permille(t);
        match sent {
            Some(s) if !crate::encoder_share_moved(s, o) => {}
            _ => {
                if t > 8_000_000 {
                    resends_after_settling += 1;
                }
                sent = Some(o);
            }
        }
        t += 33_333;
        n += 1;
    }
    assert_eq!(resends_after_settling, 0, "last overhead {sent:?}");
}

/// SWIRL-281 with SWIRL-319: retransmits first, then FEC repairs and due
/// audio copies, then new media. Repairs are no retransmit burst for the
/// repair back-off.
#[test]
fn retransmits_then_fec_then_new_media() {
    let (mut up, mut sealer) = uplink();
    feedback(&mut up, &mut sealer, Some(30));
    up.queue_frame(
        0,
        FrameType::VideoDelta,
        0,
        vec![1; 3 * FEC_FRAGMENT_PAYLOAD],
        0,
    )
    .unwrap();
    // The frame's 3 DATA go out; its repair waits.
    let first: Vec<_> = (0..3).filter_map(|_| up.poll_send(0).unwrap()).collect();
    assert_eq!(kinds(&first), (3, 0));
    let lost = first[1].seq.unwrap();
    // The ingest NACKs one of them; a new frame is queued.
    let nack = Body::Nack(protocol::Nack {
        ranges: vec![protocol::SeqRange {
            start: lost,
            count: 1,
        }],
    });
    let packet = Packet {
        link_id: 3,
        session_id: SID,
        tx_counter: 0,
        body: nack,
    };
    let mut buf = vec![0u8; MAX_DATAGRAM];
    let n = sealer.seal(&packet, &mut buf).unwrap().len;
    buf.truncate(n);
    up.on_datagram(&mut buf, 1_000).unwrap();
    up.queue_frame(0, FrameType::VideoDelta, 2, vec![2; 100], 1_000)
        .unwrap();
    let out = drain(&mut up, 1_000);
    let order: Vec<_> = out.iter().map(|o| (o.packet_type, o.retransmit)).collect();
    assert_eq!(order[0], (PacketType::Data, true), "{order:?}");
    assert_eq!(order[1], (PacketType::FecRepair, false), "{order:?}");
    assert_eq!(order[2], (PacketType::Data, false), "{order:?}");
    // Only the retransmit counts for the back-off's lost-retransmit check.
    assert_eq!(up.sender_stats().retransmit.retransmitted, 1);
}
