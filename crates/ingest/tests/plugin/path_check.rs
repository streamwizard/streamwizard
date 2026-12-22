//! SWIRL-509: the plugin connection's peer moves only after a path check.
//! The client's packets go out from several local sockets: its own, and
//! others playing someone who replays them from elsewhere.

use super::*;

/// The `PROBE`s a socket got from the ingest: `(id, is_reply)`.
async fn probes(client: &mut Client, socket: &UdpSocket, wait: Duration) -> Vec<(u32, bool)> {
    let end = Instant::now() + wait;
    let mut got = Vec::new();
    let mut buf = vec![0u8; 2048];
    loop {
        let left = end.saturating_duration_since(Instant::now());
        let Ok(Ok((n, _))) = tokio::time::timeout(left, socket.recv_from(&mut buf)).await else {
            return got;
        };
        if let Ok(p) = client.opener.open(&mut buf[..n])
            && let Body::Probe(pr) = p.body
        {
            got.push((pr.probe_id, pr.is_reply));
        }
    }
}

/// Seals `body` with the client's keys and sends it from `socket`.
async fn send_from(client: &mut Client, socket: &UdpSocket, body: Body<'_>) {
    let packet = Packet {
        link_id: 0,
        session_id: client.id,
        tx_counter: 0,
        body,
    };
    let mut buf = [0u8; MAX_DATAGRAM];
    let len = client.sealer.seal(&packet, &mut buf).unwrap().len;
    socket.send_to(&buf[..len], client.to).await.unwrap();
}

/// A heartbeat `PROBE` request with `0x8000_0000 | n`.
async fn heartbeat(client: &mut Client, socket: &UdpSocket, n: u32) {
    let p = Probe {
        probe_id: 0x8000_0000 | n,
        is_reply: false,
        send_ts: 1,
        echo_ts: 0,
    };
    send_from(client, socket, Body::Probe(p)).await;
}

async fn answer(client: &mut Client, socket: &UdpSocket, probe_id: u32) {
    let p = Probe {
        probe_id,
        is_reply: true,
        send_ts: 1,
        echo_ts: 1,
    };
    send_from(client, socket, Body::Probe(p)).await;
}

/// Heartbeat reply ids in `got`.
fn replies(got: &[(u32, bool)]) -> Vec<u32> {
    got.iter()
        .filter(|p| p.1)
        .map(|p| p.0 & !0x8000_0000)
        .collect()
}

/// Ingest `PROBE` requests in `got` (the path checks: no media flows, so
/// the `Sender` sends no RTT probes).
fn challenges(got: &[(u32, bool)]) -> Vec<u32> {
    got.iter().filter(|p| !p.1).map(|p| p.0).collect()
}

const WAIT: Duration = Duration::from_millis(150);

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn plugin_peer_moves_only_after_the_path_check() {
    let mock = MockServer::start().await;
    let pid = plugin_id(509);
    let psecret = secret(95);
    let file = dev_sessions("plugin-path-check-sessions", pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start("plugin-path-check", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
    })
    .await;
    let mut client = Client::new(
        ingest.plugin_addr.unwrap(),
        pid,
        &psecret,
        Role::PluginClient,
    )
    .await;
    // The first address is the peer at once.
    client.apply(&set(1, &[(0, "out-1")])).await;
    let old = std::mem::replace(
        &mut client.socket,
        UdpSocket::bind("127.0.0.1:0").await.unwrap(),
    );
    probes(&mut client, &old, WAIT).await;
    let new = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let other = UdpSocket::bind("127.0.0.1:0").await.unwrap();

    // A newer packet from another address: challenged there, answered at
    // once from a third address: no move, replies stay on the old one.
    heartbeat(&mut client, &new, 1).await;
    let got = probes(&mut client, &new, Duration::from_millis(30)).await;
    assert_eq!(replies(&got), Vec::<u32>::new(), "{got:?}");
    let challenge = challenges(&got);
    assert_eq!(challenge.len(), 1, "{got:?}");
    assert_ne!(challenge[0] & 0x8000_0000, 0, "above the prober's ids");
    answer(&mut client, &other, challenge[0]).await;
    heartbeat(&mut client, &new, 2).await;
    assert_eq!(replies(&probes(&mut client, &old, WAIT).await), [1, 2]);
    assert!(replies(&probes(&mut client, &new, WAIT).await).is_empty());
    assert!(probes(&mut client, &other, WAIT).await.is_empty());

    // Answered from the candidate (late, so its own packet sends the
    // challenge again with the same id): the peer moves.
    answer(&mut client, &new, challenge[0]).await;
    heartbeat(&mut client, &new, 3).await;
    assert_eq!(replies(&probes(&mut client, &new, WAIT).await), [3]);
    assert!(replies(&probes(&mut client, &old, WAIT).await).is_empty());

    // A newer packet from the current address drops the candidate: its
    // challenge answered later moves nothing.
    heartbeat(&mut client, &old, 4).await;
    let got = probes(&mut client, &old, WAIT).await;
    assert_eq!(challenges(&got).len(), 1, "{got:?}");
    heartbeat(&mut client, &new, 5).await;
    answer(&mut client, &old, challenges(&got)[0]).await;
    heartbeat(&mut client, &new, 6).await;
    assert_eq!(replies(&probes(&mut client, &new, WAIT).await), [4, 5, 6]);

    // No reply within max(2 × SRTT, 200 ms): the next packet from the
    // candidate sends the challenge again, not before.
    probes(&mut client, &old, WAIT).await;
    heartbeat(&mut client, &old, 7).await;
    let first = challenges(&probes(&mut client, &old, Duration::from_millis(50)).await);
    assert_eq!(first.len(), 1);
    heartbeat(&mut client, &old, 8).await;
    assert!(challenges(&probes(&mut client, &old, Duration::from_millis(50)).await).is_empty());
    tokio::time::sleep(Duration::from_millis(250)).await;
    heartbeat(&mut client, &old, 9).await;
    assert_eq!(
        challenges(&probes(&mut client, &old, WAIT).await),
        first,
        "sent again, same id"
    );
    assert_eq!(replies(&probes(&mut client, &new, WAIT).await), [7, 8, 9]);
    ingest.stop().await;
}
