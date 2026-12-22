//! SWIRL-142, case 1: the invalid-packet budget per source address
//! (`ratelimit.rs`, architecture §5.3 "Rate limit for invalid packets"),
//! shared by every phone behind one carrier NAT address.
//!
//! The dispatcher reads the clear header first and never checks or charges
//! datagrams of an id it holds (live, being looked up, keys out, parked or
//! spent; SWIRL-178). So a running session keeps every authentic packet and
//! does not idle out
//! (`junk_from_the_same_address_does_not_touch_a_running_session`), and a
//! parked session resumes
//! (`parked_session_resumes_from_an_address_over_its_budget`), whatever else
//! their address sends.
//!
//! A new session's id is not held until its lookup starts. From an address
//! over its budget it waits until the budget lets its first hello through
//! (`new_session_waits_for_the_source_budget`); the phone keeps resending
//! its hello.
//!
//! Two parts:
//! - `sim_*`: the gate for unheld ids (`allows` before any lookup work,
//!   `charge` for junk) replayed on [`InvalidLimiter`] with simulated time
//!   and the default budget (burst 200, 50/s). No wall clock.
//! - real localhost UDP against a real ingest: shows what the actual
//!   dispatcher does. The budget refills at 0.01/s there, so the result
//!   depends on packet counts only, not on how fast this machine is.

mod common;

use std::net::{IpAddr, Ipv4Addr};
use std::time::{Duration, Instant};

use common::*;
use ingest::ratelimit::{InvalidLimiter, RateLimit};
use tokio::net::UdpSocket;
use wiremock::MockServer;
#[path = "junk_shared_source/same_address.rs"]
mod same_address;

// ---------------------------------------------------------------------------
// Simulation of the dispatcher gate
// ---------------------------------------------------------------------------

/// The carrier NAT address both senders share.
const SHARED: IpAddr = IpAddr::V4(Ipv4Addr::new(100, 64, 0, 1));
/// A phone's packet rate while streaming: about 5 Mbit/s of 1200-byte
/// datagrams plus ACK-sized ones is 500-600/s; 500/s, evenly spaced.
const PHONE_PPS: f64 = 500.0;

/// xorshift64*: deterministic exponential gaps for a Poisson arrival process.
struct Rng(u64);

impl Rng {
    fn next_f64(&mut self) -> f64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        let x = self.0.wrapping_mul(0x2545_f491_4f6c_dd1d);
        // (0, 1]
        ((x >> 11) as f64 + 1.0) / (1u64 << 53) as f64
    }

    fn exp(&mut self, rate: f64) -> f64 {
        -self.next_f64().ln() / rate
    }
}

#[derive(Debug, Default)]
struct PhoneOutcome {
    sent: u64,
    passed: u64,
    /// Time of the first and last dropped phone packet (seconds).
    first_drop: Option<f64>,
    last_drop: Option<f64>,
    /// Phone packets sent / passed while the junk ran.
    sent_in_junk: u64,
    passed_in_junk: u64,
    /// Longest run of consecutive dropped phone packets, in seconds.
    longest_gap_s: f64,
}

/// Replays the dispatcher's gate for unheld ids on the default budget: junk
/// at the given times (seconds, sorted) and a phone at [`PHONE_PPS`] from
/// `0.0004` s to `end_s`, both from [`SHARED`]. Junk within budget is
/// charged; junk over budget is dropped uncharged (it never reaches the
/// lookup work); the phone's packets cost nothing but are dropped over
/// budget.
///
/// The phone here stands for traffic of an id the ingest does not hold: a
/// new session before its lookup starts. It needs only one packet through
/// (its later packets are held, while it is looked up, and pass). A held
/// id's packets skip this gate entirely (the socket tests).
fn simulate(junk: &[f64], during: (f64, f64), end_s: f64) -> PhoneOutcome {
    let t0 = Instant::now();
    let at = |s: f64| t0 + Duration::from_secs_f64(s);
    let mut limiter = InvalidLimiter::new(RateLimit::default(), 65_536, t0);
    let mut out = PhoneOutcome::default();
    let mut gap_start: Option<f64> = None;
    let mut j = 0;
    let mut phone_t = 0.0004;
    let step = 1.0 / PHONE_PPS;
    while phone_t < end_s {
        while j < junk.len() && junk[j] <= phone_t {
            let now = at(junk[j]);
            if limiter.allows(SHARED, now) {
                limiter.charge(SHARED, now);
            }
            j += 1;
        }
        let now = at(phone_t);
        let in_junk = phone_t >= during.0 && phone_t < during.1;
        out.sent += 1;
        out.sent_in_junk += u64::from(in_junk);
        if limiter.allows(SHARED, now) {
            out.passed += 1;
            out.passed_in_junk += u64::from(in_junk);
            if let Some(g) = gap_start.take() {
                out.longest_gap_s = out.longest_gap_s.max(phone_t - g);
            }
        } else {
            out.first_drop.get_or_insert(phone_t);
            out.last_drop = Some(phone_t);
            gap_start.get_or_insert(phone_t);
        }
        phone_t += step;
    }
    if let Some(g) = gap_start {
        out.longest_gap_s = out.longest_gap_s.max(end_s - g);
    }
    out
}

/// `n` junk datagrams at once at `t` seconds.
fn burst(n: usize, t: f64) -> Vec<f64> {
    vec![t; n]
}

/// Poisson arrivals at `pps` from `from` to `until` seconds.
fn poisson(pps: f64, from: f64, until: f64, seed: u64) -> Vec<f64> {
    let mut rng = Rng(seed);
    let mut t = from;
    let mut out = Vec::new();
    loop {
        t += rng.exp(pps);
        if t >= until {
            return out;
        }
        out.push(t);
    }
}

/// After a one-off burst unheld ids (a new session's hellos) wait only until
/// the first token refills (1/50 s), however large the burst: junk over
/// budget is not charged. Below the burst size (200) nothing waits.
#[test]
fn sim_unheld_ids_wait_one_refill_after_a_burst() {
    eprintln!("burst size | phone packets dropped | waits for");
    for n in [100usize, 199, 200, 1_000, 100_000] {
        let o = simulate(&burst(n, 1.0), (1.0, 1.0), 3.0);
        let blocked = match (o.first_drop, o.last_drop) {
            (Some(a), Some(b)) => b - a + 1.0 / PHONE_PPS,
            _ => 0.0,
        };
        eprintln!(
            "{n:>10} | {:>21} | {:.1} ms",
            o.sent - o.passed,
            blocked * 1e3
        );
        if n < 200 {
            assert_eq!(o.passed, o.sent, "burst {n} below the budget");
        } else {
            // Over the budget: hellos pass again after one token's refill
            // (20 ms at 50/s).
            assert!(
                (0.018..=0.022).contains(&blocked),
                "burst {n}: waited {blocked} s"
            );
            assert_eq!(o.sent - o.passed, 10, "burst {n}: 20 ms at 500/s");
        }
    }
}

/// While junk arrives above the refill rate (50/s), the bucket drains and
/// then passes unheld-id packets in the share the refill allows; below the
/// refill rate every packet passes. Unheld ids pass again one refill
/// (≤ 20 ms) after the junk stops: they wait, they are not refused.
#[test]
fn sim_unheld_ids_pass_at_the_refill_share() {
    const JUNK: (f64, f64) = (1.0, 31.0);
    eprintln!(
        "junk pps | budget used after | phone pass rate (after drain) | longest gap | \
         all pass again after the junk ends"
    );
    for (r, seed) in [
        (40.0, 1u64),
        (60.0, 2),
        (100.0, 3),
        (1_000.0, 4),
        (10_000.0, 5),
    ] {
        let junk = poisson(r, JUNK.0, JUNK.1, seed);
        let o = simulate(&junk, JUNK, 33.0);
        // Pass rate once the bucket is drained (from the first drop on).
        let (sent_d, passed_d) = match o.first_drop {
            Some(fd) => {
                let lead = ((fd - JUNK.0) * PHONE_PPS) as u64;
                (o.sent_in_junk - lead, o.passed_in_junk.saturating_sub(lead))
            }
            None => (o.sent_in_junk, o.passed_in_junk),
        };
        let pass = passed_d as f64 / sent_d.max(1) as f64;
        let recovered = o.last_drop.map(|l| (l - JUNK.1).max(0.0));
        eprintln!(
            "{r:>8} | {:>17} | {:>27.1} % | {:>8.0} ms | {}",
            o.first_drop
                .map_or("never".to_owned(), |f| format!("{:.2} s", f - JUNK.0)),
            pass * 100.0,
            o.longest_gap_s * 1e3,
            recovered.map_or("-".to_owned(), |d| format!("{:.0} ms", d * 1e3)),
        );
        if r < 50.0 {
            assert_eq!(o.passed, o.sent, "{r}/s is below the refill rate");
            continue;
        }
        // Once drained, unheld-id packets pass at the refill's share.
        let fd = o.first_drop.expect("drained") - JUNK.0;
        let drain = 200.0 / (r - 50.0);
        assert!(
            fd < drain * 1.5 + 0.1,
            "{r}/s: drained after {fd} s, expected about {drain} s"
        );
        let expect = 50.0 / r;
        assert!(
            (pass - expect).abs() < expect * 0.25 + 0.01,
            "{r}/s: pass rate {pass}, expected about {expect}"
        );
        // And every packet passes again one refill after the junk ends.
        assert!(recovered.unwrap() <= 0.021, "{r}/s: {recovered:?}");
    }
}

// ---------------------------------------------------------------------------
// Real dispatcher, real sockets
// ---------------------------------------------------------------------------

/// Burst 200 like the default, but refilled only once per 100 s, so the
/// outcome depends on the datagram count alone.
const NO_REFILL: RateLimit = RateLimit {
    burst: 200,
    per_second: 0.01,
};

fn tweak(c: &mut ingest::ServerConfig) {
    c.trace_dir = None;
    c.record = false;
    c.srt_output = None;
    c.plugin_listen = None;
    c.invalid_limit = NO_REFILL;
}

/// Sends `n` one-byte datagrams (version byte 0: malformed, charged) from
/// `socket` and waits until the ingest has read them, in batches, so none
/// is lost to the receive buffer.
async fn junk(ingest: &TestIngest, socket: &UdpSocket, n: u64) {
    let stats = ingest.stats.clone();
    let start = stats.snapshot().datagrams_in;
    let mut sent = 0;
    while sent < n {
        let batch = (n - sent).min(25);
        for _ in 0..batch {
            socket.send_to(&[0u8], ingest.addr).await.unwrap();
        }
        sent += batch;
        assert!(
            wait_for(Duration::from_secs(5), || stats.snapshot().datagrams_in
                >= start + sent)
            .await,
            "ingest reads the junk"
        );
    }
}
