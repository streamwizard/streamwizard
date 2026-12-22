//! SWIRL-281: a `DATA` lost on the way is rebuilt from a `FEC_REPAIR`
//! through the ingest's real receive path (localhost UDP, a test phone
//! that seals its own packets). The ingest NACKs nothing for it.

mod common;

use std::time::{Duration, Instant};

use common::*;
use protocol::{
    Body, ClientVersion, FEC_FRAGMENT_PAYLOAD, FrameInfo, FrameType, LinkHello, LinkKind,
    MAX_DATAGRAM, Packet, Role, Sealer, SessionKeys, fec_encode, fragment_with_size,
};
use tokio::net::UdpSocket;
use wiremock::MockServer;

struct Phone {
    sealer: Sealer,
    socket: UdpSocket,
    to: std::net::SocketAddr,
    sid: u64,
    epoch: Instant,
}

impl Phone {
    fn now_us(&self) -> u64 {
        1_000_000 + self.epoch.elapsed().as_micros() as u64
    }

    async fn send(&mut self, body: Body<'_>) {
        let packet = Packet {
            link_id: 0,
            session_id: self.sid,
            tx_counter: 0,
            body,
        };
        let mut buf = vec![0u8; MAX_DATAGRAM];
        let n = self.sealer.seal(&packet, &mut buf).unwrap().len;
        self.socket.send_to(&buf[..n], self.to).await.unwrap();
    }

    /// One video frame of `k` protected fragments; fragment `lose` is not
    /// sent; then its repair (m = 1).
    async fn frame(&mut self, frame_seq: u32, k: usize, seq: &mut u32, lose: Option<usize>) {
        let data: Vec<u8> = (0..k * FEC_FRAGMENT_PAYLOAD).map(|i| i as u8).collect();
        let info = FrameInfo {
            pts_offset: 0,
            feed_id: 0,
            frame_seq,
            capture_ts: self.now_us(),
            frame_type: FrameType::VideoDelta,
            priority: 0,
        };
        let first_seq = *seq;
        let mut bodies = Vec::new();
        for (i, p) in fragment_with_size(info, &data, seq, FEC_FRAGMENT_PAYLOAD)
            .unwrap()
            .enumerate()
        {
            let mut b = vec![0u8; MAX_DATAGRAM];
            let n = Body::Data(p).encode(&mut b).unwrap();
            b.truncate(n);
            bodies.push(b);
            if Some(i) != lose {
                self.send(Body::Data(p)).await;
            }
        }
        let refs: Vec<&[u8]> = bodies.iter().map(Vec::as_slice).collect();
        let block = fec_encode(first_seq, &refs, 1).unwrap();
        for r in block.repairs() {
            self.send(Body::FecRepair(r)).await;
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lost_data_is_rebuilt_from_a_repair() {
    let mock = MockServer::start().await;
    let id = session_id(281);
    let key = secret(81);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("fec-rebuild", &mock, |c| c.trace_dir = None).await;
    let mut phone = Phone {
        sealer: SessionKeys::derive(&key, id.get(), Role::Phone).sealer,
        socket: UdpSocket::bind("127.0.0.1:0").await.unwrap(),
        to: ingest.addr,
        sid: id.get(),
        epoch: Instant::now(),
    };
    let hello = LinkHello {
        link_kind: LinkKind::Wifi,
        client_version: ClientVersion {
            major: 0,
            minor: 1,
            patch: 0,
        },
        send_ts: phone.now_us(),
        first_seq: 0,
    };
    phone.send(Body::LinkHello(hello)).await;
    assert!(
        wait_for(Duration::from_secs(5), || ingest.snap().sessions_started
            == 1)
        .await,
        "session up"
    );
    let mut seq = 0;
    // The first repair turns the ingest's FEC buffer on (5 s rule);
    // the second frame loses a fragment and gets it back from its repair.
    phone.frame(0, 2, &mut seq, None).await;
    tokio::time::sleep(Duration::from_millis(20)).await;
    phone.frame(1, 3, &mut seq, Some(1)).await;
    assert!(
        wait_for(Duration::from_secs(5), || ingest.snap().fec_rebuilt == 1).await,
        "rebuilt: {:?}",
        ingest.snap()
    );
    let s = ingest.stop().await;
    assert_eq!(s.fec_repairs, 2);
    assert_eq!(s.frames_lost, 0);
}
