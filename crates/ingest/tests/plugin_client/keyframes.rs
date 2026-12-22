use super::*;

/// A delta frame lost on the ingest → plugin link (all retransmits too)
/// closes slot 0's gate; the client asks for a keyframe, the ingest passes
/// it to the phone as `FEEDBACK`, and the phone's keyframe reaches the
/// plugin well before any natural one (this phone's GOP is the whole run).
/// With `lose_answer` that keyframe is lost on the link too, and a second
/// `FEEDBACK` follows.
async fn lost_frame_case(n: u8, lose_answer: bool) {
    let mock = MockServer::start().await;
    let id = session_id(40 + u64::from(n));
    let key_phone = secret(40 + n);
    mock_session(&mock, id, &key_phone, in_a_day()).await;
    let pid = plugin_id(u64::from(n));
    let psecret = secret(70 + n);
    let name = format!("client-kf-loss-{n}");
    let file = dev_sessions(&format!("{name}-sessions"), pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start(&name, &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
    })
    .await;
    let ctl = Arc::new(Mutex::new(DropCtl::default()));
    let relay = lossy_link(ingest.plugin_addr.unwrap(), pid, &psecret, ctl.clone()).await;
    let (client, log) = start_client_to(relay, pid, psecret);
    client.set_subscriptions(subs(&[(0, "out-1")])).unwrap();
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(3), || l.lock().unwrap().state(0)
            == Some(SlotState::Offline))
        .await
    );

    let phone = LongGopPhone::start(ingest.addr, id, key_phone, Duration::from_secs(9));
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(10), || !keyframes_at(
            &l.lock().unwrap(),
            0
        )
        .is_empty())
        .await,
        "the first keyframe"
    );
    tokio::time::sleep(Duration::from_millis(1000)).await;
    assert_eq!(
        phone.requests.load(Ordering::SeqCst),
        0,
        "nothing asked yet"
    );

    {
        let mut c = ctl.lock().unwrap();
        c.arm(0, FrameType::VideoDelta);
        if lose_answer {
            c.arm(0, FrameType::VideoKey);
        }
    }
    let c = ctl.clone();
    assert!(
        wait_for(Duration::from_secs(2), || !c
            .lock()
            .unwrap()
            .targets
            .is_empty())
        .await,
        "a delta frame dropped"
    );
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(6), || keyframes_at(
            &l.lock().unwrap(),
            0
        )
        .len()
            >= 2)
        .await,
        "a second keyframe at the plugin"
    );
    let (targets, packets) = {
        let c = ctl.lock().unwrap();
        (c.targets.clone(), c.packets_dropped)
    };
    let dropped_at = targets[0].3;
    let second = keyframes_at(&log.lock().unwrap(), 0)[1];
    let delay = second.saturating_duration_since(dropped_at);
    eprintln!("dropped {targets:?} ({packets} packets), keyframe at the plugin {delay:?} later");
    // Loss detected after the plugin's 300 ms budget, request, FEEDBACK,
    // the phone's keyframe, the ingest's 800 ms and the plugin's 300 ms
    // jitter buffers: about 1.5 s. Losing that keyframe too costs about
    // 2 s more (detected, then the client's next 1 s repeat). The next
    // natural keyframe: never.
    let limit = Duration::from_secs(if lose_answer { 5 } else { 3 });
    assert!(delay < limit, "keyframe after {delay:?}");
    if lose_answer {
        assert_eq!(targets.len(), 2, "the answer was dropped too");
        assert_eq!(targets[1].2, FrameType::VideoKey);
    }
    // Repeats that crossed the keyframe in flight must not have reached
    // the phone: wait a little longer than one more repeat.
    tokio::time::sleep(Duration::from_millis(1200)).await;

    let keyframes_sent = phone.keyframes_sent.load(Ordering::SeqCst);
    let report = phone.finish().await;
    let cs = client.stop();
    let conn = ingest
        .plugin
        .as_ref()
        .unwrap()
        .conn_stats(pid)
        .unwrap()
        .snapshot();
    eprintln!("phone {report:?}\nclient {cs:?}\ningest conn {conn:?}");
    let d = cs.downlink;
    let feedbacks: u64 = if lose_answer { 2 } else { 1 };
    assert!(d.frames_lost >= 1);
    // Held back from the loss to the keyframe: about 1.5 s of deltas.
    assert!(d.frames_gated > 10, "{} frames gated", d.frames_gated);
    assert!(d.keyframe_requests >= feedbacks);
    assert_eq!(conn.keyframe_requests_in, d.keyframe_requests);
    assert_eq!(
        report.keyframe_requests, feedbacks,
        "FEEDBACK keyframe requests at the phone"
    );
    assert_eq!(keyframes_sent, 1 + feedbacks, "the phone answered each");
    assert_eq!(conn.keyframe_requests_forwarded, feedbacks);
    assert_eq!(
        conn.keyframe_requests_deduped,
        d.keyframe_requests - feedbacks,
        "every other request was deduped"
    );
    ingest.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn lost_frame_on_the_plugin_link_brings_a_keyframe_early() {
    lost_frame_case(3, false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn keyframe_lost_again_on_the_plugin_link_is_requested_again() {
    lost_frame_case(5, true).await;
}

/// `Client::request_keyframe` (what `swirl_client_request_keyframe` calls)
/// reaches the phone session as exactly one `FEEDBACK` keyframe request
/// (a client repeat while the keyframe is on its way is deduped); the
/// phone's keyframe ends it. Slots that are not subscribed are ignored.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn explicit_keyframe_request_reaches_the_phone() {
    let mock = MockServer::start().await;
    let id = session_id(44);
    let key_phone = secret(44);
    mock_session(&mock, id, &key_phone, in_a_day()).await;
    let pid = plugin_id(4);
    let psecret = secret(74);
    let file = dev_sessions("client-kf-api-sessions", pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start("client-kf-api", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
    })
    .await;
    let (client, log) = start_client(&ingest, pid, psecret);
    client.set_subscriptions(subs(&[(0, "out-1")])).unwrap();
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(3), || l.lock().unwrap().state(0)
            == Some(SlotState::Offline))
        .await
    );
    let phone = LongGopPhone::start(ingest.addr, id, key_phone, Duration::from_secs(6));
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(10), || !keyframes_at(
            &l.lock().unwrap(),
            0
        )
        .is_empty())
        .await,
        "the first keyframe"
    );
    tokio::time::sleep(Duration::from_millis(1200)).await;
    assert_eq!(
        phone.requests.load(Ordering::SeqCst),
        0,
        "nothing asked yet"
    );
    let conn = ingest.plugin.as_ref().unwrap().conn_stats(pid).unwrap();
    assert_eq!(conn.snapshot().keyframe_requests_in, 0);

    // Not subscribed: ignored by the client, nothing goes out.
    client.request_keyframe(9).unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(client.stats().downlink.keyframe_requests, 0);

    let asked = Instant::now();
    client.request_keyframe(0).unwrap();
    let r = phone.requests.clone();
    assert!(
        wait_for(Duration::from_secs(1), || r.load(Ordering::SeqCst) == 1).await,
        "FEEDBACK at the phone"
    );
    let at_phone = asked.elapsed();
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(4), || keyframes_at(
            &l.lock().unwrap(),
            0
        )
        .len()
            >= 2)
        .await,
        "the requested keyframe"
    );
    let at_plugin = keyframes_at(&log.lock().unwrap(), 0)[1].saturating_duration_since(asked);
    eprintln!(
        "request at the phone after {at_phone:?}, keyframe at the plugin after {at_plugin:?}"
    );
    assert!(at_phone < Duration::from_millis(200));

    // The keyframe ended the request: nothing more in the next 1.5 s.
    let before = client.stats().downlink.keyframe_requests;
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let cs = client.stats().downlink;
    assert_eq!(cs.keyframe_requests, before, "no repeat after the keyframe");
    let report = phone.finish().await;
    client.stop();
    let s = conn.snapshot();
    eprintln!("phone {report:?}\nclient {cs:?}\ningest conn {s:?}");
    assert_eq!(cs.frames_lost, 0);
    // The round trip (800 ms ingest + 300 ms plugin budget here) is a bit
    // over the client's 1 s repeat, so a second request may go out before
    // the keyframe arrives; the ingest dedupes it.
    assert!((1..=2).contains(&cs.keyframe_requests));
    assert_eq!(report.keyframe_requests, 1, "one FEEDBACK at the phone");
    assert_eq!(s.keyframe_requests_in, cs.keyframe_requests);
    assert_eq!(s.keyframe_requests_forwarded, 1);
    assert_eq!(s.keyframe_requests_deduped, cs.keyframe_requests - 1);
    ingest.stop().await;
}

/// SWIRL-144: a phone with a 2 s GOP and the 800 ms budget. A plugin
/// `KEYFRAME_REQUEST` early in a GOP still reaches the phone, and its
/// keyframe reaches the plugin before the next regular one; one that comes
/// when the regular keyframe is released within the budget is held by the
/// ingest (no `FEEDBACK` request), and the regular keyframe serves it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn plugin_request_skipped_when_the_regular_keyframe_comes_first() {
    let mock = MockServer::start().await;
    let id = session_id(46);
    let key_phone = secret(46);
    mock_session(&mock, id, &key_phone, in_a_day()).await;
    let pid = plugin_id(6);
    let psecret = secret(76);
    let file = dev_sessions("client-kf-gop-sessions", pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start("client-kf-gop", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
    })
    .await;
    let (client, log) = start_client(&ingest, pid, psecret);
    // Subscribed before the feed is live: no join request.
    client.set_subscriptions(subs(&[(0, "out-1")])).unwrap();
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(3), || l.lock().unwrap().state(0)
            == Some(SlotState::Offline))
        .await
    );
    let phone =
        LongGopPhone::start_with_gop(ingest.addr, id, key_phone, Duration::from_secs(9), Some(60));
    let budget = Duration::from_micros(LATENCY_US);
    // The ingest releases a frame about a budget after the phone sent it
    // (loopback). The interval is known once two regular keyframes were
    // released: the second goes out at 2 s.
    let regular_sent = |n: usize| {
        let phone = &phone;
        async move {
            assert!(
                wait_for(Duration::from_secs(10), || phone.regular_keyframes().len()
                    >= n)
                .await,
                "regular keyframe {n}"
            );
            phone.regular_keyframes()[n - 1]
        }
    };
    let second = regular_sent(2).await;
    // (a) Early in the GOP: 400 ms after the 2 s keyframe's release.
    let early = second + budget + Duration::from_millis(400);
    tokio::time::sleep_until(early.into()).await;
    let plugin_keys = keyframes_at(&log.lock().unwrap(), 0).len();
    client.request_keyframe(0).unwrap();
    let r = phone.requests.clone();
    assert!(
        wait_for(Duration::from_secs(1), || r.load(Ordering::SeqCst) == 1).await,
        "FEEDBACK at the phone"
    );
    // Its keyframe reaches the plugin about budget + plugin budget later,
    // before the regular one (released 1.6 s after the request).
    let l = log.clone();
    assert!(
        wait_for(Duration::from_millis(1400), || keyframes_at(
            &l.lock().unwrap(),
            0
        )
        .len()
            > plugin_keys)
        .await,
        "the requested keyframe at the plugin"
    );
    let answered = early.elapsed();
    // (b) Late in the next GOP: 1.5 s after the 4 s keyframe's release,
    // the next regular one is released 500 ms later, before a requested
    // one could be (800 ms): held, and the regular keyframe serves it.
    let third = regular_sent(3).await;
    let late = third + budget + Duration::from_millis(1500);
    tokio::time::sleep_until(late.into()).await;
    let plugin_keys = keyframes_at(&log.lock().unwrap(), 0).len();
    client.request_keyframe(0).unwrap();
    let l = log.clone();
    assert!(
        wait_for(Duration::from_millis(1200), || keyframes_at(
            &l.lock().unwrap(),
            0
        )
        .len()
            > plugin_keys)
        .await,
        "the regular keyframe at the plugin"
    );
    let served = late.elapsed();
    tokio::time::sleep(Duration::from_millis(500)).await;
    let report = phone.finish().await;
    let cs = client.stop();
    let s = ingest
        .plugin
        .as_ref()
        .unwrap()
        .conn_stats(pid)
        .unwrap()
        .snapshot();
    eprintln!(
        "requested keyframe at the plugin {answered:?} after the early request, regular {served:?} \
         after the late one\nphone {report:?}\nclient {cs:?}\ningest conn {s:?}"
    );
    assert_eq!(cs.downlink.frames_lost, 0);
    assert_eq!(
        report.keyframe_requests, 1,
        "only the early request at the phone"
    );
    assert_eq!(s.keyframe_requests_forwarded, 2, "both reached the session");
    ingest.stop().await;
}
