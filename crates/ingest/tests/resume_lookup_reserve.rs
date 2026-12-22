//! SWIRL-261: new-id lookups get at most `max_new_lookups` of the
//! `max_pending_lookups` slots, so a parked session's resume is never
//! starved while rest-api answers new ids slowly.
//!
//! rest-api is a wiremock stand-in: the phone's session gets 200 at once,
//! every other id a 404 only after [`SLOW`], so new-id lookups stay in
//! flight. Real localhost UDP: the phone on 127.0.0.1, the new ids from
//! 127.0.0.30..32 (within the lookup budget: 4 in flight per address).

mod common;

use std::time::Duration;

use common::*;
use protocol::{ClearHeader, PacketType};
use tokio::net::UdpSocket;
use wiremock::matchers::{method, path_regex};
use wiremock::{Mock, MockServer, ResponseTemplate};

const SLOW: Duration = Duration::from_secs(10);
const MAX_PENDING: usize = 8;
const MAX_NEW: usize = 6;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn parked_session_resumes_while_new_id_lookups_hang() {
    let mock = MockServer::start().await;
    let (id, key) = (session_id(2611), secret(61));
    mock_session(&mock, id, &key, in_a_day()).await;
    // Every other id: a slow 404 (mounted later, lower priority).
    Mock::given(method("GET"))
        .and(path_regex(r"^/api/ingest-nodes/live-sessions/[^/]+$"))
        .respond_with(ResponseTemplate::new(404).set_delay(SLOW))
        .with_priority(10)
        .mount(&mock)
        .await;
    let ingest = TestIngest::start("swirl261-reserve", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
        c.idle_timeout = Duration::from_millis(500);
        c.max_pending_lookups = MAX_PENDING;
        c.max_new_lookups = MAX_NEW;
    })
    .await;
    let stats = ingest.stats.clone();

    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(3)).await, "session up");
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().sessions_parked
            == 1)
        .await,
        "{:?}",
        stats.snapshot()
    );
    phone.recv_authentic(Duration::from_millis(100)).await;

    // As many new ids as there are lookup slots, from three addresses.
    let mark = ingest.snap();
    let mut socks = Vec::new();
    for a in ["127.0.0.30", "127.0.0.31", "127.0.0.32"] {
        socks.push(UdpSocket::bind(format!("{a}:0")).await.unwrap());
    }
    for i in 0..MAX_PENDING {
        let h = ClearHeader {
            packet_type: PacketType::LinkHello,
            link_id: 0,
            session_id: 0x2610_0000 + i as u64,
            tx_counter: 0,
        };
        socks[i % socks.len()]
            .send_to(&h.to_bytes(), ingest.addr)
            .await
            .unwrap();
    }
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().datagrams_in
            >= mark.datagrams_in + MAX_PENDING as u64)
        .await,
        "{:?}",
        stats.snapshot()
    );
    let s = ingest.snap();
    eprintln!(
        "new ids: lookups started = {}, refused = {}",
        s.lookups - mark.lookups,
        s.lookups_refused - mark.lookups_refused
    );

    // The new-id lookups hang (SLOW); the resume must still get its lookup.
    let resumed = phone.handshake(Duration::from_secs(3)).await;
    let s = ingest.snap();
    assert!(resumed, "resume refused while new ids hang: {s:?}");
    assert_eq!(s.sessions_resumed, 1, "{s:?}");
    // The cap, not the lookup budget, held the new ids back.
    assert_eq!(s.lookups - mark.lookups, MAX_NEW as u64 + 1, "{s:?}");
    assert_eq!(s.lookups_budget_dropped, mark.lookups_budget_dropped);
    ingest.stop().await;
}
