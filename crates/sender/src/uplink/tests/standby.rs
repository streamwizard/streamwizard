//! Silent standby (SWIRL-477, `standby.rs`).

use super::*;
use crate::power::PowerConfig;
use crate::uplink::standby::*;

const SID: u64 = 0x1122_3344_5566_7788;
const TICK: u64 = 10_000;
const S: u64 = 1_000_000;

/// Links 3 and 9 (by default Wi-Fi and cellular), pacing off, the
/// ingest's side.
struct Sim {
    up: Uplink,
    sealer: Sealer,
    opener: protocol::Opener,
    t: u64,
    /// Links the ingest answers on, and its answer delay per link.
    up_links: Vec<u8>,
    delay: BTreeMap<u8, u64>,
    /// Replies on their way: `(arrival, link, datagram)`.
    pending: Vec<(u64, u8, Vec<u8>)>,
    /// `(time, link, type)` of every datagram the uplink sent.
    sent: Vec<(u64, u8, PacketType)>,
    /// Per tick: video originals to count on links 3 and 9.
    video: (u64, u64),
}

impl Sim {
    fn new(standby_silent: bool) -> Self {
        Self::with_kinds(standby_silent, LinkKind::Wifi, LinkKind::Cellular)
    }

    fn with_kinds(standby_silent: bool, k3: LinkKind, k9: LinkKind) -> Self {
        let mut up = Uplink::new(SID, &[7u8; 32], 3, k3, ReliabilityConfig::default()).unwrap();
        up.set_pacing(PacingConfig::off());
        up.add_link(9, k9).unwrap();
        up.set_power(PowerConfig {
            standby_silent,
            ..PowerConfig::default()
        });
        let server = SessionKeys::derive(&[7u8; 32], SID, Role::Server);
        Self {
            up,
            sealer: server.sealer,
            opener: server.opener,
            t: S,
            up_links: vec![3, 9],
            delay: BTreeMap::from([(3, TICK), (9, TICK)]),
            pending: Vec::new(),
            sent: Vec::new(),
            video: (0, 0),
        }
    }

    fn deliver(&mut self, link: u8, body: Body<'_>, at: u64) {
        let mut d = server_datagram(&self.sealer, SID, body);
        self.up.on_datagram_on(Some(link), &mut d, at).unwrap();
    }

    /// One 10 ms tick: due replies, an audio frame every 20 ms, the
    /// ingest's probe requests on every link every 250 ms, and an answer
    /// after the link's delay to each probe request on a link that is up.
    fn tick(&mut self) {
        let t = self.t;
        let (due, later) = std::mem::take(&mut self.pending)
            .into_iter()
            .partition(|p| p.0 <= t);
        self.pending = later;
        for (_, link, mut d) in due {
            self.up.on_datagram_on(Some(link), &mut d, t).unwrap();
        }
        if t.is_multiple_of(250_000) {
            for link in [3, 9] {
                let p = Probe {
                    probe_id: 1 + (t / 1000) as u32,
                    is_reply: false,
                    send_ts: t,
                    echo_ts: 0,
                };
                self.deliver(link, Body::Probe(p), t);
            }
        }
        if t.is_multiple_of(20_000) {
            self.up
                .queue_frame(0, FrameType::Audio, t, vec![1; 100], t)
                .unwrap();
        }
        let (v3, v9) = self.video;
        self.up.video_originals += v3 + v9;
        for (slot, v) in [(0, v3), (1, v9)] {
            if let Some(l) = self.up.links[slot].as_mut() {
                l.stats.video_sent += v;
            }
        }
        let mut out = Vec::new();
        self.up.poll(t, &mut out).unwrap();
        out.extend(drain_now(&mut self.up, t));
        for o in &mut out {
            let (link, _, ty, _, pr) = peek(&mut self.opener, o);
            self.sent.push((t, link, ty));
            if let Some(p) = pr.filter(|p| !p.is_reply)
                && self.up_links.contains(&link)
            {
                let reply = protocol::reliability::probe_reply(&p, 5).unwrap();
                let d = server_datagram(&self.sealer, SID, Body::Probe(reply));
                self.pending.push((t + self.delay[&link], link, d));
            }
        }
        self.t += TICK;
    }

    fn run_us(&mut self, us: u64) {
        let end = self.t + us;
        while self.t < end {
            self.tick();
        }
    }

    fn count(&self, link: u8, ty: Option<PacketType>, from: u64) -> usize {
        self.sent
            .iter()
            .filter(|&&(t, l, k)| l == link && t >= from && ty.is_none_or(|ty| ty == k))
            .count()
    }

    /// Runs until dormant (at most `max_us`); returns the time it took.
    fn dormant_within(&mut self, max_us: u64) -> u64 {
        let start = self.t;
        while !self.up.standby_dormant() && self.t < start + max_us {
            self.tick();
        }
        assert!(self.up.standby_dormant(), "dormant within {max_us} us");
        self.t - start
    }

    fn dormant(&mut self) {
        self.dormant_within(12 * S);
    }

    fn set_primary_loss(&mut self, permille: u64) {
        let l = self.up.links[0].as_mut().unwrap();
        l.sent_w = 1000;
        l.lost_w = permille;
    }

    /// A short loss burst on the primary: wakes it.
    fn loss_wake(&mut self) {
        let wakes = self.up.standby_wakes();
        self.set_primary_loss(60);
        self.run_us(STANDBY_CHECK_US + TICK);
        self.set_primary_loss(0);
        assert_eq!(self.up.standby_wakes(), wakes + 1);
        assert!(!self.up.standby_dormant());
    }
}

#[test]
fn dormant_standby_sends_nothing_while_primary_is_healthy() {
    let mut s = Sim::new(true);
    // Dormant only after the primary was healthy for 10 s.
    assert!(s.dormant_within(12 * S) >= STANDBY_DORMANT_AFTER_US);
    assert_eq!(s.up.primary_link(s.t), 3);
    assert!(s.up.link_dormant(9) && !s.up.link_dormant(3));
    let from = s.t;
    s.run_us(5 * S);
    assert_eq!(s.count(9, None, from), 0, "nothing on the standby link");
    assert!(
        s.count(3, None, from) > 250,
        "audio and probes on the primary"
    );
    assert_eq!(s.up.standby_wakes(), 0);
    assert!(s.up.standby_dormant());
    // Not reported dead (it worked before), and the primary still alive
    // by its own probes.
    let mut ls = Vec::new();
    s.up.link_stats(s.t, &mut ls);
    assert!(ls.iter().all(|l| l.alive), "{ls:?}");
    assert!(s.up.link_alive(3, s.t));
    // Nothing waits on the silent link: no timer in the past.
    assert!(s.up.next_link_probe_us().unwrap() >= s.t - TICK);
}

#[test]
fn primary_death_moves_data_to_standby_within_the_link_timeout() {
    let mut s = Sim::new(true);
    s.dormant();
    s.run_us(S);
    // The primary stops answering, and the standby does not answer yet
    // either: the data must not wait for a standby round trip.
    s.up_links = vec![];
    let dead_at = s.t;
    let data_on_9 = |s: &Sim| {
        s.sent
            .iter()
            .find(|&&(t, l, ty)| t >= dead_at && l == 9 && ty == PacketType::Data)
            .map(|&(t, ..)| t)
    };
    while data_on_9(&s).is_none() && s.t < dead_at + S {
        s.tick();
    }
    let first_data = data_on_9(&s).expect("data on the standby link");
    // The last answered probe left up to one tick before `dead_at`.
    assert!(
        first_data - dead_at <= DEFAULT_LINK_TIMEOUT_US + STANDBY_CHECK_US + TICK,
        "failover took {} us",
        first_data - dead_at
    );
    assert_eq!(s.up.standby.trusted, 1);
    s.up_links = vec![9];
    s.run_us(1_500_000);
    assert_eq!(s.up.standby_wakes(), 1);
    assert!(!s.up.standby_dormant());
    // The standby answers: it carries the stream from then on.
    assert_eq!(s.up.primary_link(s.t), 9);
    assert!(s.up.link_alive(9, s.t) && !s.up.link_alive(3, s.t));
    assert_eq!(s.count(3, Some(PacketType::Data), s.t - 500_000), 0);
}

/// The woken standby answered before the primary died: alive by itself,
/// so the optimistic trust does not touch it.
#[test]
fn trust_does_not_fire_when_the_standby_answers_in_time() {
    let mut s = Sim::new(true);
    s.dormant();
    s.loss_wake();
    s.run_us(300_000);
    assert!(s.up.link_alive(9, s.t));
    s.up_links = vec![9];
    s.run_us(S);
    assert_eq!(s.up.standby.trusted, 0);
    assert_eq!(s.up.primary_link(s.t), 9);
    assert!(s.count(9, Some(PacketType::Data), s.t - 300_000) > 0);
}

/// A standby that never had a round trip is not trusted.
#[test]
fn never_answered_standby_is_not_trusted() {
    let mut s = Sim::new(true);
    s.up_links = vec![3];
    s.dormant();
    let mut ls = Vec::new();
    s.up.link_stats(s.t, &mut ls);
    assert!(!ls.iter().find(|l| l.link_id == 9).unwrap().alive);
    s.up_links = vec![];
    let dead_at = s.t;
    s.run_us(S);
    assert_eq!(s.up.standby_wakes(), 1);
    assert_eq!(s.up.standby.trusted, 0);
    assert_eq!(s.count(9, Some(PacketType::Data), dead_at), 0);
}

#[test]
fn loss_wakes_and_quick_wakes_back_off() {
    let mut s = Sim::new(true);
    s.dormant();
    let woke = s.t;
    s.loss_wake();
    s.run_us(500_000);
    // Woken: the standby probes every 100 ms and answers the ingest.
    let probes = s.count(9, Some(PacketType::Probe), woke);
    assert!((6..=10).contains(&probes), "{probes}");
    assert!(s.up.link_alive(9, s.t));
    // A wake right after going dormant: 20 s healthy next time, then 40 s.
    let t = s.dormant_within(25 * S);
    assert!(t >= 19 * S, "{t}");
    s.loss_wake();
    let t = s.dormant_within(45 * S);
    assert!(t >= 39 * S, "{t}");
    // A long dormant phase resets it to 10 s.
    s.run_us(STANDBY_BACKOFF_RESET_US);
    s.loss_wake();
    let t = s.dormant_within(12 * S);
    assert!(t >= 9 * S, "{t}");
    // Below the threshold: no wake.
    s.set_primary_loss(40);
    s.run_us(300_000);
    assert!(s.up.standby_dormant());
    assert_eq!(s.up.standby_wakes(), 3);
}

#[test]
fn rtt_spike_on_the_primary_wakes() {
    let mut s = Sim::new(true);
    s.dormant();
    // A long timeout: the late replies keep the primary alive, only the
    // RTT rule can wake.
    s.up.set_link_timeouts(2 * S, 3 * S);
    s.delay.insert(3, 400_000);
    s.run_us(600_000);
    assert_eq!(s.up.standby_wakes(), 1);
    assert_eq!(s.up.standby.trusted, 0);
    assert!(s.up.link_alive(3, s.t));
}

/// A cellular link with a lower RTT than the Wi-Fi link becomes the
/// primary: it is never the one that sends alone, and the Wi-Fi link keeps
/// probing.
#[test]
fn no_dormancy_on_a_cellular_primary() {
    let mut s = Sim::new(true);
    s.delay.insert(3, 40_000);
    s.delay.insert(9, 10_000);
    s.run_us(15 * S);
    assert_eq!(s.up.primary_link(s.t), 9);
    assert!(!s.up.standby_dormant());
    assert_eq!(s.up.standby_wakes(), 0);
    assert!(!s.up.link_dormant(3));
    let probes = s.count(3, Some(PacketType::Probe), s.t - 5 * S);
    assert!(probes >= 45, "{probes}");
    // A second cellular link next to the cellular primary: still none.
    let mut s = Sim::new(true);
    s.up.add_link(5, LinkKind::Cellular).unwrap();
    s.up_links.push(5);
    s.delay.extend([(3, 40_000), (9, 10_000), (5, 30_000)]);
    s.run_us(15 * S);
    assert_eq!(s.up.primary_link(s.t), 9);
    assert!(!s.up.standby_dormant());
    assert!(s.count(3, Some(PacketType::Probe), s.t - 5 * S) >= 45);
    // Two Wi-Fi links: nothing to silence.
    let mut s = Sim::with_kinds(true, LinkKind::Wifi, LinkKind::Wifi);
    s.run_us(15 * S);
    assert!(!s.up.standby_dormant());
}

/// The primary carried 90 % of the video: the stream needs the other link.
#[test]
fn no_dormancy_while_the_video_needs_both_links() {
    let mut s = Sim::new(true);
    s.video = (9, 1);
    s.run_us(25 * S);
    assert!(!s.up.standby_dormant());
    s.video = (10, 0);
    s.dormant_within(21 * S);
}

#[test]
fn no_dormancy_with_manual_shares_or_link_limits() {
    let mut s = Sim::new(true);
    s.up.set_link_limits(&[(9, 50)], WhenAlone::default());
    s.run_us(15 * S);
    assert!(!s.up.standby_dormant());
    let mut s = Sim::new(true);
    s.up.set_link_shares(&[(3, 100)]);
    s.run_us(15 * S);
    assert!(!s.up.standby_dormant());
    // Cleared: dormant again.
    s.up.set_link_shares(&[]);
    s.dormant();
}

#[test]
fn removing_a_link_while_dormant() {
    // The standby: one link left, nothing to silence.
    let mut s = Sim::new(true);
    s.dormant();
    assert!(s.up.remove_link(9));
    s.run_us(STANDBY_CHECK_US + TICK);
    assert!(!s.up.standby_dormant());
    assert_eq!(s.up.standby_wakes(), 0);
    assert!(s.count(3, Some(PacketType::Data), s.t - 50_000) > 0);
    // The primary: the standby wakes and takes over.
    let mut s = Sim::new(true);
    s.dormant();
    assert!(s.up.remove_link(3));
    assert!(!s.up.standby_dormant());
    assert_eq!(s.up.standby_wakes(), 1);
    s.run_us(500_000);
    assert_eq!(s.up.primary_link(s.t), 9);
    assert!(s.count(9, Some(PacketType::Data), s.t - 200_000) > 0);
}

#[test]
fn switch_off_keeps_probing_every_link() {
    let mut s = Sim::new(false);
    s.run_us(16 * S);
    assert!(!s.up.standby_dormant());
    assert_eq!(s.up.standby_wakes(), 0);
    assert!(!s.up.link_dormant(9));
    let probes = s.count(9, Some(PacketType::Probe), s.t - 5 * S);
    // 10 own probes a second plus the replies to the ingest's 4.
    assert!((65..=75).contains(&probes), "{probes}");
    assert!(s.up.standby_next_us().is_none());
}
