use super::*;

const MS: u64 = 1_000;
const S: u64 = 1_000_000;

fn control(start: u32) -> BitrateControl {
    BitrateControl::new(BitrateLimits {
        start_kbps: start,
        ..BitrateLimits::default()
    })
}

/// Sends a frame every 33 ms and polls in between, from `from` to `to`
/// (exclusive), answering with an ACK every 100 ms while `acks`.
/// Returns the steps as (time, kbps).
fn run(c: &mut BitrateControl, from: u64, to: u64, acks: bool) -> Vec<(u64, u32)> {
    let mut steps = Vec::new();
    let mut t = from;
    while t < to {
        if (t - from).is_multiple_of(33 * MS) {
            c.on_data_sent(t);
        }
        if acks && (t - from) % (100 * MS) == 50 * MS {
            c.on_ack(t);
        }
        if let Some(k) = c.poll(t) {
            steps.push((t, k));
        }
        t += MS;
    }
    steps
}

#[test]
fn defaults_and_limits() {
    let c = BitrateControl::new(BitrateLimits::default());
    assert_eq!(c.current_kbps(), 2_500);
    assert_eq!(c.source(), BitrateSource::None);
    assert_eq!(c.limits().min_kbps, 200);
    assert_eq!(c.limits().max_kbps, 6_000);
    // Inconsistent limits are made consistent.
    let l = BitrateLimits {
        start_kbps: 9_000,
        min_kbps: 0,
        max_kbps: 0,
    }
    .normalized();
    assert_eq!((l.start_kbps, l.min_kbps, l.max_kbps), (1, 1, 1));
    let l = BitrateLimits {
        start_kbps: 100,
        min_kbps: 500,
        max_kbps: 6_000,
    }
    .normalized();
    assert_eq!(l.start_kbps, 500);
}

#[test]
fn targets_are_clamped_and_applied_only_when_they_change() {
    let mut c = control(2_500);
    assert_eq!(c.on_feedback(0, 0), None, "0 keeps the bitrate");
    assert_eq!(c.source(), BitrateSource::None);
    assert_eq!(c.on_feedback(2_500, 1), None, "the encoder has it already");
    assert_eq!(c.source(), BitrateSource::Ingest);
    assert_eq!(c.on_feedback(3_000, 2), Some(3_000));
    assert_eq!(c.on_feedback(3_000, 3), None);
    assert_eq!(c.on_feedback(9_000, 4), Some(6_000), "clamped to max");
    assert_eq!(c.on_feedback(7_000, 5), None, "still the max");
    assert_eq!(c.ingest_target_kbps(), 7_000, "as received");
    assert_eq!(c.on_feedback(100, 6), Some(200), "clamped to min");
    assert_eq!(c.current_kbps(), 200);
}

#[test]
fn silence_while_sending_cuts_to_half_then_seventy_percent_every_two_seconds() {
    let mut c = control(4_000);
    // Answered for 5 s: nothing happens.
    assert!(run(&mut c, 0, 5 * S, true).is_empty());
    let last_ack = 5 * S - 50 * MS;
    // The return path dies; media keeps going.
    let steps = run(&mut c, 5 * S, 12 * S, false);
    let first = last_ack + SILENCE_US;
    assert_eq!(
        steps,
        [
            (first, 2_000),
            (first + 2 * S, 1_400),
            (first + 4 * S, 980),
            (first + 6 * S, 686),
        ]
    );
    assert_eq!(c.source(), BitrateSource::Fallback);
    assert_eq!(c.fallback_steps(), 4);
    // Down to the floor (200 since SWIRL-492), then no more steps and no
    // timer.
    let steps = run(&mut c, 12 * S, 20 * S, false);
    assert_eq!(
        steps,
        [
            (first + 8 * S, 480),
            (first + 10 * S, 336),
            (first + 12 * S, 235),
            (first + 14 * S, 200),
        ]
    );
    assert_eq!(c.next_timeout(), None);
    assert_eq!(c.fallback_steps(), 8);
}

#[test]
fn feedback_takes_over_at_once_also_with_the_last_ingest_value() {
    let mut c = control(2_500);
    c.on_data_sent(0);
    assert_eq!(c.on_feedback(4_000, 10 * MS), Some(4_000));
    let steps = run(&mut c, 20 * MS, 1_500 * MS, false);
    assert_eq!(steps, [(1_010 * MS, 2_000)]);
    // The ingest still says 4000 (its last value): the encoder goes back.
    assert_eq!(c.on_feedback(4_000, 1_500 * MS), Some(4_000));
    assert_eq!(c.source(), BitrateSource::Ingest);
    assert!(!c.in_fallback());
    // Quiet again from here: a new fallback starts at 0.5× after 1 s.
    let steps = run(&mut c, 1_500 * MS, 3_000 * MS, false);
    assert_eq!(steps, [(2_500 * MS, 2_000)]);
}

#[test]
fn an_ack_ends_the_steps_but_keeps_the_bitrate() {
    let mut c = control(4_000);
    let steps = run(&mut c, 0, 1_100 * MS, false);
    assert_eq!(steps, [(S, 2_000)]);
    c.on_ack(1_100 * MS);
    assert!(!c.in_fallback());
    assert!(run(&mut c, 1_100 * MS, 10 * S, true).is_empty());
    assert_eq!(c.current_kbps(), 2_000);
    assert_eq!(c.source(), BitrateSource::Fallback);
}

#[test]
fn acks_alone_keep_it_quiet() {
    let mut c = control(6_000);
    assert!(run(&mut c, 0, 60 * S, true).is_empty());
    assert_eq!(c.current_kbps(), 6_000);
    assert_eq!(c.fallback_steps(), 0);
}

#[test]
fn nothing_fires_before_anything_is_sent() {
    // Handshake: frames are dropped before the first answer, so the
    // control never sees a send. No timer either.
    let mut c = control(4_000);
    for t in (0..30 * S).step_by(10_000) {
        assert_eq!(c.poll(t), None);
    }
    assert_eq!(c.next_timeout(), None);
}

#[test]
fn nothing_fires_while_nothing_is_being_sent() {
    let mut c = control(4_000);
    c.on_data_sent(0);
    c.on_ack(50 * MS);
    // The last frame went out at 0 and the encoder stalls: no ACK is
    // owed, no step, no timer.
    assert_eq!(c.next_timeout(), None);
    for t in (0..10 * S).step_by(10_000) {
        assert_eq!(c.poll(t), None, "at {t}");
    }
    // Sending again after the stall: 1 s of unanswered sending first.
    let steps = run(&mut c, 10 * S, 12 * S, false);
    assert_eq!(steps, [(11 * S, 2_000)]);
}

#[test]
fn an_unanswered_frame_counts_and_a_resume_waits_a_second() {
    let mut c = control(4_000);
    c.on_data_sent(0);
    c.on_ack(50 * MS);
    c.on_data_sent(100 * MS); // never answered, then the encoder stalls
    // 1 s after the last ACK the frame from 100 ms is still owed one:
    // that looks like a dead return path (the driver polls at the
    // timer, before any later send).
    assert_eq!(c.next_timeout(), Some(1_050 * MS));
    assert_eq!(c.poll(1_050 * MS), Some(2_000));
    // An ACK, then a 2 s stall: sending again waits 1 s before anything.
    // A new silence starts again at 0.5×.
    c.on_ack(1_100 * MS);
    let steps = run(&mut c, 3_100 * MS, 4_500 * MS, false);
    assert_eq!(steps, [(4_100 * MS, 1_000)]);
}

#[test]
fn a_stall_during_a_fallback_does_not_stack_steps() {
    let mut c = control(4_000);
    let steps = run(&mut c, 0, 1_500 * MS, false);
    assert_eq!(steps, [(S, 2_000)]);
    // Stall from 1.5 s to 6 s (the next step was due at 3 s).
    assert_eq!(c.poll(6 * S), None);
    // Resume: the next step only after 1 s of sending again.
    let steps = run(&mut c, 6 * S, 7_500 * MS, false);
    assert_eq!(steps, [(7 * S, 1_400)]);
}

#[test]
fn a_new_session_starts_from_the_current_bitrate() {
    // The app passes the encoder's bitrate as the next sender's start.
    let mut old = control(4_000);
    run(&mut old, 0, 1_100 * MS, false);
    let mut next = control(old.current_kbps());
    assert_eq!(next.current_kbps(), 2_000);
    assert_eq!(next.source(), BitrateSource::None);
    // Connected and ACKed, no target in the first second: quiet.
    assert!(run(&mut next, 0, 3 * S, true).is_empty());
    assert_eq!(next.on_feedback(2_500, 3 * S), Some(2_500));
}

/// SWIRL-37: the link limits' cap holds the bitrate down while set and
/// gives the ingest's target back when lifted.
#[test]
fn the_link_limit_cap_holds_and_gives_back() {
    let mut c = BitrateControl::new(BitrateLimits {
        start_kbps: 6_000,
        min_kbps: 500,
        max_kbps: 6_000,
    });
    assert_eq!(c.on_feedback(6_000, 0), None);
    // Capped to 10 % of the maximum: at once, and targets stay below.
    assert_eq!(c.set_cap(Some(600)), Some(600));
    assert_eq!(c.source(), BitrateSource::LinkLimit);
    assert_eq!(c.set_cap(Some(600)), None, "only when it changes");
    assert_eq!(c.on_feedback(5_000, S), None);
    assert_eq!(c.source(), BitrateSource::LinkLimit);
    assert_eq!(c.on_feedback(400, 2 * S), Some(500), "the floor");
    assert_eq!(c.source(), BitrateSource::Ingest);
    assert_eq!(c.on_feedback(4_000, 3 * S), Some(600));
    // Lifted: the ingest's last target again.
    assert_eq!(c.set_cap(None), Some(4_000));
    assert_eq!(c.source(), BitrateSource::Ingest);
    assert_eq!(c.on_feedback(6_000, 4 * S), Some(6_000));
    // A cap of 0 is the floor; raised: the target up to the new cap.
    assert_eq!(c.set_cap(Some(0)), Some(500));
    assert_eq!(c.cap_kbps(), Some(500));
    assert_eq!(c.set_cap(Some(3_000)), Some(3_000));
    assert_eq!(c.source(), BitrateSource::LinkLimit);
    // A cap above the bitrate changes nothing.
    let mut c = control(2_000);
    assert_eq!(c.set_cap(Some(3_000)), None);
    assert_eq!(c.set_cap(None), None);
    assert_eq!(c.source(), BitrateSource::None);
    // No ingest target yet: lifted, the bitrate before the cap.
    assert_eq!(c.set_cap(Some(600)), Some(600));
    assert_eq!(c.set_cap(Some(700)), Some(700));
    assert_eq!(c.set_cap(None), Some(2_000));
    assert_eq!(c.source(), BitrateSource::None);
}

#[test]
fn rate_meter_counts_the_last_whole_second() {
    let mut m = RateMeter::new();
    assert_eq!(m.kbps(0), 0);
    // 1250 bytes every 10 ms = 125 kB/s = 1000 kbit/s.
    for t in (0..3 * S).step_by(10_000) {
        m.add(t, 1_250);
    }
    assert_eq!(m.kbps(3 * S), 1_000);
    assert_eq!(
        m.kbps(3 * S + 50 * MS),
        1_000,
        "the open bucket is left out"
    );
    // Half a second later only half the window had data.
    assert_eq!(m.kbps(3_500 * MS), 500);
    assert_eq!(m.kbps(4 * S), 0);
    assert_eq!(m.kbps(100 * S), 0, "old buckets never count");
}

#[test]
fn encoder_target_leaves_room_for_fec() {
    assert_eq!(encoder_kbps(6_000, 0), 6_000);
    assert_eq!(encoder_kbps(6_000, 200), 5_000);
    assert_eq!(encoder_kbps(5_000, 250), 4_000);
    assert_eq!(encoder_kbps(1_400, 400), 1_000);
}
