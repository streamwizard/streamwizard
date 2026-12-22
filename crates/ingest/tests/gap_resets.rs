//! SWIRL-453: a phone whose seqs keep jumping past the gap tracker (each
//! jump a reset) is ended as `failed`; a few resets are tolerated.
//! SWIRL-503: a session takes at most 8 links; packets on a further link id
//! are dropped. Both use the raw phone below.

mod common;

use std::time::{Duration, Instant};

use common::*;
use protocol::{
    Body, ClientVersion, FrameInfo, FrameType, LinkHello, LinkKind, MAX_DATAGRAM, Packet, Role,
    Sealer, SessionKeys, fragment_with_size,
};
use tokio::net::UdpSocket;
use wiremock::MockServer;

struct Phone {
    sealer: Sealer,
    socket: UdpSocket,
    to: std::net::SocketAddr,
    sid: u64,
    epoch: Instant,
    /// The link id of the packets sent.
    link: u8,
}

impl Phone {
    fn now_us(&self) -> u64 {
        1_000_000 + self.epoch.elapsed().as_micros() as u64
    }

    async fn send(&mut self, body: Body<'_>) {
        let packet = Packet {
            link_id: self.link,
            session_id: self.sid,
            tx_counter: 0,
            body,
        };
        let mut buf = vec![0u8; MAX_DATAGRAM];
        let n = self.sealer.seal(&packet, &mut buf).unwrap().len;
        self.socket.send_to(&buf[..n], self.to).await.unwrap();
    }

    async fn hello(&mut self) {
        let hello = LinkHello {
            link_kind: LinkKind::Wifi,
            client_version: ClientVersion {
                major: 0,
                minor: 1,
                patch: 0,
            },
            send_ts: self.now_us(),
            first_seq: 0,
        };
        self.send(Body::LinkHello(hello)).await;
    }

    /// One single-fragment frame with seq `seq`.
    async fn frame(&mut self, frame_seq: u32, seq: u32) {
        let info = FrameInfo {
            pts_offset: 0,
            feed_id: 0,
            frame_seq,
            capture_ts: self.now_us(),
            frame_type: FrameType::Audio,
            priority: 0,
        };
        let mut next = seq;
        for p in fragment_with_size(info, &[7u8; 100], &mut next, 1000).unwrap() {
            self.send(Body::Data(p)).await;
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repeated_gap_resets_end_the_session() {
    let mock = MockServer::start().await;
    let id = session_id(0x453);
    let key = secret(0x53);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("gap-resets", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.idle_timeout = Duration::from_secs(30);
    })
    .await;
    let keys = SessionKeys::derive(&key, id.get(), Role::Phone);
    let mut phone = Phone {
        sealer: keys.sealer,
        socket: UdpSocket::bind("127.0.0.1:0").await.unwrap(),
        to: ingest.addr,
        sid: id.get(),
        epoch: Instant::now(),
        link: 0,
    };
    phone.hello().await;
    assert!(
        wait_for(Duration::from_secs(5), || ingest.snap().sessions_started
            == 1)
        .await,
        "session up"
    );
    // The first hello only started the lookup.
    phone.hello().await;

    // Seq 0, then jumps past the 32768-seq window: each one a reset.
    let mut seq = 0u32;
    phone.frame(0, seq).await;
    let mut jump = async |phone: &mut Phone, frame: u32| {
        seq = seq.wrapping_add(40_000);
        phone.frame(frame, seq).await;
        tokio::time::sleep(Duration::from_millis(5)).await;
    };
    // A few resets (a real phone after a very long outage) are tolerated.
    for f in 1..=4 {
        jump(&mut phone, f).await;
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    let s = ingest.snap();
    assert_eq!(s.sessions_failed, 0, "{s:?}");
    for f in 5..=12 {
        jump(&mut phone, f).await;
    }
    assert!(
        wait_for(Duration::from_secs(3), || ingest.snap().sessions_failed
            == 1)
        .await,
        "session ended as failed: {:?}",
        ingest.snap()
    );
    let s = ingest.stop().await;
    assert_eq!(s.sessions_started, 1, "{s:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_ninth_link_is_ignored() {
    let mock = MockServer::start().await;
    let id = session_id(0x503);
    let key = secret(0x03);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("link-cap", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
    })
    .await;
    let keys = SessionKeys::derive(&key, id.get(), Role::Phone);
    let mut phone = Phone {
        sealer: keys.sealer,
        socket: UdpSocket::bind("127.0.0.1:0").await.unwrap(),
        to: ingest.addr,
        sid: id.get(),
        epoch: Instant::now(),
        link: 0,
    };
    phone.hello().await;
    assert!(
        wait_for(Duration::from_secs(5), || ingest.snap().sessions_started
            == 1)
        .await,
        "session up"
    );
    // Eight links (the first hello only started the lookup).
    for link in 0..8 {
        phone.link = link;
        phone.hello().await;
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    let before = ingest.snap().ignored;
    // A ninth link id: dropped each time, never added.
    phone.link = 8;
    phone.hello().await;
    phone.frame(0, 0).await;
    assert!(
        wait_for(Duration::from_secs(2), || ingest.snap().ignored
            == before + 2)
        .await,
        "{:?}",
        ingest.snap()
    );
    // A known link still counts.
    phone.link = 3;
    phone.frame(1, 1).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let s = ingest.stop().await;
    assert_eq!(s.ignored, before + 2, "{s:?}");
    assert_eq!(s.sessions_failed, 0, "{s:?}");
}
