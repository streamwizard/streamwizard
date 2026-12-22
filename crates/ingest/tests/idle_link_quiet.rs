//! SWIRL-477 spike: `SWL_IDLE_LINK_QUIET_MS` (`ServerConfig::idle_link_quiet`).
//! A phone with two links keeps link 0 busy and falls silent on link 1 (the
//! phone's silent standby). With the switch, link 1 gets no probes once it
//! was silent for the quiet time and gets them again after its next
//! packet; without it, the ingest probes it on. Real localhost UDP against
//! a wiremock rest-api, about 4 s each.

mod common;

use std::net::SocketAddr;
use std::time::{Duration, Instant};

use common::*;
use ingest::session::SessionId;
use protocol::{
    Body, ClientVersion, LinkHello, LinkKind, MAX_DATAGRAM, Packet, Probe, Role, SessionKeys,
};
use tokio::net::UdpSocket;
use wiremock::MockServer;

struct TwoLinkPhone {
    keys: SessionKeys,
    sockets: [UdpSocket; 2],
    to: SocketAddr,
    epoch: Instant,
    next_probe: u32,
    /// Arrival time of every authentic datagram on link 1's socket.
    on_link1: Vec<Instant>,
}

impl TwoLinkPhone {
    async fn new(to: SocketAddr, id: SessionId, secret: [u8; 32]) -> Self {
        Self {
            keys: SessionKeys::derive(&secret, id.get(), Role::Phone),
            sockets: [
                UdpSocket::bind("127.0.0.1:0").await.unwrap(),
                UdpSocket::bind("127.0.0.1:0").await.unwrap(),
            ],
            to,
            epoch: Instant::now(),
            next_probe: 0,
            on_link1: Vec::new(),
        }
    }

    async fn send(&mut self, link: u8, body: Body<'_>) {
        let packet = Packet {
            link_id: link,
            session_id: self.keys.sealer.session_id(),
            tx_counter: 0,
            body,
        };
        let mut buf = vec![0u8; MAX_DATAGRAM];
        let n = self.keys.sealer.seal(&packet, &mut buf).unwrap().len;
        self.sockets[usize::from(link)]
            .send_to(&buf[..n], self.to)
            .await
            .unwrap();
    }

    async fn hello(&mut self, link: u8) {
        let send_ts = self.epoch.elapsed().as_micros() as u64;
        let link_kind = [LinkKind::Wifi, LinkKind::Cellular][usize::from(link)];
        self.send(
            link,
            Body::LinkHello(LinkHello {
                link_kind,
                client_version: ClientVersion {
                    major: 0,
                    minor: 1,
                    patch: 0,
                },
                send_ts,
                first_seq: 0,
            }),
        )
        .await;
    }

    async fn probe(&mut self, link: u8) {
        let send_ts = self.epoch.elapsed().as_micros() as u64;
        self.next_probe += 1;
        self.send(
            link,
            Body::Probe(Probe {
                probe_id: self.next_probe,
                is_reply: false,
                send_ts,
                echo_ts: 0,
            }),
        )
        .await;
    }

    /// For `dur`: a probe on link 0 every 50 ms (keeps it the busy reply
    /// link), recording what arrives on link 1.
    async fn run(&mut self, dur: Duration) {
        let end = Instant::now() + dur;
        let mut buf = vec![0u8; 2048];
        while Instant::now() < end {
            self.probe(0).await;
            // Drain link 0 (the replies).
            while let Ok(Ok(_)) =
                tokio::time::timeout(Duration::ZERO, self.sockets[0].recv_from(&mut buf)).await
            {
            }
            let tick = Instant::now() + Duration::from_millis(50);
            while let Ok(Ok((len, _))) =
                tokio::time::timeout_at(tick.into(), self.sockets[1].recv_from(&mut buf)).await
            {
                if self.keys.opener.open(&mut buf[..len]).is_ok() {
                    self.on_link1.push(Instant::now());
                }
            }
        }
    }

    fn on_link1_between(&self, from: Instant, to: Instant) -> usize {
        self.on_link1
            .iter()
            .filter(|&&t| t >= from && t < to)
            .count()
    }
}

/// Link 1 silent from its hello on: `(datagrams on it within 0.2..0.9 s,
/// within 1.4..3 s, within 0.4 s after one more packet on it)`.
async fn silent_link(quiet_ms: Option<u64>) -> (usize, usize, usize) {
    let mock = MockServer::start().await;
    let (id, key) = (session_id(477), secret(177));
    mock_session(&mock, id, &key, in_a_day()).await;
    let name = format!("idle-link-quiet-{}", quiet_ms.unwrap_or(0));
    let ingest = TestIngest::start(&name, &mock, |c| {
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
        if let Some(ms) = quiet_ms {
            c.idle_link_quiet = Duration::from_millis(ms);
        }
    })
    .await;
    let mut phone = TwoLinkPhone::new(ingest.addr, id, key).await;
    phone.hello(0).await;
    phone.run(Duration::from_millis(300)).await;
    phone.hello(1).await;
    let silent_at = Instant::now();
    let ms = |n: u64| silent_at + Duration::from_millis(n);
    phone.run(Duration::from_millis(3_000)).await;
    let back_at = Instant::now();
    phone.probe(1).await;
    phone.run(Duration::from_millis(400)).await;
    ingest.stop().await;
    let r = (
        phone.on_link1_between(ms(200), ms(900)),
        phone.on_link1_between(ms(1_400), ms(3_000)),
        phone.on_link1_between(back_at, back_at + Duration::from_millis(400)),
    );
    eprintln!("quiet {quiet_ms:?}: on link 1 {r:?}");
    r
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn idle_link_gets_no_probes_after_the_quiet_time_and_resumes() {
    let (before, quiet, back) = silent_link(Some(1_000)).await;
    assert!(before >= 2, "probed before the quiet time: {before}");
    assert_eq!(quiet, 0, "no probes while quiet");
    // The reply to its probe, then the ingest's probes again.
    assert!(back >= 2, "probed again after a packet: {back}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_the_switch_a_silent_link_is_probed_on() {
    let (before, silent, _) = silent_link(None).await;
    assert!(before >= 2, "{before}");
    // Every 250 ms, dead or not.
    assert!(silent >= 5, "probed while silent: {silent}");
}
