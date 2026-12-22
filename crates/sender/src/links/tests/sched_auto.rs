use super::*;

#[test]
fn auto_puts_video_on_the_link_with_the_most_free_room() {
    let mut a = Auto::default();
    let mut l = two();
    l[0].inflight_bytes = 10_000;
    l[1].inflight_bytes = 50_000;
    assert_eq!(one_slot(a.route(DELTA, &l, 1_000 * MS)), 0);
    l[0].inflight_bytes = 60_000;
    l[1].inflight_bytes = 10_000;
    assert_eq!(one_slot(a.route(DELTA, &l, 1_001 * MS)), 1);
    // Equal room: the lower slot.
    l[0].inflight_bytes = 10_000;
    assert_eq!(one_slot(a.route(DELTA, &l, 1_002 * MS)), 0);
    // A dead link gets nothing, however much room it has.
    l[0].alive = false;
    l[0].inflight_bytes = 0;
    l[1].inflight_bytes = 500_000;
    assert_eq!(one_slot(a.route(DELTA, &l, 1_003 * MS)), 1);
    // No link has room: the lowest in flight / allowance.
    l[0].alive = true;
    l[0].inflight_bytes = 200_000;
    l[1].inflight_bytes = 100_000;
    assert_eq!(one_slot(a.route(DELTA, &l, 1_004 * MS)), 1);
    assert_eq!(a.allowance(0), Some(auto::WIN_INIT));
}

#[test]
fn auto_with_one_link_is_the_failover() {
    let mut a = Auto::new(&[(10, 0)], WhenAlone::KeepLimit, BUDGET);
    let mut f = Failover::default();
    let mut l = [view(0, true, Some(20))];
    for i in 0..200u64 {
        l[0].alive = i % 50 < 40;
        l[0].inflight_bytes = i * 5_000;
        let now = i * 7 * MS;
        for c in [
            KEY,
            DELTA,
            AUDIO,
            PacketClass::Original(FrameType::VideoConfig),
            PacketClass::Retransmit,
        ] {
            assert_eq!(a.route(c, &l, now), f.route(c, &l, now), "{i} {c:?}");
        }
        assert_eq!(a.primary(&l, now), f.primary(&l, now));
    }
}

#[test]
fn auto_moves_the_video_off_a_congested_link_and_back_without_flapping() {
    let mut a = Auto::default();
    let mut l = two();
    // Link 1 carries the video (link 0 is nearly full).
    l[0].inflight_bytes = 60_000;
    l[1].inflight_bytes = 10_000;
    let mut t = 1_000 * MS;
    assert_eq!(one_slot(a.route(DELTA, &l, t)), 1);
    // Its RTT now jumps (a queue of 180 ms): congested, allowance
    // halved, and the video goes to the calm link 0 although link 1
    // still has more room.
    l[1].rtt_now_us = Some(200 * MS);
    t += 20 * MS;
    assert_eq!(one_slot(a.route(DELTA, &l, t)), 0);
    assert!(a.congested(1));
    assert_eq!(a.allowance(1), Some(auto::WIN_INIT / 2));
    // The queue is gone, but the link stays congested for 500 ms.
    l[1].rtt_now_us = Some(20 * MS);
    for _ in 0..20 {
        t += 20 * MS;
        assert_eq!(one_slot(a.route(DELTA, &l, t)), 0);
    }
    assert!(a.congested(1));
    t += 200 * MS;
    a.route(DELTA, &l, t);
    assert!(!a.congested(1));
    // Calm again: it takes video when it has the most room.
    assert_eq!(one_slot(a.route(DELTA, &l, t + 10 * MS)), 1);
    // RTT noise below the threshold (30 ms over the baseline) never
    // counts as congestion.
    for i in 0..500u64 {
        t += 10 * MS;
        l[1].rtt_now_us = Some(if i % 2 == 0 { 45 * MS } else { 20 * MS });
        l[1].rtt_latest_us = l[1].rtt_now_us;
        a.route(DELTA, &l, t);
        assert!(!a.congested(1), "{i}");
    }
}

#[test]
fn auto_allowance_cuts_on_loss_and_grows_with_use() {
    let mut a = Auto::default();
    let mut l = two();
    l[1].delivered_kbps = 20_000;
    let mut t = 1_000 * MS;
    a.route(DELTA, &l, t);
    // New NACKs of its own originals with 2 % recent loss: a cut.
    l[1].nacked_alone = 3;
    l[1].loss_permille = 20;
    t += 20 * MS;
    a.route(DELTA, &l, t);
    assert_eq!(a.allowance(1), Some(auto::WIN_INIT / 2));
    // Sparse loss (below 1 %) is no congestion signal.
    let mut b = Auto::default();
    let mut m = two();
    b.route(DELTA, &m, t);
    m[1].nacked_alone = 1;
    m[1].loss_permille = 5;
    b.route(DELTA, &m, t + 20 * MS);
    assert!(!b.congested(1));
    // Growth: only while calm and using three quarters of it, up to
    // what it delivered in 500 ms (20 Mbit/s: 1.25 MB).
    l[1].nacked_alone = 3;
    t += 600 * MS;
    a.route(DELTA, &l, t);
    assert!(!a.congested(1));
    let w = a.allowance(1).unwrap();
    l[1].inflight_bytes = w;
    for _ in 0..40 {
        t += 50 * MS;
        l[1].inflight_bytes = a.allowance(1).unwrap();
        a.route(DELTA, &l, t);
    }
    let grown = a.allowance(1).unwrap();
    assert!(grown > 10 * w && grown <= 1_250_000, "{w} -> {grown}");
    // Unused: no growth; and the cap follows the delivered rate.
    l[1].inflight_bytes = 0;
    l[1].delivered_kbps = 0;
    t += 50 * MS;
    a.route(DELTA, &l, t);
    assert_eq!(a.allowance(1), Some(auto::WIN_INIT));
}

#[test]
fn auto_keyframes_audio_and_retransmits() {
    // A short budget: few NACK rounds fit, so keyframe copies are on.
    let mut a = Auto::new(&[], WhenAlone::default(), 300 * MS);
    let mut l = [
        view(0, true, Some(30)),
        view(1, true, Some(20)),
        view(2, true, Some(60)),
    ];
    l[0].inflight_bytes = 10_000;
    let t = 1_000 * MS;
    // A keyframe: the most room (1), plus the best other calm link
    // with room (0, lower cost than 2).
    assert_eq!(a.route(KEY, &l, t), LinkSet(0b011));
    // Audio and config: the two best links by cost.
    assert_eq!(a.route(AUDIO, &l, t), LinkSet(0b011));
    assert_eq!(
        a.route(PacketClass::Original(FrameType::AudioConfig), &l, t),
        LinkSet(0b011)
    );
    // A retransmit: one link, the one with the most room.
    assert_eq!(a.route(PacketClass::Retransmit, &l, t), LinkSet(0b010));
    // Link 0 congested: no keyframe copy there, and it is no longer
    // one of the two best for audio.
    l[0].rtt_now_us = Some(150 * MS);
    let t = t + 20 * MS;
    assert_eq!(a.route(KEY, &l, t), LinkSet(0b110));
    assert_eq!(a.route(AUDIO, &l, t), LinkSet(0b110));
    // Copies only where there is room.
    l[2].inflight_bytes = 100_000;
    assert_eq!(a.route(KEY, &l, t), LinkSet(0b010));
}

#[test]
fn auto_limit_holds_the_video_share() {
    let mut a = Auto::new(&[(11, 10)], WhenAlone::UseFully, BUDGET);
    let mut l = two();
    l[0].inflight_bytes = 50_000;
    // Link 1 has 20 % of the last second's video: not more, though it
    // has more room.
    l[0].video_bytes = 80_000;
    l[1].video_bytes = 20_000;
    let t = 1_000 * MS;
    assert_eq!(one_slot(a.route(DELTA, &l, t)), 0);
    assert_eq!(a.limit_state(11, t), LimitState::Held);
    assert_eq!(a.limit_state(10, t), LimitState::Free);
    // Below its limit: the normal choice.
    l[0].video_bytes = 95_000;
    l[1].video_bytes = 5_000;
    assert_eq!(one_slot(a.route(DELTA, &l, t + 1)), 1);
    // The held mark fades after a second.
    assert_eq!(a.limit_state(11, t + 1_100 * MS), LimitState::Free);
    // Over a run the share stays at about 10 % of the bytes.
    let mut a = Auto::new(&[(11, 10)], WhenAlone::UseFully, BUDGET);
    let mut l = two();
    l[0].inflight_bytes = 30_000;
    let (mut on, mut total) = ([0u64; 2], 0u64);
    for i in 0..2000u64 {
        l[0].video_bytes = on[0];
        l[1].video_bytes = on[1];
        let s = one_slot(a.route(DELTA, &l, 1_000 * MS + i));
        on[usize::from(s)] += auto::DATAGRAM;
        total += auto::DATAGRAM;
    }
    let share = on[1] as f64 / total as f64;
    assert!((0.09..=0.101).contains(&share), "{share}");
}

#[test]
fn auto_limit_0_is_standby() {
    let mut a = Auto::new(&[(11, 0)], WhenAlone::UseFully, BUDGET);
    let mut l = two();
    l[0].inflight_bytes = 60_000;
    for i in 0..100u64 {
        let t = 1_000 * MS + i * MS;
        assert_eq!(one_slot(a.route(DELTA, &l, t)), 0);
        assert_eq!(a.route(KEY, &l, t), LinkSet::one(0), "no keyframe copy");
        assert_eq!(a.route(PacketClass::Retransmit, &l, t), LinkSet::one(0));
    }
    // No audio or config copy there either.
    assert_eq!(a.route(AUDIO, &l, 2_000 * MS), LinkSet::one(0));
    // The probes go on a link with video.
    l[1].srtt_us = Some(5 * MS);
    assert_eq!(a.primary(&l, 2_000 * MS), Some(0));
}

/// A 0 % link gets no DATA of any kind over a run; its copies go to the
/// next best link; the others keep theirs.
#[test]
fn auto_limit_0_gets_no_data_of_any_kind() {
    const CONFIG: PacketClass = PacketClass::Original(FrameType::VideoConfig);
    let mut a = Auto::new(&[(11, 0)], WhenAlone::UseFully, BUDGET);
    let mut l = [
        view(0, true, Some(20)),
        view(1, true, Some(5)),
        view(2, true, Some(30)),
    ];
    let classes = [KEY, DELTA, AUDIO, CONFIG, PacketClass::Retransmit];
    let mut on = [0usize; 3];
    for i in 0..3_000u64 {
        let t = 1_000 * MS + i * MS;
        l[0].inflight_bytes = (i % 7) * 10_000;
        l[2].inflight_bytes = (i % 5) * 10_000;
        let class = classes[(i % 5) as usize];
        let set = a.route(class, &l, t);
        for s in set.iter() {
            on[usize::from(s)] += 1;
        }
        if class == AUDIO || class == CONFIG {
            assert_eq!(set, LinkSet(0b101), "copies on the two others");
        }
    }
    assert_eq!(on[1], 0, "0 % link: {on:?}");
    assert!(on[0] > 0 && on[2] > 0, "{on:?}");
    // UseFully, only the 0 % link alive: limits lifted, it carries all.
    l[0].alive = false;
    l[2].alive = false;
    for class in classes {
        assert_eq!(a.route(class, &l, 5_000 * MS), LinkSet::one(1));
    }
}

#[test]
fn auto_when_alone_use_fully() {
    let mut a = Auto::new(&[(11, 10)], WhenAlone::UseFully, BUDGET);
    let mut l = two();
    l[1].video_bytes = 50_000;
    l[0].video_bytes = 50_000;
    let t = 1_000 * MS;
    assert_eq!(one_slot(a.route(DELTA, &l, t)), 0);
    assert_eq!(a.rate_cap_permille(&l, t), None);
    // The unlimited link dies: the limited one carries everything.
    l[0].alive = false;
    assert_eq!(one_slot(a.route(DELTA, &l, t + MS)), 1);
    assert_eq!(a.route(KEY, &l, t + MS), LinkSet::one(1));
    assert_eq!(a.limit_state(11, t + MS), LimitState::Over);
    assert_eq!(a.rate_cap_permille(&l, t + MS), None);
    // It is back: the limit applies again.
    l[0].alive = true;
    assert_eq!(one_slot(a.route(DELTA, &l, t + 2 * MS)), 0);
    assert_ne!(a.limit_state(11, t + 2 * MS), LimitState::Over);
    // The unlimited link congested for over a second "cannot carry the
    // stream": lifted too, back once it is calm.
    l[0].rtt_now_us = Some(200 * MS);
    let mut now = t + 10 * MS;
    for _ in 0..60 {
        now += 20 * MS;
        a.route(DELTA, &l, now);
    }
    assert_eq!(a.limit_state(11, now), LimitState::Over);
    l[0].rtt_now_us = Some(20 * MS);
    for _ in 0..40 {
        now += 20 * MS;
        a.route(DELTA, &l, now);
    }
    assert_ne!(a.limit_state(11, now), LimitState::Over);
}

#[test]
fn auto_when_alone_keep_limit() {
    let mut a = Auto::new(&[(11, 10)], WhenAlone::KeepLimit, BUDGET);
    let mut l = two();
    let t = 1_000 * MS;
    assert_eq!(a.rate_cap_permille(&l, t), None);
    // The unlimited link dies: the encoder is capped to 10 %, and the
    // limited link carries what there is.
    l[0].alive = false;
    assert_eq!(a.rate_cap_permille(&l, t), Some(100));
    assert_eq!(a.limit_state(11, t), LimitState::Capped);
    l[1].video_bytes = 100_000;
    assert_eq!(one_slot(a.route(DELTA, &l, t)), 1);
    // Two limited links alone: their limits add up; each keeps its part.
    let mut a = Auto::new(&[(10, 30), (11, 30)], WhenAlone::KeepLimit, BUDGET);
    let mut l = two();
    assert_eq!(a.rate_cap_permille(&l, t), Some(600));
    l[0].video_bytes = 60_000;
    l[1].video_bytes = 40_000;
    l[1].inflight_bytes = 20_000;
    // 60 % > 50 % on link 0: link 1, though it has less room.
    assert_eq!(one_slot(a.route(DELTA, &l, t)), 1);
    // Only a 0 link left: the floor (cap 0).
    let mut a = Auto::new(&[(11, 0)], WhenAlone::KeepLimit, BUDGET);
    l[0].alive = false;
    assert_eq!(a.rate_cap_permille(&l, t), Some(0));
    assert_eq!(one_slot(a.route(DELTA, &l, t)), 1);
    // UseFully never caps.
    let mut a = Auto::new(&[(11, 0)], WhenAlone::UseFully, BUDGET);
    assert_eq!(a.rate_cap_permille(&l, t), None);
    // One link with a limit: capped too.
    let mut a = Auto::new(&[(10, 25)], WhenAlone::KeepLimit, BUDGET);
    assert_eq!(
        a.rate_cap_permille(&[view(0, true, Some(20))], t),
        Some(250)
    );
}

#[test]
fn auto_is_deterministic_and_a_new_link_in_a_slot_starts_fresh() {
    let run = || {
        let mut a = Auto::new(&[(11, 40)], WhenAlone::UseFully, BUDGET);
        let mut l = two();
        let mut out = Vec::new();
        let mut x = 12345u64;
        for i in 0..3000u64 {
            x = x.wrapping_mul(6364136223846793005).wrapping_add(1);
            l[(x >> 60) as usize % 2].inflight_bytes = (x >> 20) % 150_000;
            l[1].rtt_now_us = Some(20 * MS + (x >> 40) % (60 * MS));
            l[0].video_bytes = (x >> 10) % 100_000;
            l[1].video_bytes = (x >> 30) % 100_000;
            let c = if i % 30 == 0 { KEY } else { DELTA };
            out.push(a.route(c, &l, 1_000 * MS + i * 3 * MS));
        }
        out
    };
    assert_eq!(run(), run());
    // A different link in slot 1: its own fresh state.
    let mut a = Auto::default();
    let mut l = two();
    l[1].rtt_now_us = Some(300 * MS);
    a.route(DELTA, &l, 1_000 * MS);
    a.route(DELTA, &l, 1_100 * MS);
    assert!(a.congested(1));
    l[1].link_id = 77;
    l[1].rtt_now_us = Some(20 * MS);
    a.route(DELTA, &l, 1_200 * MS);
    assert!(!a.congested(1));
    assert_eq!(a.allowance(1), Some(auto::WIN_INIT));
}

#[test]
fn auto_keyframe_copies_only_while_few_nack_rounds_fit() {
    let mut a = Auto::new(&[], WhenAlone::default(), BUDGET);
    let mut l = two();
    let t0 = 1_000 * MS;
    // 20 ms RTT at 2 s: many rounds fit, the keyframe goes on one link.
    assert_eq!(a.route(KEY, &l, t0).len(), 1);
    assert!(!a.key_copies());
    // 400 ms: fewer than 4 rounds fit, a copy at once.
    for v in &mut l {
        v.srtt_us = Some(400 * MS);
    }
    assert_eq!(a.route(KEY, &l, t0 + MS), LinkSet(0b011));
    // Delta frames and audio are unchanged by the gate.
    assert_eq!(a.route(DELTA, &l, t0 + MS).len(), 1);
    assert_eq!(a.route(AUDIO, &l, t0 + MS), LinkSet(0b011));
    // RTT low again: the copies stay for 5 s, then stop.
    for v in &mut l {
        v.srtt_us = Some(20 * MS);
    }
    let t1 = t0 + 2 * MS;
    assert_eq!(a.route(KEY, &l, t1), LinkSet(0b011));
    assert_eq!(a.route(KEY, &l, t1 + 4_900 * MS), LinkSet(0b011));
    assert_eq!(a.route(KEY, &l, t1 + 5_000 * MS).len(), 1);
    assert!(!a.key_copies());
    // No RTT sample on any alive link: no copies.
    for v in &mut l {
        v.srtt_us = None;
    }
    assert_eq!(a.route(KEY, &l, t1 + 5_001 * MS).len(), 1);
}
