use super::*;

#[test]
fn shares_split_the_video_exactly_by_the_ratio() {
    let links = [view(0, true, Some(20)), view(1, true, Some(80))];
    let mut s = Shares::new(&[(10, 90), (11, 10)]);
    let picks = video(&mut s, &links, 1000);
    assert_eq!((count(&picks, 0), count(&picks, 1)), (900, 100));
    close_to_ratio(&picks, &[(0, 90.0), (1, 10.0)]);
    // Only the ratio matters: 9/1 is the same sequence.
    let mut nine = Shares::new(&[(10, 9), (11, 1)]);
    assert_eq!(video(&mut nine, &links, 1000), picks);

    let mut half = Shares::new(&[(10, 50), (11, 50)]);
    let picks = video(&mut half, &links, 1000);
    assert_eq!((count(&picks, 0), count(&picks, 1)), (500, 500));
    close_to_ratio(&picks, &[(0, 1.0), (1, 1.0)]);
    // A short window is close too: alternating.
    assert_eq!(&picks[..4], &[0, 1, 0, 1]);
}

#[test]
fn shares_over_three_links() {
    let links = [
        view(0, true, Some(20)),
        view(1, true, Some(50)),
        view(2, true, None),
    ];
    let mut s = Shares::new(&[(10, 50), (11, 30), (12, 20)]);
    let picks = video(&mut s, &links, 1000);
    assert_eq!(
        (count(&picks, 0), count(&picks, 1), count(&picks, 2)),
        (500, 300, 200)
    );
    close_to_ratio(&picks, &[(0, 50.0), (1, 30.0), (2, 20.0)]);
}

#[test]
fn a_dead_links_share_moves_at_once_and_returns_without_a_burst() {
    let mut links = [view(0, true, Some(20)), view(1, true, Some(80))];
    let mut s = Shares::new(&[(10, 50), (11, 50)]);
    let before = video(&mut s, &links, 101);
    assert_eq!(count(&before, 1), 50);
    // Link 1 dies: all video on link 0 from the next packet.
    links[1].alive = false;
    let dead = video(&mut s, &links, 100);
    assert_eq!(count(&dead, 0), 100);
    // It comes back: its share again, no catch-up for the 50 it missed.
    links[1].alive = true;
    let back = video(&mut s, &links, 100);
    assert_eq!(count(&back, 1), 50);
    close_to_ratio(&back, &[(0, 1.0), (1, 1.0)]);

    // 90/10, the big link dies and returns.
    let mut s = Shares::new(&[(10, 90), (11, 10)]);
    video(&mut s, &links, 37);
    links[0].alive = false;
    assert_eq!(count(&video(&mut s, &links, 50), 1), 50);
    links[0].alive = true;
    let back = video(&mut s, &links, 100);
    assert_eq!((count(&back, 0), count(&back, 1)), (90, 10));
    close_to_ratio(&back, &[(0, 90.0), (1, 10.0)]);

    // Three links: the dead one's share is renormalised over the rest.
    let mut three = [
        view(0, true, Some(20)),
        view(1, true, Some(50)),
        view(2, true, Some(60)),
    ];
    let mut s = Shares::new(&[(10, 50), (11, 30), (12, 20)]);
    video(&mut s, &three, 13);
    three[2].alive = false;
    let two = video(&mut s, &three, 800);
    assert_eq!(
        (count(&two, 0), count(&two, 1), count(&two, 2)),
        (500, 300, 0)
    );
}

#[test]
fn share_0_or_no_share_is_standby() {
    let links = [
        view(0, true, Some(80)),
        view(1, true, Some(20)),
        view(2, true, Some(10)),
    ];
    // Link 11 at 0, link 12 without a share: all video on link 10, even
    // though it is the slowest.
    let mut s = Shares::new(&[(10, 100), (11, 0)]);
    assert!(video(&mut s, &links, 200).iter().all(|&p| p == 0));
    assert_eq!((s.share(10), s.share(11), s.share(12)), (100, 0, 0));
    // Above the maximum counts as the maximum; a later pair wins.
    let s = Shares::new(&[(10, 250), (11, 5), (11, 7)]);
    assert_eq!((s.share(10), s.share(11)), (MAX_SHARE, 7));
}

#[test]
fn no_eligible_link_falls_back_to_failover() {
    let mut links = [
        view(0, true, Some(80)),
        view(1, true, Some(20)),
        view(2, false, Some(5)),
    ];
    // All shares 0: exactly Failover's choices, also when links change.
    let mut s = Shares::new(&[(10, 0), (11, 0)]);
    let mut f = Failover::default();
    for i in 0..300u64 {
        if i == 100 {
            links[1].alive = false;
        }
        if i == 200 {
            links[1].alive = true;
            links[0].srtt_us = Some(1_000);
        }
        let now = i * 20_000;
        let class = if i % 30 == 0 { KEY } else { DELTA };
        assert_eq!(
            s.route(class, &links, now),
            f.route(class, &links, now),
            "{i}"
        );
        assert_eq!(s.primary(&links, now), f.primary(&links, now), "{i}");
    }
    // Only the link with a share is dead: Failover's choice (the alive
    // links), not the dead one.
    let mut s = Shares::new(&[(12, 100)]);
    let set = s.route(KEY, &links, 0);
    assert_eq!(set, Failover::default().route(KEY, &links, 0));
    assert!(set.len() == 1 && !set.contains(2), "{set:?}");
    // No link alive at all: Failover's candidates (all links).
    let dead = [view(0, false, Some(80)), view(1, false, None)];
    let mut s = Shares::new(&[(10, 50), (11, 50)]);
    assert_eq!(
        s.route(KEY, &dead, 0),
        Failover::default().route(KEY, &dead, 0)
    );
    // A link with a share comes back: shares again.
    let mut s = Shares::new(&[(10, 50), (11, 50)]);
    video(&mut s, &dead, 5);
    let alive = [view(0, true, Some(80)), view(1, true, None)];
    let picks = video(&mut s, &alive, 100);
    assert_eq!(count(&picks, 1), 50);
}

#[test]
fn shares_leave_audio_config_and_retransmits_on_every_alive_link() {
    let links = [
        view(0, true, Some(80)),
        view(1, true, Some(20)),
        view(2, false, Some(5)),
    ];
    let mut s = Shares::new(&[(10, 90), (11, 0), (12, 10)]);
    for c in [
        AUDIO,
        PacketClass::Original(FrameType::VideoConfig),
        PacketClass::Original(FrameType::AudioConfig),
        PacketClass::Retransmit,
    ] {
        assert_eq!(s.route(c, &links, 0), LinkSet(0b011), "{c:?}");
    }
    // They do not disturb the video split.
    let mut s = Shares::new(&[(10, 50), (11, 50)]);
    let mut picks = Vec::new();
    for i in 0..200u64 {
        s.route(AUDIO, &links, i);
        s.route(PacketClass::Retransmit, &links, i);
        picks.extend(s.route(DELTA, &links, i).iter());
    }
    assert_eq!((count(&picks, 0), count(&picks, 1)), (100, 100));
}

#[test]
fn primary_is_the_largest_share_and_stable() {
    let mut links = [view(0, true, Some(80)), view(1, true, Some(20))];
    let mut s = Shares::new(&[(10, 70), (11, 30)]);
    // The largest share, though slower; not moved by the video split.
    for i in 0..100 {
        s.route(DELTA, &links, i);
        assert_eq!(s.primary(&links, i), Some(0));
    }
    // Equal shares: the Failover rule (lower cost), held while RTTs
    // jitter around each other.
    let mut s = Shares::new(&[(10, 100), (11, 100)]);
    links[0].srtt_us = Some(20_000);
    links[1].srtt_us = Some(21_000);
    assert_eq!(s.primary(&links, 0), Some(0));
    for i in 1..200u64 {
        let (a, b) = if i % 2 == 0 { (22, 20) } else { (20, 22) };
        links[0].srtt_us = Some(a * 1000);
        links[1].srtt_us = Some(b * 1000);
        s.route(DELTA, &links, i * 10_000);
        assert_eq!(s.primary(&links, i * 10_000), Some(0), "{i}");
    }
    // Unmeasured equal shares: the lower slot.
    let fresh = [view(0, true, None), view(1, true, None)];
    assert_eq!(Shares::new(&[(10, 5), (11, 5)]).primary(&fresh, 0), Some(0));
    // The primary link dies: the next largest share, at once.
    let mut s = Shares::new(&[(10, 70), (11, 30)]);
    assert_eq!(s.primary(&links, 0), Some(0));
    links[0].alive = false;
    assert_eq!(s.primary(&links, 1), Some(1));
    // No eligible link: Failover's primary.
    let mut s = Shares::new(&[(10, 0)]);
    links[0].alive = true;
    let mut f = Failover::default();
    assert_eq!(s.primary(&links, 5), f.primary(&links, 5));
    assert_eq!(s.primary(&[], 5), None);
}

#[test]
fn a_link_added_later_gets_the_share_of_its_id() {
    let one = [view(0, true, Some(20))];
    let mut s = Shares::new(&[(10, 50), (11, 50)]);
    assert!(video(&mut s, &one, 50).iter().all(|&p| p == 0));
    let two = [view(0, true, Some(20)), view(1, true, Some(40))];
    let picks = video(&mut s, &two, 100);
    assert_eq!(count(&picks, 1), 50);
    // A different link in slot 1 has no share.
    let mut other = two;
    other[1].link_id = 99;
    assert!(video(&mut s, &other, 50).iter().all(|&p| p == 0));
}
