use super::*;

/// Packets every 5 ms with `extra(send time)` of queue on top of 20 ms;
/// returns the controller's cut times.
fn cut_times(tuning: Tuning, ms: u64, extra: impl Fn(u64) -> u64) -> Vec<u64> {
    let mut est = Estimator::with_tuning(&tuning);
    let mut ctl = Controller::new(tuning, Limits::default());
    ctl.set_wire_bps(wire_bps(6_000));
    let mut out = Vec::new();
    for i in 0..ms / 5 {
        let send = i * 5_000;
        let arrival = send + 20_000 + extra(send);
        est.on_data(&DataPacket {
            arrival_us: arrival,
            tx_counter: i,
            seq: i as u32,
            capture_ts: send,
            frame_seq: i as u32,
            frame_type: FrameType::VideoDelta,
            frag_index: 0,
            frag_count: 1,
            wire_len: 1200,
        });
        let before = ctl.cuts();
        ctl.update(arrival, &mut est);
        if ctl.cuts() != before {
            out.push(send);
        }
    }
    out
}

#[test]
fn queue_area_ignores_a_short_excursion_but_cuts_a_growing_queue() {
    // 150 ms at +72 ms (a delivery gap's backlog or a keyframe burst;
    // the step is under the 80 ms stall gap): above 60 ms for about
    // 50 ms, an area of about 0.6 ms × s.
    let blip = |t: u64| {
        if (2_000_000..2_150_000).contains(&t) {
            72_000
        } else {
            0
        }
    };
    assert!(!cut_times(Tuning::swirl38(), 4_000, blip).is_empty());
    assert!(cut_times(Tuning::default(), 4_000, blip).is_empty());
    // A queue growing 500 ms per s of send time from 2 s (sending 1.5×
    // the capacity, 0.33 s per s of arrival time: under the rise
    // rule's 0.35, so the area decides): both cut; the area rule within
    // about 0.25 s (60 ms reached at 2.12 s plus the 100 ms window, then
    // 5 ms × s in about 0.14 s).
    let grow = |t: u64| t.saturating_sub(2_000_000) / 2;
    let old = cut_times(Tuning::swirl38(), 4_000, grow)[0];
    let new = cut_times(Tuning::default(), 4_000, grow)[0];
    assert!(old < new && new < 2_400_000, "{old} {new}");
}

/// Packets every 5 ms of arrival time whose excess delay is
/// `excess(arrival)` (so the queue estimate, the minimum over 100 ms,
/// takes the shape wanted); returns the controller's cuts.
fn cuts_on_excess(tuning: Tuning, ms: u64, excess: impl Fn(u64) -> u64) -> Vec<Cut> {
    cuts_on_frames(tuning, ms, excess, |_| FrameType::VideoDelta)
}

/// [`cuts_on_excess`] with the frame type of each packet from `kind(t)`.
fn cuts_on_frames(
    tuning: Tuning,
    ms: u64,
    excess: impl Fn(u64) -> u64,
    kind: impl Fn(u64) -> FrameType,
) -> Vec<Cut> {
    let mut est = Estimator::with_tuning(&tuning);
    let mut ctl = Controller::new(tuning, Limits::default());
    ctl.set_wire_bps(wire_bps(6_000));
    let mut out = Vec::new();
    for i in 0..ms / 5 {
        let arrival = 10_000_000 + i * 5_000;
        est.on_data(&DataPacket {
            arrival_us: arrival,
            tx_counter: i,
            seq: i as u32,
            capture_ts: arrival - 20_000 - excess(arrival - 10_000_000),
            frame_seq: i as u32,
            frame_type: kind(arrival - 10_000_000),
            frag_index: 0,
            frag_count: 1,
            wire_len: 1200,
        });
        let before = ctl.cuts();
        ctl.update(arrival, &mut est);
        if ctl.cuts() != before {
            let mut c = *ctl.last_cut().expect("a cut");
            c.at_us -= 10_000_000;
            out.push(c);
        }
    }
    out
}

/// SWIRL-345: a queue of 70 ms stands from 2 s; at 2.12 s the video stops
/// for 680 ms (the sender gates delta frames after a drop until a
/// keyframe) while audio keeps arriving through the same queue. The area
/// (10 ms × s per s) keeps growing through the gap and cuts in it, at
/// about 2.6 s; with held audio left out the queue went unknown at about
/// 2.32 s, the area restarted, and the cut came only after the video.
#[test]
fn a_gated_video_gap_on_a_queued_link_still_cuts() {
    let excess = |t: u64| if t >= 2_000_000 { 70_000 } else { 0 };
    let kind = |t: u64| {
        if (2_120_000..2_800_000).contains(&t) {
            FrameType::Audio
        } else {
            FrameType::VideoDelta
        }
    };
    let cuts = cuts_on_frames(Tuning::default(), 4_000, excess, kind);
    let first = cuts.first().expect("a cut");
    assert!(
        (2_500_000..2_800_000).contains(&first.at_us),
        "cut at {} us",
        first.at_us
    );
    assert_eq!(first.queue_us, 70_000);
}

/// The SWIRL-159 area rule alone (before the rise rule).
fn area_only() -> Tuning {
    Tuning {
        q_rise_ms_s: 0.0,
        cut_lookahead_us: 0,
        ..Tuning::default()
    }
}

#[test]
fn rise_rule_cuts_a_steady_rise_before_the_area_and_deeper() {
    // From 2 s the excess grows 0.5 s per s of arrival time: the stream
    // is twice what the link carries (a queue grows 1 − C/R s per s).
    // The queue estimate lags 100 ms: above 60 ms at 2.22 s; the rise
    // rule (35 ms in each 100 ms half) at about 2.27 s; the area alone
    // (250 × (t − 2.22)² ms × s) not before about 2.36 s.
    let grow = |t: u64| t.saturating_sub(2_000_000) / 2;
    let old = cut_times_of(cuts_on_excess(Tuning::swirl38(), 4_000, grow));
    let area = cut_times_of(cuts_on_excess(area_only(), 4_000, grow));
    let cuts = cuts_on_excess(Tuning::default(), 4_000, grow);
    let new = cut_times_of(cuts.clone());
    assert!(
        old[0] <= new[0] && new[0] + 60_000 <= area[0],
        "old {} new {} area {}",
        old[0],
        new[0],
        area[0]
    );
    assert!((2_250_000..2_300_000).contains(&new[0]), "{}", new[0]);
    // The rise cut drains the queue projected 600 ms ahead: at least
    // 3 × its 70 ms rise more than the queue now.
    let first = cuts[0];
    assert!(first.rise && !first.loss, "{first:?}");
    let plain = Tuning::default().cut_factor - first.queue_us as f64 / 1e6 / 2.0;
    assert!(first.factor <= plain - 0.1, "{} vs {plain}", first.factor);
    let no_lookahead = Tuning {
        cut_lookahead_us: 0,
        ..Tuning::default()
    };
    let c = cuts_on_excess(no_lookahead, 4_000, grow)[0];
    assert_eq!(c.at_us, first.at_us);
    assert!((c.factor - plain).abs() < 1e-9, "{} vs {plain}", c.factor);
}

fn cut_times_of(cuts: Vec<Cut>) -> Vec<u64> {
    cuts.iter().map(|c| c.at_us).collect()
}

#[test]
fn rise_rule_ignores_a_short_rise_a_step_and_a_mild_overload() {
    // A cellular grant gap (B at 58.6 s): the excess rises 15 → 105 ms
    // in 100 ms, stays, and drains at 2.2 s; the queue estimate rises
    // 15 → 105 ms over 2.1–2.2 s and falls: only one half of the window
    // rose, and the area stays near 1 ms × s.
    let short = |t: u64| match t {
        2_000_000..2_100_000 => 15_000 + (t - 2_000_000) * 9 / 10,
        2_100_000..2_200_000 => 105_000,
        _ => 15_000,
    };
    assert!(!cuts_on_excess(Tuning::swirl38(), 4_000, short).is_empty());
    assert!(cuts_on_excess(Tuning::default(), 4_000, short).is_empty());
    // A delay step of 85 ms for 200 ms: a jump, not a rise.
    let step = |t: u64| {
        if (2_000_000..2_200_000).contains(&t) {
            85_000
        } else {
            0
        }
    };
    assert!(!cuts_on_excess(Tuning::swirl38(), 4_000, step).is_empty());
    assert!(cuts_on_excess(Tuning::default(), 4_000, step).is_empty());
    // 0.3 s per s (sending 1.4× the capacity): below the rise rule, so
    // the area decides, as before it.
    let mild = |t: u64| t.saturating_sub(2_000_000) * 3 / 10;
    let new = cuts_on_excess(Tuning::default(), 4_000, mild);
    assert!(!new.is_empty() && !new[0].rise, "{new:?}");
    assert_eq!(
        cut_times_of(new),
        cut_times_of(cuts_on_excess(area_only(), 4_000, mild))
    );
}

#[test]
fn keyframe_floor_keeps_the_queue_a_keyframe_finds() {
    // An overloaded link (250 ms standing): a keyframe's allowance
    // must not take the queue back under the threshold. (No stall
    // rule: the test's queue appears in one step.)
    let tuning = Tuning {
        stall_rule: false,
        ..Tuning::default()
    };
    let mut est = Estimator::with_tuning(&tuning);
    let mut ctl = Controller::new(tuning, Limits::default());
    let mut seq = 0u32;
    let mut packet = |send: u64, q: u64, ft: FrameType, frag: u16, n: u16| {
        let p = DataPacket {
            arrival_us: send + 20_000 + q,
            tx_counter: u64::from(seq),
            seq,
            capture_ts: send,
            frame_seq: if ft == FrameType::VideoKey {
                1_000_000
            } else {
                seq
            },
            frame_type: ft,
            frag_index: frag,
            frag_count: n,
            wire_len: 1200,
        };
        seq += 1;
        p
    };
    for i in 0..400u64 {
        let p = packet(i * 5_000, 0, FrameType::VideoDelta, 0, 1);
        est.on_data(&p);
    }
    let t = 2_000_000;
    for i in 0..20u64 {
        let p = packet(t + i * 5_000, 250_000, FrameType::VideoDelta, 0, 1);
        est.on_data(&p);
    }
    let p = packet(t + 100_000, 250_000, FrameType::VideoKey, 0, 100);
    est.on_data(&p);
    let now = p.arrival_us;
    assert!(est.keyframe_backlog_us(now) > 50_000, "a big keyframe");
    ctl.update(now, &mut est);
    assert!(ctl.queue_us().unwrap() >= 240_000, "{:?}", ctl.queue_us());
    let mut off = Controller::new(
        Tuning {
            keyframe_floor: false,
            ..tuning
        },
        Limits::default(),
    );
    off.update(now, &mut est);
    assert!(off.queue_us().unwrap() < 200_000, "{:?}", off.queue_us());
}
