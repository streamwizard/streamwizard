//! SWIRL-509: a link's address moves only after a path check. A phone
//! that seals its own packets on link 0 from several local sockets plays
//! the real phone and someone replaying its datagrams from elsewhere.

use std::net::SocketAddr;

use protocol::{Body, MAX_DATAGRAM, Opener, Packet, Probe, Role, Sealer, SessionKeys};

use super::*;

/// The ingest's path check ids on link 0 (`live/rebind.rs`).
fn is_challenge(id: u32) -> bool {
    id & 0xFFF0_0000 == 0x00F0_0000
}

struct Phone {
    /// The link the next packets go on.
    link: u8,
    to: SocketAddr,
    session_id: u64,
    sealer: Sealer,
    opener: Opener,
}

/// What a socket got from the ingest.
#[derive(Debug, Default)]
struct Got {
    /// Ids of the ingest's `PROBE` requests that are path checks.
    challenges: Vec<u32>,
    /// Ids of replies to the phone's own probes.
    replies: Vec<u32>,
}

impl Phone {
    async fn send(&mut self, socket: &UdpSocket, body: Body<'_>) {
        let packet = Packet {
            link_id: self.link,
            session_id: self.session_id,
            tx_counter: 0,
            body,
        };
        let mut buf = [0u8; MAX_DATAGRAM];
        let len = self.sealer.seal(&packet, &mut buf).unwrap().len;
        socket.send_to(&buf[..len], self.to).await.unwrap();
    }

    async fn probe(&mut self, socket: &UdpSocket, probe_id: u32) {
        let p = Probe {
            probe_id,
            is_reply: false,
            send_ts: 1,
            echo_ts: 0,
        };
        self.send(socket, Body::Probe(p)).await;
    }

    /// Answers the ingest's challenge `probe_id` from `socket`.
    async fn answer(&mut self, socket: &UdpSocket, probe_id: u32) {
        let p = Probe {
            probe_id,
            is_reply: true,
            send_ts: 1,
            echo_ts: 1,
        };
        self.send(socket, Body::Probe(p)).await;
    }

    /// Authentic datagrams on `socket` for `wait`.
    async fn recv(&mut self, socket: &UdpSocket, wait: Duration) -> Got {
        let end = Instant::now() + wait;
        let mut got = Got::default();
        let mut buf = vec![0u8; 2048];
        loop {
            let left = end.saturating_duration_since(Instant::now());
            let Ok(Ok((n, _))) = tokio::time::timeout(left, socket.recv_from(&mut buf)).await
            else {
                return got;
            };
            let Ok(p) = self.opener.open(&mut buf[..n]) else {
                continue;
            };
            match p.body {
                Body::Probe(pr) if pr.is_reply => got.replies.push(pr.probe_id),
                Body::Probe(pr) if is_challenge(pr.probe_id) => got.challenges.push(pr.probe_id),
                _ => {}
            }
        }
    }
}

const WAIT: Duration = Duration::from_millis(150);

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn link_moves_only_after_the_path_check() {
    let mock = MockServer::start().await;
    let (id, key) = (session_id(509_001), secret(59));
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("path_check", &mock, |c| {
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
        c.trace_dir = None;
    })
    .await;
    let keys = SessionKeys::derive(&key, id.get(), Role::Phone);
    let mut phone = Phone {
        link: 0,
        to: ingest.addr,
        session_id: id.get(),
        sealer: keys.sealer,
        opener: keys.opener,
    };
    let old = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let new = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let other = UdpSocket::bind("127.0.0.1:0").await.unwrap();

    // The first address is the link's at once (probes until the session
    // is looked up).
    let end = Instant::now() + Duration::from_secs(5);
    loop {
        assert!(Instant::now() < end, "no session");
        phone.probe(&old, 1).await;
        let got = phone.recv(&old, Duration::from_millis(100)).await;
        assert!(got.challenges.is_empty(), "{got:?}");
        if !got.replies.is_empty() {
            break;
        }
    }
    // Late replies of the handshake.
    phone.recv(&old, WAIT).await;

    // A newer packet from another address: challenged there. Answered at
    // once from a third address (within the check's 200 ms, so that one
    // does not replace the candidate): no move.
    phone.probe(&new, 2).await;
    let at_new = phone.recv(&new, Duration::from_millis(30)).await;
    assert_eq!(at_new.challenges.len(), 1, "{at_new:?}");
    let challenge = at_new.challenges[0];
    phone.answer(&other, challenge).await;
    phone.probe(&new, 3).await;
    // Sends stay on the old address.
    assert_eq!(phone.recv(&old, WAIT).await.replies, vec![2, 3]);
    let at_new = phone.recv(&new, WAIT).await;
    assert!(at_new.replies.is_empty(), "{at_new:?}");
    assert!(phone.recv(&other, WAIT).await.replies.is_empty());

    // Answered from the candidate (late: its own packet sends the challenge
    // again, same id): the link moves there.
    phone.answer(&new, challenge).await;
    phone.probe(&new, 4).await;
    assert_eq!(phone.recv(&new, WAIT).await.replies, vec![4]);
    assert!(phone.recv(&old, WAIT).await.replies.is_empty());

    // A newer packet from the old address is challenged; a newer packet
    // from the current one drops that candidate, so its reply moves
    // nothing.
    phone.probe(&old, 5).await;
    let again = phone.recv(&old, WAIT).await;
    assert_eq!(again.challenges.len(), 1, "{again:?}");
    phone.probe(&new, 6).await;
    assert_eq!(phone.recv(&new, WAIT).await.replies, vec![5, 6]);
    phone.answer(&old, again.challenges[0]).await;
    phone.probe(&new, 7).await;
    assert_eq!(phone.recv(&new, WAIT).await.replies, vec![7]);
    // The answer's own packet started a new check (new id), dropped by 7.
    let fresh = phone.recv(&old, WAIT).await;
    assert!(fresh.replies.is_empty(), "{fresh:?}");
    assert_eq!(fresh.challenges.len(), 1, "{fresh:?}");
    assert_ne!(fresh.challenges, again.challenges);

    // No reply within max(2 × SRTT, 200 ms): the next packet from the
    // candidate gets a new challenge, not before.
    phone.probe(&old, 8).await;
    let first = phone.recv(&old, Duration::from_millis(50)).await;
    assert_eq!(first.challenges.len(), 1, "{first:?}");
    phone.probe(&old, 9).await;
    let early = phone.recv(&old, Duration::from_millis(50)).await;
    assert!(early.challenges.is_empty(), "{early:?}");
    tokio::time::sleep(Duration::from_millis(250)).await;
    phone.probe(&old, 10).await;
    let late = phone.recv(&old, WAIT).await;
    assert_eq!(late.challenges, first.challenges, "sent again, same id");
    // Its probes' replies still went to the current address.
    assert_eq!(phone.recv(&new, WAIT).await.replies, vec![8, 9, 10]);

    // Link 0's challenge answered on link 1, from the candidate address
    // (link 1's own): it is not link 0's reply, so link 0 stays.
    phone.link = 1;
    phone.probe(&other, 11).await;
    assert_eq!(phone.recv(&other, WAIT).await.replies, vec![11]);
    tokio::time::sleep(Duration::from_millis(250)).await;
    phone.link = 0;
    phone.probe(&other, 12).await;
    let cross = phone.recv(&other, WAIT).await;
    assert_eq!(cross.challenges.len(), 1, "{cross:?}");
    phone.link = 1;
    phone.answer(&other, cross.challenges[0]).await;
    phone.link = 0;
    phone.probe(&new, 13).await;
    assert_eq!(phone.recv(&new, WAIT).await.replies, vec![12, 13]);

    let s = ingest.stop().await;
    assert_eq!(s.link_rebinds, 1, "one move: {s:?}");
}
