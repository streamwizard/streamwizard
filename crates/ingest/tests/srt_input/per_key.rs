//! SWIRL-456: one account holds at most `max_sessions_per_account` SRT input
//! sessions, so one stream key cannot take every slot of the node.

use super::*;

/// Waits until the ingest closes `sock` (any receive result but a timeout).
async fn closed_by_ingest(sock: SrtSocket) -> bool {
    tokio::task::spawn_blocking(move || {
        let t = Instant::now();
        let mut buf = [0u8; 1500];
        let _ = sock.set_recv_timeout(Duration::from_millis(100));
        while t.elapsed() < Duration::from_secs(8) {
            match sock.recv(&mut buf) {
                Err(e) if e.kind() == ErrorKind::Timeout => {}
                _ => return true,
            }
        }
        false
    })
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn per_account_session_cap() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srt-in-per-key", &control_mock, |c| {
        c.srt_input_settings.max_sessions_per_account = 2;
    })
    .await;
    let input = ingest.srt_in_addr.unwrap();
    let a1 = Sender::connect(input, KEY).unwrap();
    // The other listener counts for the same account.
    let a2 = Sender::connect(ingest.srtla_in_addr.unwrap(), KEY2).unwrap();
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 2).await);

    // A third session of the account: authorized, then closed and its
    // ingest session ended.
    let a3 = Sender::connect(input, KEY).expect("handshake passes");
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s
            .srt_in_rejected_per_key
            == 1)
        .await
    );
    assert!(
        closed_by_ingest(a3).await,
        "the third sender is disconnected"
    );
    assert!(wait_for(Duration::from_secs(3), || control.count(END) == 1).await);
    assert_eq!(
        control.calls(END)[0].body["session_id"],
        "0d3f8a2e-0000-4000-8000-000000000003",
        "the refused session's row is ended"
    );
    let s = ingest.stats.snapshot();
    assert_eq!((s.srt_in_sessions, s.srt_in_sessions_ended), (2, 0));

    // Another account still gets in and relays.
    let b = Sender::connect(input, KEY_OTHER).unwrap();
    let sender = Sender::start(b, Arc::new(fixture_ts(1).messages), 0.0, true);
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 3
            && s.srt_in_messages > 0)
        .await
    );
    assert_eq!(control.calls(OPEN)[3].body["stream_key"], KEY_OTHER);

    // One of the account's sessions ends: a new one is accepted again.
    drop(a1);
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions_ended
            == 1)
        .await
    );
    let a4 = Sender::connect(input, KEY).unwrap();
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 4).await);
    assert_eq!(ingest.stats.snapshot().srt_in_rejected_per_key, 1);

    drop((a2, a4));
    let _ = sender.join().await;
    let snap = ingest.stop().await;
    assert_eq!(snap.srt_in_rejected_per_key, 1);
    assert_eq!(control.count(OPEN), 5);
    assert_eq!(control.count(END), 5, "every opened row ended");
}
