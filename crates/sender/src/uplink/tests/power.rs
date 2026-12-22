//! Power test switches (SWIRL-476) and the per-link counters behind them.

use super::*;
use crate::power::PowerConfig;

const SID: u64 = 0x1122_3344_5566_7788;

/// Two links (3 and 9), pacing off, with `power`.
fn two_links(power: PowerConfig) -> (Uplink, Sealer, protocol::Opener) {
    let mut up = uplink(ReliabilityConfig::default());
    up.set_pacing(PacingConfig::off());
    up.add_link(9, LinkKind::Cellular).unwrap();
    up.set_power(power);
    let server = SessionKeys::derive(&[7u8; 32], SID, Role::Server);
    (up, server.sealer, server.opener)
}

/// Polls every 10 ms for `secs` from `t0`, answering each link probe on
/// its own link 10 ms later; returns the end time.
fn run(up: &mut Uplink, sealer: &Sealer, opener: &mut protocol::Opener, t0: u64, secs: u64) -> u64 {
    let mut t = t0;
    while t < t0 + secs * 1_000_000 {
        let mut out = Vec::new();
        up.poll(t, &mut out).unwrap();
        for o in &mut out {
            let (link, _, _, _, pr) = peek(opener, o);
            if let Some(p) = pr.filter(|p| !p.is_reply && p.probe_id & LINK_PROBE_BIT != 0) {
                let reply = protocol::reliability::probe_reply(&p, 5).unwrap();
                let mut d = server_datagram(sealer, SID, Body::Probe(reply));
                up.on_datagram_on(Some(link), &mut d, t + 10_000).unwrap();
            }
        }
        t += 10_000;
    }
    t
}

fn link_stats(up: &mut Uplink, now: u64) -> Vec<LinkStats> {
    let mut ls = Vec::new();
    up.link_stats(now, &mut ls);
    ls
}

/// Default power leaves a configured link timeout alone, also below
/// 300 ms; only a slower probe raises it.
#[test]
fn default_power_keeps_a_short_link_timeout() {
    let mut up = uplink(ReliabilityConfig::default());
    up.set_link_timeouts(50_000, 3_000_000);
    up.set_power(PowerConfig::default());
    assert_eq!(up.link_timeout_us, 50_000);
    up.set_power(PowerConfig {
        link_probe_interval_us: 200_000,
        ..PowerConfig::default()
    });
    assert_eq!(up.link_timeout_us, 600_000);
}

#[test]
fn defaults_are_todays_behaviour() {
    let up = uplink(ReliabilityConfig::default());
    assert_eq!(*up.power(), PowerConfig::default());
    assert_eq!(up.link_timeout_us, DEFAULT_LINK_TIMEOUT_US);
    assert_eq!(up.pacer.wake_quantum_us(), crate::pacer::WAKE_QUANTUM_US);
    // Default probes: 10 per second per link.
    let (mut up, sealer, mut opener) = two_links(PowerConfig::default());
    assert_eq!(up.link_timeout_us, DEFAULT_LINK_TIMEOUT_US);
    let end = run(&mut up, &sealer, &mut opener, 1_000_000, 5);
    for l in link_stats(&mut up, end) {
        assert!((49..=51).contains(&l.probes_sent), "{l:?}");
    }
}

#[test]
fn one_second_probe_interval_sends_one_probe_per_second_per_link() {
    let power = PowerConfig {
        link_probe_interval_us: 1_000_000,
        ..PowerConfig::default()
    };
    let (mut up, sealer, mut opener) = two_links(power);
    // The link timeout follows the probes (3 intervals).
    assert_eq!(up.link_timeout_us, 3_000_000);
    let t0 = 1_000_000;
    let end = run(&mut up, &sealer, &mut opener, t0, 10);
    let ls = link_stats(&mut up, end);
    assert_eq!(ls.len(), 2);
    for l in &ls {
        assert!((10..=11).contains(&l.probes_sent), "{l:?}");
        assert!(l.alive, "a link answered every second stays alive");
    }
    // The session's keep-alive probes (every 250 ms) go on one link.
    let keepalives: u64 = ls.iter().map(|l| l.keepalives_sent).sum();
    assert!((38..=42).contains(&keepalives), "{keepalives}");
    // A later pacing change keeps the wake quantum, and set_pacing keeps
    // the probe interval.
    up.set_pacing(PacingConfig::default());
    assert_eq!(up.power().link_probe_interval_us, 1_000_000);
}

/// Both links alive (their first probes answered).
fn alive(up: &mut Uplink, sealer: &Sealer, opener: &mut protocol::Opener) -> u64 {
    run(up, sealer, opener, 1_000_000, 1)
}

fn audio(up: &mut Uplink, now: u64, n: usize) -> Vec<Outgoing> {
    let mut sent = Vec::new();
    for i in 0..n {
        up.queue_frame(0, FrameType::Audio, now, vec![i as u8; 100], now)
            .unwrap();
        sent.extend(drain_now(up, now));
    }
    sent
}

#[test]
fn audio_copies_on_second_link_by_default() {
    let (mut up, sealer, mut opener) = two_links(PowerConfig::default());
    let now = alive(&mut up, &sealer, &mut opener);
    let sent = audio(&mut up, now, 20);
    assert_eq!(sent.len(), 40);
    let ls = link_stats(&mut up, now);
    assert_eq!(ls.iter().map(|l| l.audio_copies).sum::<u64>(), 20);
}

#[test]
fn audio_copies_off_sends_none() {
    let power = PowerConfig {
        audio_copies: false,
        ..PowerConfig::default()
    };
    let (mut up, sealer, mut opener) = two_links(power);
    let now = alive(&mut up, &sealer, &mut opener);
    let primary = up.primary_link(now);
    let sent = audio(&mut up, now, 20);
    assert_eq!(sent.len(), 20);
    assert!(sent.iter().all(|o| !o.duplicate && o.link_id == primary));
    let ls = link_stats(&mut up, now);
    assert!(ls.iter().all(|l| l.audio_copies == 0), "{ls:?}");
    assert_eq!(up.stats().duplicates, 0);

    // Nor FEC's copy 30 ms later (one link).
    let mut up = uplink(ReliabilityConfig::default());
    up.set_pacing(PacingConfig::off());
    up.set_power(power);
    up.set_fec_parity_pct(20);
    audio(&mut up, 0, 5);
    assert!(drain_now(&mut up, 100_000).is_empty());
    assert_eq!(up.fec_sent().1, 0);
    assert_eq!(link_stats(&mut up, 100_000)[0].audio_copies, 0);
    // Default: FEC copies them.
    let mut up = uplink(ReliabilityConfig::default());
    up.set_pacing(PacingConfig::off());
    up.set_fec_parity_pct(20);
    audio(&mut up, 0, 5);
    assert_eq!(drain_now(&mut up, 100_000).len(), 5);
    assert_eq!(link_stats(&mut up, 100_000)[0].audio_copies, 5);
}
