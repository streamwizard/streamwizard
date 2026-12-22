use super::*;

const I: u64 = 33_333;

fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

#[test]
fn after_a_video_gap_nothing_is_shown_until_the_keyframe() {
    let t0 = Instant::now();
    let mut m = VideoMeter::default();
    m.frame(t0, 0, true, false, None);
    m.frame(t0 + ms(33), I, false, false, None);
    m.video_gap();
    m.frame(t0 + ms(66), 2 * I, false, false, None);
    m.frame(t0 + ms(100), 3 * I, false, false, None);
    assert_eq!(m.totals().0, 2, "deltas after the gap are skipped");
    m.frame(t0 + ms(133), 4 * I, true, false, None);
    m.frame(t0 + ms(166), 5 * I, false, false, None);
    assert_eq!(m.totals().0, 4);
    assert_eq!(m.freeze(t0 + ms(166)), Some(ms(100)));
}

#[test]
fn typed_losses_count_at_once() {
    let t0 = Instant::now();
    let mut m = VideoMeter::default();
    m.frame(t0, 0, true, false, Some(I));
    m.typed_loss();
    m.typed_loss();
    // Before the next frame (a freeze): already counted.
    assert_eq!(m.totals().1, 2);
    m.frame(t0 + ms(100), 3 * I, false, false, Some(I));
    assert_eq!(m.totals().1, 2, "not counted twice");
}

#[test]
fn untyped_video_loss_counts_the_gap_within_the_real_loss() {
    let t0 = Instant::now();
    let mut m = VideoMeter::default();
    m.frame(t0, 0, true, false, Some(I));
    // Four frames missing: the next one is five intervals later; six
    // frame numbers lost (audio among them).
    m.untyped_loss(6);
    m.frame(t0 + ms(166), 5 * I, false, true, Some(I));
    assert_eq!(m.totals().1, 4);
    // Typed ones in the gap are not counted again; one at least.
    m.typed_loss();
    m.untyped_loss(1);
    m.frame(t0 + ms(266), 8 * I, false, true, Some(I));
    assert_eq!(m.totals().1, 6, "1 typed + 1 more from the gap");
    m.untyped_loss(1);
    m.frame(t0 + ms(400), 12 * I, false, true, None);
    assert_eq!(m.totals().1, 7, "no interval yet: one");
    // A capture-time jump of a minute with 2 frame numbers lost: 2.
    m.untyped_loss(2);
    m.frame(t0 + ms(500), 12 * I + 60_000_000, false, true, Some(I));
    assert_eq!(m.totals().1, 9);
}

#[test]
fn an_untyped_loss_judged_not_video_counts_nothing() {
    let t0 = Instant::now();
    let mut m = VideoMeter::default();
    m.frame(t0, 0, true, false, Some(I));
    m.untyped_loss(3);
    m.frame(t0 + ms(33), I, false, false, Some(I));
    assert_eq!(m.totals(), (2, 0));
}

#[test]
fn freeze_is_the_longest_gap_and_grows_across_windows() {
    let t0 = Instant::now();
    let mut m = VideoMeter::default();
    assert_eq!(m.freeze(t0), None, "no picture yet");
    m.frame(t0, 0, true, false, None);
    m.frame(t0 + ms(40), I, false, false, None);
    m.frame(t0 + ms(240), 2 * I, false, false, None);
    m.frame(t0 + ms(270), 3 * I, false, false, None);
    assert_eq!(m.freeze(t0 + ms(300)), Some(ms(200)));
    m.new_window();
    // The picture stops at 270 ms: each window sees the freeze so far.
    assert_eq!(m.freeze(t0 + ms(1300)), Some(ms(1030)));
    m.new_window();
    assert_eq!(m.freeze(t0 + ms(2300)), Some(ms(2030)));
    m.new_window();
    // It ends at 2.5 s: the window it ends in reports all of it.
    m.frame(t0 + ms(2500), 4 * I, true, false, None);
    assert_eq!(m.freeze(t0 + ms(3300)), Some(ms(2230)));
    m.new_window();
    assert_eq!(m.freeze(t0 + ms(3310)), Some(ms(810)));
}
