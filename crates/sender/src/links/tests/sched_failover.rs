use super::*;

#[test]
fn video_on_the_best_alive_link_the_rest_on_every_alive_link() {
    let mut f = Failover::default();
    let links = [
        view(0, true, Some(80)),
        view(1, true, Some(20)),
        view(2, false, Some(5)),
    ];
    assert_eq!(f.route(KEY, &links, 0), LinkSet::one(1));
    assert_eq!(f.route(DELTA, &links, 1), LinkSet::one(1));
    for c in [
        AUDIO,
        PacketClass::Original(FrameType::VideoConfig),
        PacketClass::Original(FrameType::AudioConfig),
        PacketClass::Retransmit,
    ] {
        assert_eq!(f.route(c, &links, 2), LinkSet(0b011), "{c:?}");
    }
    // No link alive: all of them are candidates.
    let dead = [view(0, false, Some(80)), view(1, false, None)];
    assert_eq!(f.route(AUDIO, &dead, 3), LinkSet(0b11));
    assert_eq!(Failover::default().route(KEY, &dead, 3), LinkSet::one(0));
}

#[test]
fn hysteresis_and_failover() {
    let mut f = Failover::default();
    let mut links = [view(0, true, Some(50)), view(1, true, None)];
    assert_eq!(f.primary(&links, 0), Some(0));
    // A measured link beats an unmeasured one; slightly better is not
    // enough.
    links[1].srtt_us = Some(45_000);
    assert_eq!(f.primary(&links, 3_000_000), Some(0));
    // Much better, but within the hold time of the last switch: wait.
    let mut f = Failover::default();
    assert_eq!(f.primary(&links, 0), Some(1));
    links[0].srtt_us = Some(10_000);
    assert_eq!(f.primary(&links, 1_000_000), Some(1));
    assert_eq!(f.primary(&links, 2_000_000), Some(0));
    // The video link dies: move at once, whatever the hold time.
    links[0].alive = false;
    assert_eq!(f.primary(&links, 2_000_001), Some(1));
    // It comes back: back after the hold time only.
    links[0].alive = true;
    assert_eq!(f.primary(&links, 3_000_000), Some(1));
    assert_eq!(f.primary(&links, 4_000_001), Some(0));
    // Loss raises the cost: 20 ms with 25 % loss counts as 40 ms.
    let mut f = Failover::default();
    let mut l = [view(0, true, Some(20)), view(1, true, Some(30))];
    l[0].loss_permille = 400;
    assert_eq!(f.primary(&l, 0), Some(1));
}

#[test]
fn a_new_link_in_the_slot_of_the_video_link_is_not_taken_for_it() {
    let mut f = Failover::default();
    let links = [view(0, true, Some(50)), view(1, true, Some(20))];
    assert_eq!(f.primary(&links, 0), Some(1));
    let mut other = links;
    other[1].link_id = 99;
    other[1].srtt_us = Some(90_000);
    // Slot 1 is another link now: choose again, at once.
    assert_eq!(f.primary(&other, 1), Some(0));
}

#[test]
fn link_set() {
    let mut s = LinkSet::default();
    assert!(s.is_empty());
    s.insert(3);
    s.insert(0);
    assert_eq!(s.iter().collect::<Vec<_>>(), [0, 3]);
    assert_eq!(s.len(), 2);
    assert!(s.contains(3) && !s.contains(1));
}
