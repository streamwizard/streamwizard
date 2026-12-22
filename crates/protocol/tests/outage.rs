// SPDX-License-Identifier: MIT
//! Outages against the latency budget (SWIRL-136): the deadline of the
//! packets missing after an outage.
//!
//! Every datagram is dropped both ways for a while; the phone keeps
//! capturing and sending. See `harness/mod.rs` for the model. Runs use
//! [`harness::run_rc`] with a controller that only asks for keyframes (as
//! the ingest does after a video drop), so the video freeze below is what a
//! decoder would show: a delta frame counts only if every video frame since
//! the last keyframe was released.

mod harness;

use harness::{
    LinkSpec, NoFallback, Outcome, RateDecision, RcSetup, Scenario, ServerRateControl,
    check_invariants, run_rc,
};
use protocol::reliability::GapDeadline;
use protocol::{FrameType, ReliabilityConfig};

const MAX_LATENESS_US: i64 = 1_000;
/// The outage starts here (sim time). Keyframes come every 2 s from 0, so
/// the next periodic one after an outage start at 10.5 s is at 12 s.
const OUTAGE_START_US: u64 = 10_500_000;

/// The server side asks for keyframes only; no bitrate control.
struct KeyframesOnly;

impl ServerRateControl for KeyframesOnly {
    fn on_data(&mut self, _arrival: &harness::DataArrival, _rx: &protocol::Receiver) {}
    fn poll(&mut self, _now_us: u64, _rx: &protocol::Receiver) -> Option<RateDecision> {
        None
    }
}

fn setup() -> RcSetup {
    RcSetup {
        server: Box::new(KeyframesOnly),
        phone: Box::new(NoFallback),
        start_kbps: 6_000,
        encoder_lag_us: 0,
        keyframe_requests: true,
        tick_us: 10_000,
    }
}

/// 25 s of 6 Mbit/s video and audio at `latency_us`, an outage of
/// `outage_us` both ways from [`OUTAGE_START_US`], on `link` each way.
fn scenario(name: &'static str, latency_us: u64, outage_us: u64, link: LinkSpec) -> Scenario {
    scenario_from(name, OUTAGE_START_US, latency_us, outage_us, link)
}

/// [`scenario`] with the outage starting at `start_us`.
fn scenario_from(
    name: &'static str,
    start_us: u64,
    latency_us: u64,
    outage_us: u64,
    link: LinkSpec,
) -> Scenario {
    let mut sc = Scenario::baseline(name, 0x5EED_0136);
    sc.duration_us = 25_000_000;
    sc.config = ReliabilityConfig::with_latency(latency_us);
    sc.up = link.clone();
    sc.down = link;
    let outage = (start_us, start_us + outage_us);
    sc.up.outages.push(outage);
    sc.down.outages.push(outage);
    sc
}

/// What an outage cost.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Impact {
    /// Frames sent but never released (video and audio).
    lost: usize,
    lost_video: usize,
    lost_audio: usize,
    /// Released video frames a decoder cannot use (a reference was lost).
    undecodable: usize,
    /// Longest time without a new decodable video frame, and without a new
    /// audio frame (sim time between releases).
    freeze_us: u64,
    audio_gap_us: u64,
    nack_packets: u64,
    nacked_seqs: u64,
    given_up: u64,
    retransmits: u64,
    retransmit_bytes: u64,
    /// NACKed seqs the phone no longer held.
    not_found: u64,
}

fn impact(o: &Outcome) -> Impact {
    let released: std::collections::HashMap<u32, u64> = o
        .released
        .iter()
        .map(|r| (r.frame_seq, r.at_sim_us))
        .collect();
    let mut chain = false;
    let mut decodable = Vec::new();
    let mut audio = Vec::new();
    let (mut lost_video, mut lost_audio, mut undecodable) = (0, 0, 0);
    for f in &o.sent {
        let at = released.get(&f.frame_seq).copied();
        match f.frame_type {
            FrameType::Audio => match at {
                Some(t) => audio.push(t),
                None => lost_audio += 1,
            },
            ft => match at {
                None => {
                    lost_video += 1;
                    chain = false;
                }
                Some(t) => {
                    chain |= ft == FrameType::VideoKey;
                    if chain {
                        decodable.push(t);
                    } else {
                        undecodable += 1;
                    }
                }
            },
        }
    }
    let longest = |ts: &[u64]| ts.windows(2).map(|w| w[1] - w[0]).max().unwrap_or(0);
    let g = &o.receiver.gaps;
    let r = &o.sender.retransmit;
    Impact {
        lost: o.sent.len() - o.released.len(),
        lost_video,
        lost_audio,
        undecodable,
        freeze_us: longest(&decodable),
        audio_gap_us: longest(&audio),
        nack_packets: g.nack_packets,
        nacked_seqs: g.nacked_seqs,
        given_up: g.given_up,
        retransmits: r.retransmitted,
        retransmit_bytes: o.retransmit_wire_bytes,
        not_found: r.not_found,
    }
}

/// The largest NACK the phone got after the outage, as a summary line.
fn largest_nack_after(o: &Outcome, outage_end_us: u64) -> String {
    match o
        .nacks_at_phone
        .iter()
        .filter(|n| n.at_sim_us >= outage_end_us)
        .max_by_key(|n| (n.seqs, std::cmp::Reverse(n.at_sim_us)))
    {
        Some(n) => format!(
            "largest NACK after the outage at {:.3} s: {} seqs asked, {} resent, {} not held, \
             {} expired, {} left in the buffer",
            n.at_sim_us as f64 / 1e6,
            n.seqs,
            n.resent,
            n.not_found,
            n.expired,
            n.buffered_after
        ),
        None => "no NACK after the outage".into(),
    }
}

fn report(name: &str, sc: &Scenario, o: &Outcome) -> Impact {
    let i = impact(o);
    println!(
        "[{name}] lost {} frames ({} video, {} audio), undecodable video {}, freeze {:.3} s, \
         audio gap {:.3} s | NACK pkts {} seqs {}, given up {}, retransmits {} ({} B), \
         not held {} | {}",
        i.lost,
        i.lost_video,
        i.lost_audio,
        i.undecodable,
        i.freeze_us as f64 / 1e6,
        i.audio_gap_us as f64 / 1e6,
        i.nack_packets,
        i.nacked_seqs,
        i.given_up,
        i.retransmits,
        i.retransmit_bytes,
        i.not_found,
        largest_nack_after(o, sc.up.outages[0].1),
    );
    i
}

fn lossy() -> LinkSpec {
    LinkSpec::new(25_000, 20_000, 0.05)
}

fn clean() -> LinkSpec {
    LinkSpec::new(25_000, 2_000, 0.0)
}

/// Cellular-like: 75 ms one-way (150 ms RTT), ±30 ms, 2 % loss.
fn cellular() -> LinkSpec {
    LinkSpec::new(75_000, 30_000, 0.02)
}

/// The estimate before SWIRL-136 and the one in use. Seq interpolation
/// between the packets on both sides was compared too (commit e308f63,
/// research note `swirl-136-gap-tail-deadline`).
const ESTIMATES: [GapDeadline; 2] = [GapDeadline::BeforeGap, GapDeadline::AfterGap];

/// Runs `sc` with three seeds (the scenario's and two more) in parallel.
fn three_seeds(sc: &Scenario) -> Vec<Outcome> {
    std::thread::scope(|s| {
        let hs: Vec<_> = (0..3u64)
            .map(|k| {
                let mut sc = sc.clone();
                sc.seed += k * 0x100;
                s.spawn(move || run_rc(sc, setup()))
            })
            .collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    })
}

/// An outage shorter than the budget minus a round trip: every frame is
/// repaired, on a clean link and with 5 % loss each way (three seeds).
fn check_rides_out(latency_us: u64, outage_us: u64) {
    for (link_name, link) in [("clean", clean()), ("5% loss", lossy())] {
        let sc = scenario("outage", latency_us, outage_us, link);
        for (k, o) in three_seeds(&sc).iter().enumerate() {
            let name = format!(
                "{:.1}s outage, {:.0}s budget, {link_name}, seed {k}",
                outage_us as f64 / 1e6,
                latency_us as f64 / 1e6
            );
            check_invariants(o, MAX_LATENESS_US);
            let i = report(&name, &sc, o);
            assert_eq!(i.lost, 0, "{name}: {i:?}");
            assert_eq!(i.undecodable, 0, "{name}: {i:?}");
            assert!(i.freeze_us < 20_000, "{name}: {i:?}");
            assert_eq!(o.released.len(), o.sent.len());
            assert!(i.retransmits > 0, "{name}: the outage was repaired");
        }
    }
}

#[test]
fn a_1_5_s_outage_at_a_2_s_budget_loses_nothing() {
    check_rides_out(2_000_000, 1_500_000);
}

#[test]
fn a_3_s_outage_at_a_4_s_budget_loses_nothing() {
    check_rides_out(4_000_000, 3_000_000);
}

#[test]
fn a_3_s_outage_at_a_2_s_budget_recovers_the_tail_the_phone_still_holds() {
    let (lat, out) = (2_000_000, 3_000_000);
    let end = OUTAGE_START_US + out;
    // Frames captured from here on can still be released when the first
    // retransmit arrives: their release time (capture + budget + 5 ms) is
    // after the outage end plus a NACK round trip (about 100 ms here) and
    // a margin for jitter and one lost NACK or retransmit.
    let repairable_from = end - lat + 300_000;
    for (link_name, link) in [("clean", clean()), ("5% loss", lossy())] {
        let mut sc = scenario("outage", lat, out, link);
        sc.gap_deadline = Some(GapDeadline::BeforeGap);
        let before = run_rc(sc.clone(), setup());
        sc.gap_deadline = None;
        let after = run_rc(sc.clone(), setup());
        check_invariants(&before, MAX_LATENESS_US);
        check_invariants(&after, MAX_LATENESS_US);
        let b = report(&format!("{link_name}, before"), &sc, &before);
        let a = report(&format!("{link_name}, after"), &sc, &after);
        let biggest = |o: &Outcome| {
            o.nacks_at_phone
                .iter()
                .filter(|n| n.at_sim_us >= end)
                .map(|n| n.seqs)
                .max()
                .unwrap_or(0)
        };
        let frames_in_outage = before
            .sent
            .iter()
            .filter(|f| (OUTAGE_START_US..end).contains(&f.capture_sim_us))
            .count();
        // Before: the whole gap is given up at once, nothing is asked for.
        assert!(biggest(&before) < 20, "{link_name}: {b:?}");
        // SWIRL-281: the phone's FEC fallback (20 % after 1 s without an
        // answer) sends audio again 30 ms later, so the last audio frame
        // of the outage can come through as its copy (was `>=` all).
        assert!(b.lost + 1 >= frames_in_outage, "{link_name}: {b:?}");
        assert!(b.freeze_us > out, "{link_name}: {b:?}");
        // After: one NACK asks for the whole gap; the phone resends what it
        // still holds (captured in the last budget minus half an RTT).
        let gap = after
            .nacks_at_phone
            .iter()
            .find(|n| n.at_sim_us >= end && n.seqs > 1_000)
            .unwrap_or_else(|| panic!("{link_name}: no NACK for the gap"));
        assert!(gap.resent > 1_000 && gap.not_found > 500, "{gap:?}");
        // The head it no longer holds is given up after the first
        // retransmits arrive, not asked for again.
        let asked_gone: Vec<_> = after
            .nacks_at_phone
            .iter()
            .filter(|n| n.at_sim_us >= end && n.not_found > 50)
            .collect();
        assert_eq!(asked_gone.len(), 1, "{link_name}: {asked_gone:?}");
        // Every frame of the repairable tail a decoder can use is released:
        // the audio, and the video from the tail's keyframe at 12 s on. The
        // video before it depends on the lost keyframe at 10 s and is not
        // resent (SWIRL-182).
        assert_eq!(undecodable_resent(&after, end), 0, "{link_name}: {a:?}");
        let released: std::collections::HashSet<u32> =
            after.released.iter().map(|r| r.frame_seq).collect();
        for f in &after.sent {
            if f.capture_sim_us >= repairable_from
                && (!f.frame_type.is_video() || f.capture_sim_us >= 12_000_000)
            {
                assert!(
                    released.contains(&f.frame_seq),
                    "{link_name}: frame {} captured at {} us lost",
                    f.frame_seq,
                    f.capture_sim_us
                );
            }
        }
        assert!(a.lost < b.lost / 2, "{link_name}: {a:?}");
        // The tail has the keyframe at 12 s: the picture is back from it
        // (1.5 s after the outage start instead of 3.5 s); the audio gap
        // is the part of the outage the phone no longer held.
        assert!(a.freeze_us < 1_700_000, "{link_name}: {a:?}");
        assert!(a.audio_gap_us < 1_200_000, "{link_name}: {a:?}");
    }
}

/// Not a check: prints every estimate over a grid of outages and links
/// (`cargo test -p protocol --test outage -- --ignored --nocapture`).
#[test]
#[ignore]
fn outage_tail_survey() {
    // (outage start, budget, outage). From 11 s the repairable tail of a
    // 3 s outage at 2 s (12.1 to 14 s) holds no keyframe.
    let cases = [
        (OUTAGE_START_US, 2_000_000, 1_500_000),
        (OUTAGE_START_US, 2_000_000, 1_800_000),
        (OUTAGE_START_US, 2_000_000, 1_950_000),
        (OUTAGE_START_US, 2_000_000, 2_500_000),
        (OUTAGE_START_US, 2_000_000, 3_000_000),
        (11_000_000, 2_000_000, 3_000_000),
        (OUTAGE_START_US, 2_000_000, 5_000_000),
        (OUTAGE_START_US, 4_000_000, 3_000_000),
        (OUTAGE_START_US, 4_000_000, 3_800_000),
        (OUTAGE_START_US, 4_000_000, 6_000_000),
        (OUTAGE_START_US, 800_000, 1_000_000),
    ];
    let links = [
        ("clean", clean()),
        ("5% loss", lossy()),
        ("cellular", cellular()),
    ];
    std::thread::scope(|s| {
        let mut handles = Vec::new();
        for (start, lat, out) in cases {
            for (link_name, link) in &links {
                for est in ESTIMATES {
                    let mut sc = scenario_from("outage", start, lat, out, link.clone());
                    sc.gap_deadline = Some(est);
                    let name = format!(
                        "{:.2}s outage at {:.1}s, {:.1}s budget, {link_name}, {est:?}",
                        out as f64 / 1e6,
                        start as f64 / 1e6,
                        lat as f64 / 1e6
                    );
                    handles.push(s.spawn(move || {
                        let o = run_rc(sc.clone(), setup());
                        check_invariants(&o, MAX_LATENESS_US);
                        (name, sc, o)
                    }));
                }
            }
        }
        for h in handles {
            let (name, sc, o) = h.join().unwrap();
            report(&name, &sc, &o);
        }
    });
}

/// Not a check: sums over ten seeds per case, every estimate
/// (`cargo test -p protocol --test outage seeds -- --ignored --nocapture`).
#[test]
#[ignore]
fn outage_tail_seeds() {
    let cases = [
        (2_000_000, 1_500_000),
        (2_000_000, 1_800_000),
        (2_000_000, 1_950_000),
        (2_000_000, 3_000_000),
        (4_000_000, 3_000_000),
        (4_000_000, 3_800_000),
    ];
    let links = [("5% loss", lossy()), ("cellular", cellular())];
    for (lat, out) in cases {
        for (link_name, link) in &links {
            for est in ESTIMATES {
                let runs: Vec<Impact> = std::thread::scope(|s| {
                    let hs: Vec<_> = (0..10u64)
                        .map(|k| {
                            let mut sc = scenario("outage", lat, out, link.clone());
                            sc.seed += k * 0x100;
                            sc.gap_deadline = Some(est);
                            s.spawn(move || {
                                let o = run_rc(sc, setup());
                                check_invariants(&o, MAX_LATENESS_US);
                                impact(&o)
                            })
                        })
                        .collect();
                    hs.into_iter().map(|h| h.join().unwrap()).collect()
                });
                let sum = |f: fn(&Impact) -> u64| runs.iter().map(f).sum::<u64>();
                println!(
                    "[{:.2}s outage, {:.1}s budget, {link_name}, {est:?}] 10 seeds: lost {} \
                     (runs with loss {}), undecodable {}, max freeze {:.3} s, NACK pkts {}, \
                     retransmits {} ({:.2} MB), not held {}",
                    out as f64 / 1e6,
                    lat as f64 / 1e6,
                    sum(|i| i.lost as u64),
                    runs.iter().filter(|i| i.lost > 0).count(),
                    sum(|i| i.undecodable as u64),
                    runs.iter().map(|i| i.freeze_us).max().unwrap() as f64 / 1e6,
                    sum(|i| i.nack_packets),
                    sum(|i| i.retransmits),
                    sum(|i| i.retransmit_bytes) as f64 / 1e6,
                    sum(|i| i.not_found),
                );
            }
        }
    }
}

/// The decodable video frames `(frame_seq, release time)` (a delta frame
/// counts only if every video frame since the last keyframe was released).
fn decodable(o: &Outcome) -> Vec<(u32, u64)> {
    let released: std::collections::HashMap<u32, u64> = o
        .released
        .iter()
        .map(|r| (r.frame_seq, r.at_sim_us))
        .collect();
    let mut chain = false;
    let mut out = Vec::new();
    for f in o.sent.iter().filter(|f| f.frame_type.is_video()) {
        match released.get(&f.frame_seq) {
            None => chain = false,
            Some(&t) => {
                chain |= f.frame_type == FrameType::VideoKey;
                if chain {
                    out.push((f.frame_seq, t));
                }
            }
        }
    }
    out
}

fn decodable_releases(o: &Outcome) -> Vec<u64> {
    decodable(o).into_iter().map(|(_, t)| t).collect()
}

/// Video retransmits sent from `from_us` on whose frame is then lost or
/// undecodable (SWIRL-182: wasted on the link).
fn undecodable_resent(o: &Outcome, from_us: u64) -> usize {
    let ok: std::collections::HashSet<u32> = decodable(o).into_iter().map(|(f, _)| f).collect();
    o.retransmitted
        .iter()
        .filter(|&&(t, f, ft)| t >= from_us && ft.is_video() && !ok.contains(&f))
        .count()
}

/// The audio gap of the 3 s outages from 11 s at a 2 s budget before
/// SWIRL-182, both links.
const AUDIO_GAP_BEFORE_US: u64 = 1_110_000;

/// NACK packets the phone got from `from_us` on.
fn nacks_after(o: &Outcome, from_us: u64) -> usize {
    o.nacks_at_phone
        .iter()
        .filter(|n| n.at_sim_us >= from_us)
        .count()
}

/// Frames lost, video and audio of them, and undecodable video, as
/// measured before the gone notice (SWIRL-284 changed none of them).
fn loss(i: &Impact) -> (usize, usize, usize, usize) {
    (i.lost, i.lost_video, i.lost_audio, i.undecodable)
}

/// A 3 s outage from 11 s at a 2 s budget, GOP `gop` frames.
fn outage_at_11_s(gop: u64, link: LinkSpec) -> Scenario {
    let mut sc = scenario_from("outage", 11_000_000, 2_000_000, 3_000_000, link);
    sc.gop_frames = gop;
    sc
}

/// SWIRL-182, with a 4 s GOP: the tail the phone still holds (12.1 to
/// 14 s) depends on the keyframe at 12 s, which is gone, and the next
/// regular one is at 16 s. The phone resends none of that video and makes
/// a keyframe at the first frame after the NACK that showed the break.
#[test]
fn after_an_outage_the_picture_is_back_at_the_first_possible_keyframe() {
    let end = 14_000_000;
    // Budget, RTT (50 ms), one frame at 60 fps and a margin.
    let limit = end + 2_000_000 + 50_000 + 16_667 + 100_000;
    for (link_name, link, lost, max_nacks) in [
        ("clean", clean(), (231, 180, 51, 4), 5),
        ("5% loss", lossy(), (233, 182, 51, 15), 500),
    ] {
        let sc = outage_at_11_s(240, link);
        let o = run_rc(sc.clone(), setup());
        check_invariants(&o, MAX_LATENESS_US);
        let i = report(&format!("GOP 240, {link_name}"), &sc, &o);
        assert_eq!(loss(&i), lost, "{link_name}: {i:?}");
        let nacks = nacks_after(&o, end);
        assert!(nacks <= max_nacks, "{link_name}: {nacks} NACKs");
        let first = decodable_releases(&o)
            .into_iter()
            .find(|&t| t >= end)
            .expect("picture back");
        assert!(first <= limit, "{link_name}: picture back at {first} us");
        assert_eq!(undecodable_resent(&o, end), 0, "{link_name}: {i:?}");
        let rc = o.rc.as_ref().expect("rc");
        assert!(rc.phone_forced_keyframes >= 1, "{link_name}");
        assert!(
            i.audio_gap_us.abs_diff(AUDIO_GAP_BEFORE_US) < 100_000,
            "{link_name}: {i:?}"
        );
    }
}

/// SWIRL-182, with the 2 s GOP: the outage ends at the regular keyframe at
/// 14 s, so the picture comes back there as before, but the held tail of
/// the broken chain (12.1 to 14 s) is no longer resent (1.48 MB before on
/// the clean link, 3.8 MB with 5 % loss). The phone tells the ingest which
/// NACKed seqs it will not resend (`CMD_GONE`, SWIRL-284), so NACKs after
/// the outage stop: 157 NACK packets before on the clean link, 2 after
/// (774 and 354 with 5 % loss, where the rest ask for real losses), with
/// the same frames lost as before.
#[test]
fn after_an_outage_no_undecodable_video_is_resent() {
    for (link_name, link, max_bytes, lost, max_nacks) in [
        ("clean", clean(), 150_000, (231, 180, 51, 0), 5),
        // SWIRL-281: with the phone's FEC fallback, 233 lost (52 audio);
        // before it 232 (51 audio). The extra one is audio frame 1277
        // (captured 12.096 s, the last one the 2 s budget can still save):
        // its retransmit leaves at 14.066 s in both runs, but the link's
        // seeded jitter walk, which also drew for the fallback's repairs
        // and copies, delivers it at 14.104 s instead of 14.098 s, just
        // after its release. A changed random pattern, not a regression.
        ("5% loss", lossy(), 1_900_000, (233, 181, 52, 2), 500),
    ] {
        let end = 14_000_000;
        let sc = outage_at_11_s(120, link);
        let o = run_rc(sc.clone(), setup());
        check_invariants(&o, MAX_LATENESS_US);
        let i = report(&format!("GOP 120, {link_name}"), &sc, &o);
        assert_eq!(loss(&i), lost, "{link_name}: {i:?}");
        let nacks = nacks_after(&o, end);
        assert!(nacks <= max_nacks, "{link_name}: {nacks} NACKs");
        assert_eq!(undecodable_resent(&o, end), 0, "{link_name}: {i:?}");
        assert!(i.retransmit_bytes < max_bytes, "{link_name}: {i:?}");
        let first = decodable_releases(&o)
            .into_iter()
            .find(|&t| t >= end)
            .expect("picture back");
        assert!(
            first < end + 2_050_000,
            "{link_name}: picture back at {first} us"
        );
        assert!(
            i.audio_gap_us.abs_diff(AUDIO_GAP_BEFORE_US) < 100_000,
            "{link_name}: {i:?}"
        );
    }
}

/// Not a check: when the keyframe machinery reacts to a 3 s outage from
/// 11 s at a 2 s budget (SWIRL-182; `cargo test -p protocol --test outage
/// timeline -- --ignored --nocapture`).
#[test]
#[ignore]
fn outage_keyframe_timeline() {
    let (start, lat, out) = (11_000_000, 2_000_000, 3_000_000);
    let end = start + out;
    for gop in [120, 240] {
        for (link_name, link) in [("clean", clean()), ("5% loss", lossy())] {
            let mut sc = scenario_from("outage", start, lat, out, link);
            sc.gop_frames = gop;
            let o = run_rc(sc.clone(), setup());
            check_invariants(&o, MAX_LATENESS_US);
            let rc = o.rc.as_ref().expect("rc");
            let first = |v: &[u64], from: u64| {
                v.iter()
                    .find(|&&t| t >= from)
                    .map_or(-1.0, |&t| t as f64 / 1e6)
            };
            println!(
                "[GOP {gop}, {link_name}] give-up {:.3} s, KeyframeNeeded {:.3} s, \
                 FEEDBACK kf {:.3} s, forced key {:.3} s, phone-forced key {:.3} s, \
                 first decodable {:.3} s",
                first(&o.give_up_at, end),
                first(&o.keyframe_needed_at, end),
                first(&rc.keyframe_request_at, end),
                first(&rc.forced_key_at, end),
                first(&rc.phone_forced_key_at, end),
                first(&decodable_releases(&o), end),
            );
            report(&format!("GOP {gop}, {link_name}"), &sc, &o);
        }
    }
}
