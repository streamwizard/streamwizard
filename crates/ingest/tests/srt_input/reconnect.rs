use super::*;

/// A UDP relay between a sender and the ingest that can be cut, so the
/// sender's connection dies without a close (a phone losing its network).
struct CutProxy {
    addr: SocketAddr,
    cut: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl CutProxy {
    fn start(to: SocketAddr) -> Self {
        let front = UdpSocket::bind("127.0.0.1:0").unwrap();
        let back = UdpSocket::bind("127.0.0.1:0").unwrap();
        back.connect(to).unwrap();
        for s in [&front, &back] {
            s.set_read_timeout(Some(Duration::from_millis(20))).unwrap();
        }
        let addr = front.local_addr().unwrap();
        let cut = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let (c, s) = (cut.clone(), stop.clone());
        let handle = std::thread::spawn(move || {
            let client = Arc::new(Mutex::new(None::<SocketAddr>));
            let (front2, back2) = (front.try_clone().unwrap(), back.try_clone().unwrap());
            let (c2, s2, client2) = (c.clone(), s.clone(), client.clone());
            let down = std::thread::spawn(move || {
                let mut buf = [0u8; 2048];
                while !s2.load(Ordering::SeqCst) {
                    if let Ok(n) = back2.recv(&mut buf)
                        && !c2.load(Ordering::SeqCst)
                        && let Some(to) = *client2.lock().unwrap()
                    {
                        let _ = front2.send_to(&buf[..n], to);
                    }
                }
            });
            let mut buf = [0u8; 2048];
            while !s.load(Ordering::SeqCst) {
                if let Ok((n, from)) = front.recv_from(&mut buf) {
                    *client.lock().unwrap() = Some(from);
                    if !c.load(Ordering::SeqCst) {
                        let _ = back.send(&buf[..n]);
                    }
                }
            }
            down.join().unwrap();
        });
        Self {
            addr,
            cut,
            stop,
            handle: Some(handle),
        }
    }
}

impl Drop for CutProxy {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

/// One OBS connection: connected, closed by the ingest, messages.
type Connection = (Instant, Option<Instant>, u64);

/// An OBS Media Source: pulls, and when the ingest closes it, reconnects
/// after `delay` (OBS: 2 s). Records each connection's messages.
struct Obs {
    stop: Arc<AtomicBool>,
    connections: Arc<Mutex<Vec<Connection>>>,
    handle: JoinHandle<()>,
}

impl Obs {
    fn start(addr: SocketAddr, key: &str, delay: Duration) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let connections = Arc::new(Mutex::new(Vec::new()));
        let (s, conns) = (stop.clone(), connections.clone());
        let key = key.to_owned();
        let handle = std::thread::spawn(move || {
            while !s.load(Ordering::SeqCst) {
                let sock = match SrtSocket::connect(addr, &puller_options(&key)) {
                    Ok(sock) => sock,
                    Err(_) => {
                        std::thread::sleep(delay);
                        continue;
                    }
                };
                let i = {
                    let mut c = conns.lock().unwrap();
                    c.push((Instant::now(), None, 0));
                    c.len() - 1
                };
                let mut buf = [0u8; 1500];
                while !s.load(Ordering::SeqCst) {
                    match sock.recv(&mut buf) {
                        Ok(_) => conns.lock().unwrap()[i].2 += 1,
                        Err(e) if e.kind() == ErrorKind::Timeout => {}
                        Err(_) => break,
                    }
                }
                conns.lock().unwrap()[i].1 = Some(Instant::now());
                std::thread::sleep(delay);
            }
        });
        Self {
            stop,
            connections,
            handle,
        }
    }

    fn connections(&self) -> Vec<Connection> {
        self.connections.lock().unwrap().clone()
    }

    async fn finish(self) -> Vec<Connection> {
        self.stop.store(true, Ordering::SeqCst);
        let c = self.connections.clone();
        tokio::task::spawn_blocking(move || self.handle.join().unwrap())
            .await
            .unwrap();
        c.lock().unwrap().clone()
    }
}

/// A sender's network dies
/// (no close) and it reconnects before the ingest noticed. The new session
/// takes the output key at once, OBS is moved to it, and when the old
/// session times out (libsrt's 5 s peer idle timeout) it removes only its
/// own route.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn abrupt_sender_reconnect_keeps_obs_routed() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srt-in-reconnect", &control_mock, |_| {}).await;
    let input = ingest.srt_in_addr.unwrap();
    let output = ingest.srt_addr.unwrap();
    let ts = Arc::new(fixture_ts(4).messages);

    let proxy = CutProxy::start(input);
    let sock_a = Sender::connect(proxy.addr, KEY).unwrap();
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    let a = Sender::start(sock_a, ts.clone(), 1.0, true);
    let obs = Obs::start(output, OUT, Duration::from_millis(500));
    assert!(
        wait_for(Duration::from_secs(4), || obs
            .connections()
            .first()
            .is_some_and(|c| c.2 > 50))
        .await,
        "OBS gets session A"
    );
    // A's network dies; the sender reconnects 1 s later on a new one.
    proxy.cut.store(true, Ordering::SeqCst);
    let cut_at = Instant::now();
    tokio::time::sleep(Duration::from_secs(1)).await;
    let sock_b = Sender::connect(input, KEY).unwrap();
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 2).await);
    let b_at = Instant::now();
    let b = Sender::start(sock_b, ts.clone(), 1.0, true);
    // OBS's connection to A is closed right away, and it lands on B.
    assert!(
        wait_for(Duration::from_secs(2), || obs
            .connections()
            .first()
            .is_some_and(|c| c.1.is_some()))
        .await,
        "OBS's caller on A is closed when B takes the key"
    );
    let moved_after = obs.connections()[0].1.unwrap() - b_at;
    assert!(
        wait_for(Duration::from_secs(4), || obs
            .connections()
            .get(1)
            .is_some_and(|c| c.2 > 20))
        .await,
        "OBS receives B"
    );
    // A times out (peer idle timeout), ends and is reported.
    assert!(
        wait_snap(&ingest, Duration::from_secs(8), |s| s.srt_in_sessions_ended
            == 1)
        .await,
        "A ends after the idle timeout"
    );
    let a_end = Instant::now() - cut_at;
    assert!(wait_for(Duration::from_secs(3), || control.count(END) == 1).await);
    assert_eq!(
        control.calls(END)[0].body["session_id"],
        "0d3f8a2e-0000-4000-8000-000000000001",
        "A's end"
    );
    // B keeps the key: OBS keeps getting data, and new callers get B.
    let before = obs.connections()[1].2;
    tokio::time::sleep(Duration::from_secs(1)).await;
    let conns = obs.connections();
    assert_eq!(conns.len(), 2, "no further reconnect: {conns:?}");
    assert!(
        conns[1].1.is_none() && conns[1].2 > before + 20,
        "{conns:?}"
    );
    let probe = SrtSocket::connect(output, &puller_options(OUT));
    assert!(probe.is_ok(), "the key is still routed after A's end");
    drop(probe);
    eprintln!(
        "abrupt reconnect: OBS moved {moved_after:?} after B's start, A ended {a_end:?} after the cut"
    );
    drop(a.stop().await);
    drop(b.stop().await);
    obs.finish().await;
    drop(proxy);
    ingest.stop().await;
}

/// The caps: sessions (both listeners together) and authorizations in
/// flight. Over either, the handshake is rejected with 1402.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_and_pending_caps() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srt-in-caps", &control_mock, |c| {
        c.srt_input_settings.max_sessions = 1;
        c.srt_input_settings.max_pending = 1;
    })
    .await;
    let first = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).unwrap();
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    for addr in [ingest.srt_in_addr.unwrap(), ingest.srtla_in_addr.unwrap()] {
        let e = Sender::connect(addr, KEY2).unwrap_err();
        assert_eq!(e.reject_reason(), Some(1402), "{e}");
    }
    assert_eq!(ingest.stats.snapshot().sessions_running, 1);
    drop(first);
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions_ended
            == 1
            && s.sessions_running == 0)
        .await
    );

    // One authorize in flight (slow control plane): the next is refused.
    control.set(Mode::SlowAuthorize(Duration::from_millis(1500)));
    let slow = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    // SWIRL-427: counted while its open is in flight (a drain cuts it).
    let s = ingest.stats.snapshot();
    assert_eq!(
        (s.srt_in_sessions, s.sessions_running),
        (1, 1),
        "open in flight"
    );
    let e = Sender::connect(ingest.srt_in_addr.unwrap(), KEY2).unwrap_err();
    assert_eq!(e.reject_reason(), Some(1402), "{e}");
    assert!(wait_snap(&ingest, Duration::from_secs(4), |s| s.srt_in_sessions == 2).await);
    assert_eq!(ingest.stats.snapshot().sessions_running, 1);
    drop(slow);
    let snap = ingest.stop().await;
    assert_eq!(snap.srt_in_rejected_busy, 3);
    assert_eq!(control.count(OPEN), 2);
}

/// Shutdown ends running SRT input sessions like a disconnect: OBS callers
/// closed, the end reported, the server stops in time.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shutdown_ends_srt_sessions() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srt-in-shutdown", &control_mock, |_| {}).await;
    let sock = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).unwrap();
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    let puller = Puller::start(ingest.srt_addr.unwrap(), OUT, Duration::from_secs(3), true);
    assert!(puller.wait_connected(Duration::from_secs(3)).await);
    let sender = Sender::start(sock, Arc::new(fixture_ts(2).messages), 1.0, false);
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let t = Instant::now();
    let snap = ingest.stop().await;
    let took = t.elapsed();
    assert!(took < Duration::from_secs(3), "{took:?}");
    assert_eq!(snap.srt_in_sessions_ended, 1);
    assert_eq!(control.count(END), 1, "end reported");
    assert!(
        wait_for(Duration::from_secs(2), || puller.closed()).await,
        "OBS caller closed"
    );
    assert!(puller.messages() > 0);
    puller.finish().await;
    sender.stop().await;
    eprintln!("shutdown with a live SRT session took {took:?}");
}
