//! SWIRL-508: at most `max_pending_per_source` authorizations in flight
//! per source, so with a slow rest-api one address cannot hold every
//! `max_pending` slot.

use super::reorder::TwoLinkRelay;
use super::*;

/// A UDP forwarder bound on `from_ip`: one SRT caller sends to the
/// returned address and the ingest at `to` sees it come from `from_ip`.
async fn udp_from(from_ip: &str, to: SocketAddr) -> SocketAddr {
    use tokio::net::UdpSocket;
    let front = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let back = Arc::new(UdpSocket::bind((from_ip, 0)).await.unwrap());
    back.connect(to).await.unwrap();
    let addr = front.local_addr().unwrap();
    let caller = Arc::new(Mutex::new(None::<SocketAddr>));
    let (f, b, c) = (front.clone(), back.clone(), caller.clone());
    tokio::spawn(async move {
        let mut buf = [0u8; 2048];
        while let Ok((n, from)) = f.recv_from(&mut buf).await {
            *c.lock().unwrap() = Some(from);
            let _ = b.send(&buf[..n]).await;
        }
    });
    tokio::spawn(async move {
        let mut buf = [0u8; 2048];
        while let Ok(n) = back.recv(&mut buf).await {
            let to = *caller.lock().unwrap();
            if let Some(to) = to {
                let _ = front.send_to(&buf[..n], to).await;
            }
        }
    });
    addr
}

/// rest-api stalls past the session client's 5 s timeout: four senders
/// from 127.0.0.1 hold that source's slots, a fifth is rejected in the
/// handshake (1402), a sender from 127.0.0.2 still gets its authorize.
/// After the timeouts the slots come back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pending_cap_per_source_lets_another_address_in() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srt-in-pending-source", &control_mock, |_| {}).await;
    let input = ingest.srt_in_addr.unwrap();
    control.set(Mode::SlowAuthorize(Duration::from_secs(6)));
    let stalled: Vec<SrtSocket> = (0..4)
        .map(|_| Sender::connect(input, KEY).expect("within the source's cap"))
        .collect();
    assert!(wait_for(Duration::from_secs(3), || control.count(OPEN) == 4).await);
    let e = Sender::connect(input, KEY).expect_err("the fifth from 127.0.0.1");
    assert_eq!(e.reject_reason(), Some(1402));
    assert_eq!(ingest.snap().srt_in_rejected_pending_source, 1);
    assert_eq!(
        ingest.snap().srt_in_rejected_busy,
        0,
        "the global cap is 16"
    );

    control.set(Mode::Up);
    let other = Sender::connect(udp_from("127.0.0.2", input).await, KEY2)
        .expect("another address is not held up");
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await,
        "authorized while the four still wait: {:?}",
        ingest.snap()
    );
    assert_eq!(control.calls(OPEN)[4].body["remote_ip"], "127.0.0.2");
    assert_eq!(ingest.snap().srt_in_auth_failed, 0, "the four still wait");

    // The client's timeout frees 127.0.0.1's slots.
    assert!(
        wait_snap(&ingest, Duration::from_secs(8), |s| s.srt_in_auth_failed
            == 4)
        .await,
        "{:?}",
        ingest.snap()
    );
    let again = Sender::connect(input, KEY).expect("slots back after the timeouts");
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 2).await);
    drop((stalled, other, again));
    let snap = ingest.stop().await;
    assert_eq!(snap.srt_in_rejected_pending_source, 1);
}

/// Behind the built-in SRTLA front a group counts for its REG1 creator
/// (127.0.0.5), not for 127.0.0.1 (the front's local leg).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn srtla_group_counts_for_its_creator() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srtla-front-pending-source", &control_mock, |c| {
        c.srtla_listen = Some("127.0.0.1:0".parse().unwrap());
        c.srt_input_settings.max_pending_per_source = 1;
    })
    .await;
    let front = ingest.srtla_front_addr.unwrap();
    let options = Options {
        connect_timeout: Some(Duration::from_secs(3)),
        ..sender_options(KEY)
    };
    control.set(Mode::SlowAuthorize(Duration::from_millis(3000)));
    let first = TwoLinkRelay::start_srtla(front, 0.0);
    let a = SrtSocket::connect(first.addr, &options).expect("the creator's one slot");
    let second = TwoLinkRelay::start_srtla(front, 0.0);
    let e = SrtSocket::connect(second.addr, &options).expect_err("same creator, in flight");
    assert_eq!(e.reject_reason(), Some(1402));
    assert_eq!(ingest.snap().srt_in_rejected_pending_source, 1);
    // 127.0.0.1 holds no slot of the group's.
    let b = Sender::connect(ingest.srt_in_addr.unwrap(), KEY2).expect("another source");
    assert!(
        wait_snap(&ingest, Duration::from_secs(4), |s| s.srt_in_sessions == 2).await,
        "{:?}",
        ingest.snap()
    );
    // The first authorize answered: the creator's slot is back.
    let options = Options {
        connect_timeout: Some(Duration::from_secs(3)),
        ..sender_options(KEY_OTHER)
    };
    let c = SrtSocket::connect(second.addr, &options).expect("slot back after the answer");
    assert!(wait_for(Duration::from_secs(3), || control.count(OPEN) == 3).await);
    let open = control.calls(OPEN);
    assert_eq!(open[0].body["remote_ip"], "127.0.0.5");
    drop((a, b, c));
    first.stop();
    second.stop();
    let snap = ingest.stop().await;
    assert_eq!(snap.srt_in_rejected_pending_source, 1);
}
