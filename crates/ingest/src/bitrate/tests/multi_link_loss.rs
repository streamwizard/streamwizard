use super::*;

// ----- SWIRL-36: loss with the video on several links -----

/// Deterministic random numbers in 0..1.
fn unit(state: &mut u64) -> f64 {
    *state = state
        .wrapping_mul(6_364_136_223_846_793_005)
        .wrapping_add(1_442_695_040_888_963_407);
    (*state >> 11) as f64 / (1u64 << 53) as f64
}

/// One link of [`two_links`]: one-way delay at a send time, jitter
/// (uniform, a packet never overtakes the one before it), loss from
/// 3 s on.
struct PathModel {
    delay: fn(u64) -> u64,
    jitter_us: u64,
    loss: f64,
    last: u64,
}

impl PathModel {
    fn new(delay: fn(u64) -> u64, jitter_us: u64, loss: f64) -> Self {
        Self {
            delay,
            jitter_us,
            loss,
            last: 0,
        }
    }

    /// Loss starts at 3 s (with the queues of `slow_queued` and
    /// `fast_queued`).
    fn arrival(&mut self, sent: u64, rng: &mut u64) -> Option<u64> {
        let lost = unit(rng) < self.loss && sent >= 3_000_000;
        let t = sent + (self.delay)(sent) + (unit(rng) * self.jitter_us as f64) as u64;
        let t = t.max(self.last);
        self.last = t;
        (!lost).then_some(t)
    }
}

/// A 6 Mbit/s stream for `secs`: 30 fps video of 20 fragments (1200 B),
/// sent 0.4 ms apart and split packet by packet between links 0 and 1
/// (SWIRL-212 50/50), and audio every 20 ms on both links. Arrivals in
/// order, the controller stepped every 10 ms; returns the cuts, the
/// highest loss the estimator showed after the first second and its
/// delta frame size at the end.
fn two_links(secs: u64, a: &mut PathModel, b: &mut PathModel) -> (Vec<Cut>, f64, f64) {
    let mut rng = 36u64;
    // (arrival, link, seq, counter, capture, frame_seq, type, frag, frags)
    let mut pkts = Vec::new();
    let (mut seq, mut counter, mut frame_seq) = (0u32, 0u64, 0u32);
    let mut push = |pkts: &mut Vec<_>, link: u8, path: &mut PathModel, sent: u64, rest| {
        counter += 1;
        if let Some(t) = path.arrival(sent, &mut rng) {
            let (s, cap, fs, ft, fi, fc) = rest;
            pkts.push((t, link, s, counter, cap, fs, ft, fi, fc));
        }
    };
    for ms in 0..secs * 1000 {
        let t = ms * 1000;
        if ms % 33 == 0 {
            for i in 0..20u16 {
                let rest = (seq, t, frame_seq, FrameType::VideoDelta, i, 20u16);
                let sent = t + u64::from(i) * 400;
                if seq % 2 == 0 {
                    push(&mut pkts, 0, &mut *a, sent, rest);
                } else {
                    push(&mut pkts, 1, &mut *b, sent, rest);
                }
                seq += 1;
            }
            frame_seq += 1;
        }
        if ms % 20 == 0 {
            let rest = (seq, t, frame_seq, FrameType::Audio, 0, 1);
            push(&mut pkts, 0, &mut *a, t, rest);
            push(&mut pkts, 1, &mut *b, t, rest);
            seq += 1;
            frame_seq += 1;
        }
    }
    pkts.sort_by_key(|p| p.0);
    let mut bc = BitrateControl::new(BitrateConfig::default(), 0);
    bc.ctl.set_wire_bps(wire_bps(6_000));
    bc.live = true;
    let mut seen = std::collections::HashSet::new();
    let (mut cuts, mut max_loss, mut next_step) = (Vec::new(), 0.0f64, 0u64);
    for &(t, link, s, c, cap, fs, ft, fi, fc) in &pkts {
        while next_step <= t {
            let n = bc.controller().cuts();
            bc.update(next_step);
            if bc.controller().cuts() != n {
                cuts.extend(bc.controller().last_cut().copied());
            }
            if next_step > 1_000_000 {
                max_loss = max_loss.max(bc.estimator().loss());
            }
            next_step += 10_000;
        }
        let p = DataPacket {
            arrival_us: t,
            tx_counter: c,
            seq: s,
            capture_ts: cap + 3_000_000_000,
            frame_seq: fs,
            frame_type: ft,
            frag_index: fi,
            frag_count: fc,
            wire_len: 1200,
        };
        bc.on_data_link(&p, link, !seen.insert(s));
    }
    (cuts, max_loss, bc.est.delta_bytes)
}

fn fast(_: u64) -> u64 {
    3_000
}
fn slow(_: u64) -> u64 {
    45_000
}
/// The slow link with a standing 30 ms queue from 3 s on (above the
/// loss guard's 25 ms, under the 60 ms of the queue rule).
fn slow_queued(t: u64) -> u64 {
    if t < 3_000_000 { 45_000 } else { 75_000 }
}
fn fast_queued(t: u64) -> u64 {
    if t < 3_000_000 { 3_000 } else { 33_000 }
}

/// Reordering between two links of different delay is no loss: a
/// standing 30 ms queue on the slow, jittery link (enough for the loss
/// guard) and the video split 50/50 make no cut. The same input read
/// the SWIRL-202 way (missing at first sight, a reordered seq taken
/// back in the bucket it arrives in) showed over 15 % loss. A delta
/// frame counts with the fragments of both links (the keyframe
/// allowance subtracts it), though the next frame starts on the fast
/// link before the slow one's part of it has arrived.
#[test]
fn reordering_between_links_is_no_loss() {
    let mut a = PathModel::new(fast, 2_000, 0.0);
    let mut b = PathModel::new(slow_queued, 40_000, 0.0);
    let (cuts, max_loss, delta) = two_links(10, &mut a, &mut b);
    assert!(max_loss < 0.01, "loss {max_loss}");
    assert!(cuts.is_empty(), "{cuts:?}");
    assert!((delta - 24_000.0).abs() < 1.0, "delta frame {delta} B");
}

/// Real loss on either link still counts: 40 % of one link's packets
/// lost (about 20 % of the session's) with a 30 ms queue cuts on the
/// loss guard, whichever link it is.
#[test]
fn real_loss_on_either_link_triggers_the_loss_guard() {
    for (name, mut a, mut b) in [
        (
            "slow link loses",
            PathModel::new(fast, 2_000, 0.0),
            PathModel::new(slow_queued, 40_000, 0.4),
        ),
        (
            "fast link loses",
            PathModel::new(fast_queued, 2_000, 0.4),
            PathModel::new(slow, 40_000, 0.0),
        ),
    ] {
        let (cuts, max_loss, _) = two_links(10, &mut a, &mut b);
        assert!((0.15..0.3).contains(&max_loss), "{name}: loss {max_loss}");
        let first = cuts.first().unwrap_or_else(|| panic!("{name}: no cut"));
        assert!(first.loss && first.at_us >= 3_000_000, "{name}: {first:?}");
    }
}

/// A slow link with a deep queue: its video originals arrive after
/// their retransmits (which went on every link, the fast one first), so
/// as duplicates. They count in its video share, but not as the
/// session's video for the queue rule (a failover's backlog looks the
/// same; see `on_data_link`).
#[test]
fn a_queued_links_late_originals_count_in_its_share_not_its_queue() {
    let mut est = Estimator::default();
    let mut counter = 0u64;
    let mut all = Vec::new();
    for i in 0..3_000u64 {
        let t = i * 1_000;
        // Its queue grows from 1 s on, 300 ms per s.
        let queue = i.saturating_sub(1_000) * 300;
        let s = (2 * i) as u32;
        let video = |seq: u32, c: u64, at: u64| DataPacket {
            arrival_us: at,
            tx_counter: c,
            seq,
            capture_ts: t,
            frame_seq: seq,
            frame_type: FrameType::VideoDelta,
            frag_index: 0,
            frag_count: 1,
            wire_len: 1200,
        };
        counter += 2;
        // Even seqs on link 0 (5 ms), odd ones on link 1 (30 ms + its
        // queue); past 100 ms of queue, a retransmit on link 0 gets
        // there first.
        let mut arrivals = vec![(video(s, counter, t + 5_000), 0u8)];
        if queue > 100_000 {
            arrivals.push((video(s + 1, counter + 1_000_000, t + 105_000), 0));
        }
        arrivals.push((video(s + 1, counter + 1, t + 30_000 + queue), 1));
        all.extend(
            arrivals
                .into_iter()
                .map(|(p, link)| (p, link, link == 1 && queue > 100_000)),
        );
    }
    all.sort_by_key(|(p, _, _)| p.arrival_us);
    for (p, link, dup) in all {
        est.on_data_link(&p, link, dup);
    }
    // While both links deliver (the slow one 570 ms behind).
    let now = 2_990_000;
    let e = est.link_estimate(1, now).unwrap();
    assert!(e.video_share_permille > 400, "{e:?}");
    assert!(e.queue_us.unwrap_or(0) > 400_000, "{e:?}");
    let q = est.queue_us(now).unwrap_or(0);
    assert!(q < 10_000, "the session's queue {q} µs");
}

/// The pending rule step by step: a seq passed by the newest one stays
/// pending until every active link passed it; a retransmit that fills
/// it counts it lost; one that arrives after it was judged lost is
/// taken back; a silent link stops counting after two queue windows.
#[test]
fn a_missing_seq_is_lost_once_every_active_link_passed_it() {
    let mut est = Estimator::default();
    // Link 0 carries even seqs, link 1 odd ones.
    est.on_data_link(&pkt(0, 0, 10_000), 0, false);
    est.on_data_link(&pkt(1, 1, 20_000), 1, false);
    est.on_data_link(&pkt(2, 2, 11_000 + 10_000), 0, false);
    // Seq 3 (link 1) and 5 (link 1) pending: link 1 has not passed them.
    est.on_data_link(&pkt(4, 4, 22_000), 0, false);
    est.on_data_link(&pkt(6, 6, 23_000), 0, false);
    assert_eq!(est.loss(), 0.0, "pending, not lost");
    // Link 1 delivers 3, then 7: 5 is lost (link 1 passed it, and
    // link 0 did).
    est.on_data_link(&pkt(3, 3, 40_000), 1, false);
    assert_eq!(est.loss(), 0.0);
    est.on_data_link(&pkt(7, 7, 41_000), 1, false);
    assert!((est.loss() - 1.0 / 8.0).abs() < 1e-9, "{}", est.loss());
    // Seq 5 arrives after all (a deep reorder): taken back.
    est.on_data_link(&pkt(5, 5, 42_000), 1, false);
    assert_eq!(est.loss(), 0.0);
    // Seq 9 pending on link 1; a retransmit fills it: lost.
    est.on_data_link(&pkt(8, 8, 43_000), 0, false);
    est.on_data_link(&pkt(10, 10, 44_000), 0, false);
    let missing = |e: &Estimator| e.loss_buckets.iter().map(|b| b.2).sum::<u64>();
    est.on_data_link(&pkt(9, 20, 45_000), 0, false);
    assert_eq!(missing(&est), 1, "a repaired seq was lost");
    // Link 1 falls silent; its seqs 11, 13, 15 and 17 stay pending until
    // link 1 is no longer active (500 ms), then count.
    est.on_data_link(&pkt(12, 22, 50_000), 0, false);
    est.on_data_link(&pkt(14, 24, 250_000), 0, false);
    est.on_data_link(&pkt(16, 26, 450_000), 0, false);
    assert_eq!((missing(&est), est.pending.len()), (1, 3));
    est.on_data_link(&pkt(18, 28, 600_000), 0, false);
    assert_eq!((missing(&est), est.pending.len()), (5, 0));
    // A duplicate on a link is order evidence too.
    let mut est = Estimator::default();
    est.on_data_link(&pkt(0, 0, 1_000), 0, false);
    est.on_data_link(&pkt(0, 1, 2_000), 1, true);
    est.on_data_link(&pkt(2, 3, 3_000), 0, false);
    assert_eq!(est.loss(), 0.0, "seq 1 pending");
    est.on_data_link(&pkt(2, 4, 4_000), 1, true);
    assert!(est.loss() > 0.0, "both links passed seq 1");
}
