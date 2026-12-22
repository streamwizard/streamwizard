//! SWIRL-208 (spike): keep audio through an uplink stall and stop feeding
//! a stalled link. A deterministic simulation of a field test's loss ("the
//! ride" below) on a simulated microsecond clock, with the real code on both ends:
//!
//! - **Phone:** [`sender::Uplink`] (pacer, stale rule, `Failover`
//!   scheduler, per-link probes, sealing, `ACK`/`NACK`/`PROBE`/`FEEDBACK`
//!   handling) and [`sender::BitrateControl`], driven the way
//!   `crates/sender/src/driver.rs` drives them: a tick (`Uplink::poll`,
//!   then `poll_send` until it says wait, the bitrate fallback, local
//!   keyframe requests at most once per second) after every event and at
//!   the next timer (`Core::wait`); the driver's own delta gate and queue
//!   limits in `send_frame`; frames dropped before the first answer.
//! - **Encoder:** 30 fps video, a keyframe every 2 s (60 frames) and on
//!   request (the next frame, with `VIDEO_CONFIG` and `AUDIO_CONFIG`
//!   before it), frame sizes from the bitrate in effect as in the fake
//!   phone's adaptive mode (keyframe = 6 deltas, ±20 % jitter, seeded) and
//!   a 200 ms lag from target to frame size; AAC 48 kHz, 1024 samples per
//!   frame, 341 B (128 kbit/s). Frames go to the sender when captured.
//! - **Ingest:** [`protocol::Receiver`] with the server keys and external
//!   probing, one `Prober`/`RttEstimator` per link, the reply-link and
//!   dead-link rules, keyframe requests (pending flags, continuity of
//!   untyped losses, and since SWIRL-144 the production
//!   [`ingest::keyframe_policy`]: at least 1 s and one measured keyframe
//!   interval apart, none while the regular keyframe is due within the
//!   budget + RTT) and the production
//!   [`ingest::bitrate::BitrateControl`] with the session's settings
//!   (`BitrateSettings::default().session_config(6000)`), stepped through
//!   `bitrate_trace::step` after every arrival and at least every 10 ms,
//!   the way `crates/ingest/src/live.rs` `step` does (`FEEDBACK` every
//!   100 ms and on a cut; `NACK` and urgent `FEEDBACK` also on the backup
//!   link).
//! - **Path, per link and direction:** a serial server with a
//!   time-varying rate and a FIFO hold queue, plus 20 ms one-way delay.
//!   Both links run at 20 Mbit/s. The cellular uplink stalls at 10 s: 0
//!   for 1.6 s, 1.2 Mbit/s for 2.5 s, then 20 Mbit/s. Its downlink stays up
//!   (on the ride `FEEDBACK` kept arriving), or is dead (drops everything)
//!   for the 1.6 s.
//!
//! Variants: **H** (the path holds a packet up to 4 s, a longer wait drops
//! it) and **R** (ride replay: the path holds everything; once it took
//! 0.5 MB on the cellular link from the stop until the end of the trickle,
//! the phone's sender thread blocks for 2.25 s, once: no sends, no timers,
//! no datagrams handled, frames keep queueing in the driver queue, as a
//! blocking `send_to` would). Topologies: one cellular link, or cellular
//! (slot 0, so it carries the video on the RTT tie) plus a healthy Wi-Fi
//! link (20 ms, never stalls), with the production `Failover`.
//!
//! The natural keyframes fall on odd seconds ([`GOP_PHASE`]): the stall
//! starts 1 s into a GOP. A keyframe right at the stall start is the worst
//! case; the comparison also sweeps the phase.
//!
//! Candidates (`sender::StallConfig`, all off by default; names in the
//! table): **A** today; **B**`N` the phone's stall state after `N` ms
//! without `ACK` progress; **C**`N` the same state from the ingest's "no
//! `DATA` for `N` ms" report; **D**`N` audio age limit `N` ms and audio
//! before waiting video; **E**`N` no new original while the video link's
//! un-ACKed bytes exceed `N` ms of the bitrate (floor 64 KB), `a`: audio
//! exempt, `s`: audio exempt only in the stall state; combinations with
//! `+`.
//!
//! Metrics per run (from 5 s on, so the start-up does not count): audio
//! gap (longest interval between released audio frames, capture times),
//! picture gap (longest interval between decodable released pictures: a
//! delta counts only if every video frame since its keyframe was
//! released), frames lost or late at the ingest by type, sender drops by
//! reason and type, time from the stall start until the target is back at
//! 6000 after a cut, the longest wait in the cellular uplink path, and how
//! late a video frame was released after its schedule (audio priority
//! reorders `frame_seq`).
//!
//! Simplifications against the real ingest and app:
//!
//! - One process, one clock: no scheduling delays, no thread hand-off
//!   cost, no `send_to` or socket buffer except variant R's pause. The
//!   phone clock is the simulation clock plus a constant (5000 s).
//! - Path: no random loss, no reordering, no jitter; the stall shape is
//!   the ticket's, not the ride's measured trickle (0.1-1 Mbit/s). H drops
//!   at enqueue a packet whose wait would exceed 4 s (tail drop with a
//!   known future rate).
//! - Ingest: no SRT output, plugin, recording, packet or bitrate trace,
//!   re-checks or stats; the SRT output's and OBS callers' keyframe wishes
//!   are not modelled. The session clock starts at the simulation's 0.
//!   Link addresses do not exist (a link is its id).
//! - Phone driver: `LINK_HELLO` only at the start on each link (no
//!   re-hellos for a link that comes back), no rebinds, no stats callbacks,
//!   no connection state other than "answered once". The encoder's
//!   keyframe request is always honoured at the next video frame.
//! - Candidate C's report is not on the wire: the ingest computes "no
//!   `DATA` on this link for N ms" at every `FEEDBACK` it sends and the
//!   simulation delivers it with that `FEEDBACK`'s route, delay and loss.
//! - The ingest runs its step at least every 10 ms (as the brief asks); the
//!   real task wakes on datagrams and its own deadlines only, so during a
//!   silent stall it steps at the `FEEDBACK` and probe deadlines.
//! - Frame sizes are synthetic (no real encoder rate control or GOP
//!   reset on a forced keyframe); the encoder lag is the fake phone's
//!   200 ms (MediaCodec's is not measured).
//!
//! Run the baseline with `cargo test -p ingest --test stall` and the full
//! comparison with
//! `cargo test --release -p ingest --test stall -- --ignored --nocapture`.

#[path = "stall/cases.rs"]
mod cases;
#[path = "stall/sim.rs"]
mod sim;

use sender::StallConfig;
use sim::{Candidate, DropKind, Metrics, Profile, Scenario, Variant};

const STALL_RUN_US: u64 = 45_000_000;
/// The normal tests stop sooner (the stall and its cut are over by then).
const BASELINE_RUN_US: u64 = 20_000_000;
const CONTROL_RUN_US: u64 = 60_000_000;
const SEED: u64 = 208;
/// Natural keyframes at odd seconds: the stall at 10 s starts 1 s into a
/// GOP (a keyframe right at the stall start is the worst case).
const GOP_PHASE: u64 = 30;
/// E's floor: 64 KB.
const CAP_FLOOR: u64 = 64_000;

fn scenario(variant: Variant, downlink_dead: bool, two_links: bool) -> Scenario {
    Scenario {
        variant,
        downlink_dead,
        two_links,
        profile: Profile::Stall,
        duration_us: STALL_RUN_US,
        seed: SEED,
        gop_phase_frames: GOP_PHASE,
    }
}

const A: Candidate = Candidate {
    name: "A today",
    stall: StallConfig {
        ack_stall_us: None,
        ingest_reports: false,
        audio_max_wait_us: None,
        audio_first: false,
        inflight_cap_ms: None,
        inflight_floor_bytes: 0,
        inflight_audio_exempt: false,
        inflight_audio_exempt_in_stall: false,
    },
    report_after_us: None,
};

fn b(ms: u64) -> StallConfig {
    StallConfig {
        ack_stall_us: Some(ms * 1000),
        ..StallConfig::default()
    }
}

fn d(ms: u64) -> StallConfig {
    StallConfig {
        audio_max_wait_us: Some(ms * 1000),
        audio_first: true,
        ..StallConfig::default()
    }
}

fn e(ms: u64, audio_exempt: bool) -> StallConfig {
    StallConfig {
        inflight_cap_ms: Some(ms),
        inflight_floor_bytes: CAP_FLOOR,
        inflight_audio_exempt: audio_exempt,
        ..StallConfig::default()
    }
}

/// E with audio exempt only in B's or C's stall state.
fn e_in_stall(ms: u64) -> StallConfig {
    StallConfig {
        inflight_audio_exempt_in_stall: true,
        ..e(ms, false)
    }
}

fn plus(a: StallConfig, b: StallConfig) -> StallConfig {
    StallConfig {
        ack_stall_us: a.ack_stall_us.or(b.ack_stall_us),
        ingest_reports: a.ingest_reports || b.ingest_reports,
        audio_max_wait_us: a.audio_max_wait_us.or(b.audio_max_wait_us),
        audio_first: a.audio_first || b.audio_first,
        inflight_cap_ms: a.inflight_cap_ms.or(b.inflight_cap_ms),
        inflight_floor_bytes: a.inflight_floor_bytes.max(b.inflight_floor_bytes),
        inflight_audio_exempt: a.inflight_audio_exempt || b.inflight_audio_exempt,
        inflight_audio_exempt_in_stall: a.inflight_audio_exempt_in_stall
            || b.inflight_audio_exempt_in_stall,
    }
}

fn c(name: &'static str, ms: u64, extra: StallConfig) -> Candidate {
    Candidate {
        name,
        stall: plus(
            StallConfig {
                ingest_reports: true,
                ..StallConfig::default()
            },
            extra,
        ),
        report_after_us: Some(ms * 1000),
    }
}

fn cand(name: &'static str, stall: StallConfig) -> Candidate {
    Candidate {
        name,
        stall,
        report_after_us: None,
    }
}

fn candidates() -> Vec<Candidate> {
    let none = StallConfig::default();
    vec![
        A,
        cand("B200", b(200)),
        cand("B300", b(300)),
        cand("B500", b(500)),
        c("C200", 200, none),
        c("C300", 300, none),
        c("C500", 500, none),
        cand("D500", d(500)),
        cand("D1000", d(1000)),
        cand("D1500", d(1500)),
        cand("D1750", d(1750)),
        cand("E150", e(150, false)),
        cand("E250", e(250, false)),
        cand("E400", e(400, false)),
        cand("E150a", e(150, true)),
        cand("E250a", e(250, true)),
        cand("E400a", e(400, true)),
        cand("B300+D1750", plus(b(300), d(1750))),
        cand("B300+E400a", plus(b(300), e(400, true))),
        cand("B300+E400", plus(b(300), e(400, false))),
        cand("B200+E400a", plus(b(200), e(400, true))),
        c("C300+E400a", 300, e(400, true)),
        cand("E400+D1750", plus(e(400, false), d(1750))),
        cand("B300+E400s", plus(b(300), e_in_stall(400))),
        cand("B200+E400s", plus(b(200), e_in_stall(400))),
        cand("B300+E250s", plus(b(300), e_in_stall(250))),
        cand("B300+E150s", plus(b(300), e_in_stall(150))),
    ]
}

/// Candidates of the keyframe-phase sweep.
const SWEEP: &[&str] = &[
    "A today",
    "B200",
    "B300",
    "C200",
    "C300",
    "E150",
    "E400",
    "E150a",
    "E400a",
    "B300+E400a",
    "B300+E400",
    "B200+E400a",
    "B300+E400s",
    "B200+E400s",
    "B300+E250s",
    "B300+E150s",
];

fn header() -> String {
    format!(
        "{:<12} {:<3} {:<4} {:<5} | {:>7} {:>7} | {:>10} | {:>9} {:>5} {:>5} {:>5} | {:>7} {:>5} {:>6} | {:>6} {:>3} {:>9} {:>6}",
        "candidate",
        "var",
        "down",
        "links",
        "audio",
        "pic",
        "lost v/a/c",
        "stale a/v",
        "gated",
        "stall",
        "qfull",
        "recover",
        "min",
        "peakq",
        "vlag",
        "vid",
        "stall@ms",
        "kf l/i",
    )
}

fn row(cand: &Candidate, label: (&str, &str, &str), m: &Metrics) -> String {
    let recover = match m.recover_ms {
        None => "-".to_owned(),
        Some(u64::MAX) => "never".to_owned(),
        Some(ms) => format!("{:.1}s", ms as f64 / 1000.0),
    };
    format!(
        "{:<12} {:<3} {:<4} {:<5} | {:>5}ms {:>5}ms | {:>10} | {:>9} {:>5} {:>5} {:>5} | {:>7} {:>5} {:>4}ms | {:>4}ms {:>3} {:>9} {:>6}",
        cand.name,
        label.0,
        label.1,
        label.2,
        m.audio_gap_ms,
        m.picture_gap_ms,
        format!("{}/{}/{}", m.lost_video, m.lost_audio, m.lost_config),
        format!(
            "{}/{}",
            m.drops_of(&[DropKind::Stale], Some(true)),
            m.drops_of(&[DropKind::Stale], Some(false))
        ),
        m.drops_of(&[DropKind::Gated, DropKind::CallerGated], None),
        m.drops_of(&[DropKind::Stalled], None),
        m.drops_of(&[DropKind::QueueFull], None),
        recover,
        m.min_target_kbps,
        m.peak_queue_ms,
        m.video_release_lag_ms,
        match m.video_link {
            sim::CELL => "c",
            sim::WIFI => "w",
            _ => "-",
        },
        match m.stall_entered_ms.first() {
            None => "-".to_owned(),
            Some(t) => format!("{}@{}", m.stalls, t),
        },
        format!(
            "{}/{}",
            m.keyframe_requests_local, m.keyframe_requests_ingest
        ),
    )
}

fn labels(sc: &Scenario) -> (&'static str, &'static str, &'static str) {
    let var = match (sc.profile, sc.variant) {
        (Profile::Clean, _) => "-",
        (Profile::CellGaps, _) => "gap",
        (Profile::Stall, Variant::Hold) => "H",
        (Profile::Stall, Variant::Ride) => "R",
    };
    let down = if sc.downlink_dead { "dead" } else { "up" };
    let links = match (sc.two_links, sc.profile) {
        (false, Profile::Clean) => "clean",
        (false, _) => "1",
        (true, _) => "2",
    };
    (var, down, links)
}
