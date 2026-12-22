//! Region ping echo (SWIRL-314, §4.4): answered before any session work,
//! never larger than the request, limited per source and per node.

use super::*;
use protocol::{ECHO_LEN, ECHO_REPLY_MAGIC, ECHO_REQUEST_MAGIC};

fn request(nonce: u64) -> Vec<u8> {
    let mut r = ECHO_REQUEST_MAGIC.to_vec();
    r.extend_from_slice(&nonce.to_be_bytes());
    r
}

/// A client socket on loopback (the reply goes to it).
async fn client() -> (UdpSocket, SocketAddr) {
    let s = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let addr = s.local_addr().unwrap();
    (s, addr)
}

/// The replies `s` gets until none comes for 200 ms.
async fn replies(s: &UdpSocket) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut buf = [0u8; 2048];
    while let Ok(Ok(n)) = tokio::time::timeout(Duration::from_millis(200), s.recv(&mut buf)).await {
        out.push(buf[..n].to_vec());
    }
    out
}

async fn ready(d: &Dispatcher) {
    d.socket.writable().await.unwrap();
}

#[tokio::test]
async fn echo_reply_is_no_larger_and_touches_no_session_state() {
    let (mut d, _rx) = dispatcher(5).await;
    ready(&d).await;
    let (c, addr) = client().await;
    let req = request(0x0102_0304_0506_0708);
    d.on_datagram(&req, addr);
    let got = replies(&c).await;
    assert_eq!(got.len(), 1);
    assert!(got[0].len() <= req.len());
    assert_eq!(got[0].len(), ECHO_LEN);
    assert_eq!(&got[0][..8], &ECHO_REPLY_MAGIC);
    assert_eq!(&got[0][8..], &req[8..]);
    let s = d.stats.snapshot();
    assert_eq!((s.datagrams_in, s.echo_replies, s.echo_dropped), (1, 1, 0));
    assert_eq!((s.malformed, s.unknown_session, s.rate_limited), (0, 0, 0));
    assert_eq!((s.lookups, s.lookups_budget_dropped), (0, 0));
    assert!(d.table.is_empty());
    // The invalid-packet budget is untouched: 5 tokens left.
    let tokens = (0..5)
        .take_while(|_| {
            let ok = lock(&d.limiter).allows(addr.ip(), Instant::now());
            lock(&d.limiter).charge(addr.ip(), Instant::now());
            ok
        })
        .count();
    assert_eq!(tokens, 5);
}

#[tokio::test]
async fn near_misses_are_malformed_and_unanswered() {
    let (mut d, _rx) = dispatcher(10).await;
    ready(&d).await;
    let (c, addr) = client().await;
    let req = request(7);
    let mut long = req.clone();
    long.push(0);
    let mut reply = ECHO_REPLY_MAGIC.to_vec();
    reply.extend_from_slice(&[0; 8]);
    for bad in [&req[..15], &long[..], &reply[..], &[0xFF][..]] {
        d.on_datagram(bad, addr);
    }
    assert!(replies(&c).await.is_empty());
    let s = d.stats.snapshot();
    assert_eq!((s.echo_replies, s.echo_dropped, s.malformed), (0, 0, 4));
}

#[tokio::test]
async fn echo_rate_limit_per_source_then_node() {
    let (mut d, _rx) = dispatcher(5).await;
    let no_refill = |burst| RateLimit {
        burst,
        per_second: 0.0,
    };
    d.echo = EchoLimiter::new(
        EchoLimits {
            per_source: no_refill(3),
            node: no_refill(4),
        },
        16,
        Instant::now(),
    );
    ready(&d).await;
    let (a, a_addr) = client().await;
    let (b, b_addr) = client().await;
    // Both clients are 127.0.0.1: one source. Another loopback address is
    // another source.
    let other = UdpSocket::bind("127.0.0.2:0").await.unwrap();
    let other_addr = other.local_addr().unwrap();
    for n in 0..5 {
        d.on_datagram(&request(n), a_addr);
    }
    d.on_datagram(&request(9), b_addr);
    for n in 0..3 {
        d.on_datagram(&request(n), other_addr);
    }
    // Source 127.0.0.1: 3 of 6. Source 127.0.0.2: the node's last token.
    assert_eq!(replies(&a).await.len(), 3);
    assert!(replies(&b).await.is_empty());
    assert_eq!(replies(&other).await.len(), 1);
    let s = d.stats.snapshot();
    assert_eq!((s.echo_replies, s.echo_dropped), (4, 5));
    // A limited echo still costs nothing else.
    assert_eq!((s.malformed, s.rate_limited, s.lookups), (0, 0, 0));
}
