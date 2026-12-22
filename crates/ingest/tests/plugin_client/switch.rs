use super::*;

use std::sync::atomic::AtomicBool;

use sender::{NoCallbacks, Sender, SenderConfig};
use srt::{ErrorKind, Options, SrtSocket};
use zeroize::Zeroizing;

/// A sender for `id` like the app's, and a thread that hands it the
/// fixture (repeated) in real time until `stop`.
fn stream(
    ingest: &TestIngest,
    id: SessionId,
    key: [u8; 32],
    stop: Arc<AtomicBool>,
) -> (Arc<Sender>, std::thread::JoinHandle<()>) {
    let mut c = SenderConfig::new(id.get(), Zeroizing::new(key), ingest.addr);
    c.bind = Some("127.0.0.1:0".parse().unwrap());
    c.reliability = ReliabilityConfig::with_latency(LATENCY_US);
    let s = Arc::new(Sender::start(c, Box::new(NoCallbacks)).unwrap());
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 20);
    let feeder = {
        let s = s.clone();
        std::thread::spawn(move || {
            let t0 = Instant::now();
            let c0 = sender::clock::now_us();
            for f in &frames {
                let at = t0 + Duration::from_micros(f.ts_us);
                std::thread::sleep(at.saturating_duration_since(Instant::now()));
                if stop.load(Ordering::SeqCst) {
                    return;
                }
                let _ = s.send_frame(f.frame_type, c0 + f.ts_us, &f.data);
            }
        })
    };
    (s, feeder)
}

/// An OBS-like caller on `out-1`: counts messages; `closed` once the
/// ingest closes the connection.
fn caller(addr: SocketAddr, stop: Arc<AtomicBool>) -> (Arc<AtomicU64>, Arc<AtomicBool>) {
    let (msgs, closed) = (
        Arc::new(AtomicU64::new(0)),
        Arc::new(AtomicBool::new(false)),
    );
    let (m, c) = (msgs.clone(), closed.clone());
    std::thread::spawn(move || {
        let opts = Options {
            latency: Some(Duration::from_millis(120)),
            stream_id: Some("out-1".to_owned()),
            connect_timeout: Some(Duration::from_secs(1)),
            recv_timeout: Some(Duration::from_millis(50)),
            ..Options::default()
        };
        let end = Instant::now() + Duration::from_secs(5);
        let sock = loop {
            match SrtSocket::connect(addr, &opts) {
                Ok(sock) => break sock,
                Err(_) if Instant::now() < end => std::thread::sleep(Duration::from_millis(20)),
                Err(e) => panic!("caller could not connect: {e}"),
            }
        };
        let mut buf = [0u8; 1500];
        while !stop.load(Ordering::SeqCst) {
            match sock.recv(&mut buf) {
                Ok(_) => {
                    m.fetch_add(1, Ordering::Relaxed);
                }
                Err(e) if e.kind() == ErrorKind::Timeout => {}
                Err(_) => {
                    c.store(true, Ordering::SeqCst);
                    return;
                }
            }
        }
    });
    (msgs, closed)
}

/// SWIRL-137: a session switch (renewal or recovery) sends no session end
/// (`Sender::skip_end`): the new session takes the output key over from
/// the old one, which stays live until its idle timeout. The plugin never
/// sees the key go Offline and the OBS caller stays connected and gets
/// the new session's stream; the old session does not end `stopped`.
/// A Stop on the new session then ends the stream: Offline, the caller
/// closes, and the superseded old session never takes the key back.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_session_switch_hands_the_key_over() {
    let mock = MockServer::start().await;
    let (a, b) = (session_id(1371), session_id(1372));
    let key = secret(137);
    mock_session(&mock, a, &key, in_a_day()).await;
    mock_session(&mock, b, &key, in_a_day()).await;
    let pid = plugin_id(37);
    let psecret = secret(73);
    let file = dev_sessions("client-switch-sessions", pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start("client-switch", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
        c.idle_timeout = Duration::from_secs(30);
        // The production default: the hand-over needs the release clock.
        c.srt_timestamps = ingest::ts::TimestampMode::Release;
    })
    .await;
    let stats = ingest.stats.clone();
    let (client, log) = start_client(&ingest, pid, psecret);
    client.set_subscriptions(subs(&[(0, "out-1")])).unwrap();

    let stop_a = Arc::new(AtomicBool::new(false));
    let (sa, feed_a) = stream(&ingest, a, key, stop_a.clone());
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(5), || l.lock().unwrap().state(0)
            == Some(SlotState::Live))
        .await,
        "A live"
    );
    let stop_caller = Arc::new(AtomicBool::new(false));
    let (msgs, closed) = caller(ingest.srt_addr.unwrap(), stop_caller.clone());
    let m = msgs.clone();
    assert!(
        wait_for(Duration::from_secs(5), || m.load(Ordering::Relaxed) > 50).await,
        "OBS watches A"
    );
    let live_at = Instant::now();

    // The switch, as the app does it: the old sender off (no end), then
    // the new one.
    stop_a.store(true, Ordering::SeqCst);
    feed_a.join().unwrap();
    sa.skip_end();
    tokio::task::spawn_blocking(move || sa.stop())
        .await
        .unwrap();
    let stop_b = Arc::new(AtomicBool::new(false));
    let (sb, feed_b) = stream(&ingest, b, key, stop_b.clone());
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().sessions_started
            == 2)
        .await
    );
    let at_switch = msgs.load(Ordering::Relaxed);
    let m = msgs.clone();
    assert!(
        wait_for(Duration::from_secs(5), || m.load(Ordering::Relaxed)
            > at_switch + 100)
        .await,
        "the caller gets B's stream: {} at the switch, now {}, closed {}",
        at_switch,
        msgs.load(Ordering::Relaxed),
        closed.load(Ordering::SeqCst)
    );
    assert!(
        !closed.load(Ordering::SeqCst),
        "the caller stayed connected"
    );
    let s = stats.snapshot();
    assert_eq!((s.sessions_stopped, s.sessions_idle), (0, 0), "{s:?}");
    {
        let l = log.lock().unwrap();
        let after: Vec<_> = l
            .states
            .iter()
            .filter(|(t, slot, _)| *slot == 0 && *t >= live_at)
            .map(|(_, _, st)| *st)
            .collect();
        assert!(
            after.iter().all(|st| st.has_session()),
            "the key never went Offline: {after:?}"
        );
    }

    // Stop on B: B ends, and A (still live, idling out) does not take the
    // key back: the slot goes Offline, the caller closes and a new one is
    // turned away.
    stop_b.store(true, Ordering::SeqCst);
    feed_b.join().unwrap();
    let stopped_at = Instant::now();
    tokio::task::spawn_blocking(move || sb.stop())
        .await
        .unwrap();
    let l = log.clone();
    assert!(
        wait_for(
            Duration::from_micros(LATENCY_US) + Duration::from_millis(500),
            || { l.lock().unwrap().state(0) == Some(SlotState::Offline) }
        )
        .await,
        "Offline within the drain bound of the stop: {:?}",
        log.lock().unwrap().state(0)
    );
    eprintln!("stop after a switch -> Offline: {:?}", stopped_at.elapsed());
    let s = stats.snapshot();
    assert_eq!(
        (s.sessions_stopped, s.sessions_idle),
        (1, 0),
        "B ended, A still idles: {s:?}"
    );
    let c = closed.clone();
    assert!(
        wait_for(Duration::from_secs(3), || c.load(Ordering::SeqCst)).await,
        "the caller closes"
    );
    let opts = Options {
        latency: Some(Duration::from_millis(120)),
        stream_id: Some("out-1".to_owned()),
        connect_timeout: Some(Duration::from_secs(1)),
        ..Options::default()
    };
    let addr = ingest.srt_addr.unwrap();
    let again = tokio::task::spawn_blocking(move || SrtSocket::connect(addr, &opts))
        .await
        .unwrap();
    assert!(
        again.is_err_and(|e| e.kind() == ErrorKind::Rejected),
        "no fall back to A"
    );
    stop_caller.store(true, Ordering::SeqCst);
    client.stop();
    ingest.stop().await;
}
