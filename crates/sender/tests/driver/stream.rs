use super::*;

#[test]
fn frames_arrive_complete_and_in_order() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    c.first_seq = 0xffff_fff0; // wraps during the test
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connecting), Duration::from_secs(1));
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    assert_eq!(*ingest.first_seq.lock().unwrap(), Some(0xffff_fff0));

    let sent = stream(&s, 60);
    assert!(
        wait_for(Duration::from_secs(3), || ingest.frames().len()
            == sent.len()),
        "{} of {} frames",
        ingest.frames().len(),
        sent.len()
    );
    assert_eq!(ingest.frames(), sent);
    assert!(wait_for(Duration::from_secs(2), || s.stats().unacked == 0));
    let st = s.stop();
    assert_eq!(st.state, State::Stopped);
    assert_eq!(st.frames_accepted, 60);
    assert_eq!(st.frames_sent, 60);
    // Nothing is lost on loopback, so no NACK and no repair. One tail-loss
    // probe may fire (SWIRL-320): its timeout is the ACK interval plus
    // only about 1 ms here (RTO on loopback), and this ingest polls every
    // 5 ms, so its ACK for the last frames can come a few ms late. `<=`:
    // a probe queued but dropped by a later ACK is counted, not sent.
    assert_eq!(st.nacks, 0, "{st:?}");
    assert!(
        st.retransmits <= st.tail_probes && st.tail_probes <= 1,
        "{st:?}"
    );
    assert!(st.acks > 0 && st.probes > 0 && st.srtt_us > 0, "{st:?}");
    assert!(st.handshake_us > 0);
    assert_eq!(st.queued_frames, 0);
    expect(&cbs, &Cb::State(State::Stopped), Duration::from_secs(1));
}

#[test]
fn loss_is_repaired_by_nack() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    let dropped = Arc::new(AtomicUsize::new(0));
    let d = dropped.clone();
    let mut n = 0u64;
    c.filter = Some(Box::new(move |i: &DatagramInfo| {
        // Every 7th first send of DATA is lost.
        if i.packet_type == protocol::PacketType::Data && !i.retransmit {
            n += 1;
            if n.is_multiple_of(7) {
                d.fetch_add(1, Ordering::Relaxed);
                return false;
            }
        }
        true
    }));
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    let sent = stream(&s, 60);
    assert!(
        wait_for(Duration::from_secs(4), || ingest.frames().len()
            == sent.len()),
        "{} of {} frames, {:?}",
        ingest.frames().len(),
        sent.len(),
        s.stats()
    );
    assert_eq!(ingest.frames(), sent);
    let st = s.stop();
    let lost = dropped.load(Ordering::Relaxed) as u64;
    assert!(lost > 5);
    assert_eq!(st.datagrams_filtered, lost);
    assert!(st.nacks > 0 && st.retransmits >= lost, "{st:?}");
}

#[test]
fn frames_before_the_answer_are_dropped_and_a_keyframe_is_requested() {
    let ingest = TestIngest::start(false);
    let (s, cbs) = start(config(ingest.addr));
    thread::sleep(Duration::from_millis(250));
    assert!(
        ingest.hellos.load(Ordering::Relaxed) == 0,
        "ignored while silent"
    );
    let ts = clock::now_us();
    let send = |ft| s.send_frame(ft, ts, &[1, 2, 3]).unwrap();
    assert_eq!(send(FrameType::AudioConfig), Outcome::DroppedNotConnected);
    assert_eq!(send(FrameType::VideoKey), Outcome::DroppedNotConnected);
    assert_eq!(send(FrameType::VideoDelta), Outcome::DroppedGated);
    let st = s.stats();
    assert_eq!(st.state, State::Connecting);
    assert!(st.control_sent >= 2, "hellos every 100 ms: {st:?}");
    assert_eq!(
        (st.frames_dropped_not_connected, st.frames_dropped_gated),
        (2, 1)
    );

    ingest.answer.store(true, Ordering::Relaxed);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    expect(&cbs, &Cb::Keyframe, Duration::from_secs(1));
    // Still gated until a keyframe is accepted.
    let ts = clock::now_us();
    assert_eq!(
        s.send_frame(FrameType::VideoDelta, ts, &[1]),
        Ok(Outcome::DroppedGated)
    );
    assert_eq!(
        s.send_frame(FrameType::VideoKey, ts, &[1]),
        Ok(Outcome::Queued)
    );
    assert_eq!(
        s.send_frame(FrameType::VideoDelta, ts, &[1]),
        Ok(Outcome::Queued)
    );
    let st = s.stats();
    assert_eq!(st.local_keyframe_requests, 1);
    // SWIRL-348: every drop before the first keyframe is a start-up drop, not loss.
    assert_eq!(st.frames_dropped_startup, 4);
}

#[test]
fn feedback_reaches_the_callbacks() {
    let ingest = TestIngest::start(true);
    let (s, cbs) = start(config(ingest.addr));
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    ingest.feedback(true, 0);
    ingest.feedback(false, 3000);
    ingest.feedback(false, 3000);
    ingest.feedback(false, 0);
    ingest.feedback(false, 4500);
    let got = drain(&cbs, Duration::from_millis(400));
    assert_eq!(got, [Cb::Keyframe, Cb::Bitrate(3000), Cb::Bitrate(4500)]);
    let st = s.stats();
    assert_eq!(st.keyframe_requests, 1);
    assert_eq!(st.bitrate_target_kbps, 4500);
}

#[test]
fn full_queue_drops_without_blocking_and_gates_video() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    c.max_queue_frames = 2;
    // Stall the sender thread on the first DATA of frame 0 until released.
    let (entered_tx, entered) = mpsc::channel::<()>();
    let (release, release_rx) = mpsc::channel::<()>();
    let release_rx = Mutex::new(release_rx);
    c.filter = Some(Box::new(move |i: &DatagramInfo| {
        if i.frame_index == Some(0) && i.seq == Some(0) {
            let _ = entered_tx.send(());
            let _ = release_rx.lock().unwrap().recv();
        }
        true
    }));
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    let ts = clock::now_us();
    let send = |ft| s.send_frame(ft, ts, &[7; 100]).unwrap();
    assert_eq!(send(FrameType::VideoKey), Outcome::Queued);
    entered.recv_timeout(Duration::from_secs(1)).unwrap();

    let start = Instant::now();
    assert_eq!(send(FrameType::VideoDelta), Outcome::Queued);
    assert_eq!(send(FrameType::Audio), Outcome::Queued);
    assert_eq!(send(FrameType::VideoDelta), Outcome::DroppedQueueFull);
    assert_eq!(send(FrameType::Audio), Outcome::DroppedQueueFull);
    assert_eq!(send(FrameType::VideoDelta), Outcome::DroppedGated);
    assert!(start.elapsed() < Duration::from_millis(50), "never blocks");
    let st = s.stats();
    assert_eq!((st.queued_frames, st.queued_bytes), (2, 200));
    assert_eq!(st.frames_dropped_queue_full, 2);

    release.send(()).unwrap();
    assert!(wait_for(Duration::from_secs(1), || s.stats().queued_frames == 0));
    expect(&cbs, &Cb::Keyframe, Duration::from_secs(1));
    assert_eq!(send(FrameType::VideoDelta), Outcome::DroppedGated);
    assert_eq!(send(FrameType::VideoConfig), Outcome::Queued);
    assert_eq!(send(FrameType::VideoKey), Outcome::Queued);
    assert!(wait_for(Duration::from_secs(1), || s.stats().queued_frames == 0));
    assert_eq!(send(FrameType::VideoDelta), Outcome::Queued);
    let st = s.stop();
    assert_eq!(st.frames_accepted, 6);
    assert_eq!(st.frames_dropped_gated, 2);
    // Drops after the first keyframe are stream loss (SWIRL-348).
    assert_eq!(st.frames_dropped_startup, 0);
}

#[test]
fn invalid_frames_are_rejected() {
    let ingest = TestIngest::start(true);
    let (s, _cbs) = start(config(ingest.addr));
    assert_eq!(
        s.send_frame(FrameType::Audio, 0, &[]),
        Err(sender::SendError::Empty)
    );
    let big = vec![0u8; protocol::MAX_FRAME_SIZE + 1];
    assert!(matches!(
        s.send_frame(FrameType::VideoKey, 0, &big),
        Err(sender::SendError::TooLarge(_))
    ));
    assert_eq!(s.stats().frames_rejected, 2);
}

#[test]
fn handshake_timeout_fails() {
    let silent = UdpSocket::bind("127.0.0.1:0").unwrap();
    let mut c = config(silent.local_addr().unwrap());
    c.handshake_timeout = Some(Duration::from_millis(300));
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Failed), Duration::from_secs(2));
    assert!(wait_for(Duration::from_secs(1), || !s.is_running()));
    let st = s.stats();
    assert_eq!(st.state, State::Failed);
    assert_eq!(st.fail_reason, FailReason::NoAnswer);
    assert!((2..=5).contains(&st.control_sent), "{st:?}");
    assert_eq!(
        s.send_frame(FrameType::Audio, 0, &[1]),
        Ok(Outcome::DroppedStopped)
    );
    let t = Instant::now();
    s.stop();
    assert!(t.elapsed() < Duration::from_millis(500));
}

#[test]
fn outage_disconnects_and_recovers() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    c.idle_timeout = Duration::from_millis(400);
    c.reconnect_hello_interval = Duration::from_millis(100);
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    let early = drain(&cbs, Duration::from_millis(100));
    assert!(!early.contains(&Cb::Keyframe), "{early:?}");
    ingest.answer.store(false, Ordering::Relaxed);
    expect(
        &cbs,
        &Cb::State(State::Disconnected),
        Duration::from_secs(2),
    );
    // Media keeps flowing while disconnected.
    assert_eq!(
        s.send_frame(FrameType::Audio, clock::now_us(), &[1]),
        Ok(Outcome::Queued)
    );
    let hellos = ingest.hellos.load(Ordering::Relaxed);
    ingest.answer.store(true, Ordering::Relaxed);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    assert!(ingest.hellos.load(Ordering::Relaxed) >= hellos);
    // One keyframe request on the way back (SWIRL-39), none at the first connect.
    let got = drain(&cbs, Duration::from_millis(300));
    assert_eq!(got.first(), Some(&Cb::Keyframe), "{got:?}");
    assert_eq!(got.iter().filter(|c| **c == Cb::Keyframe).count(), 1);
    assert_eq!(s.stats().local_keyframe_requests, 1);
}

#[test]
fn outage_with_local_drops_asks_for_one_keyframe() {
    // SWIRL-309: the reconnect request and the drop request were two.
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    c.idle_timeout = Duration::from_millis(400);
    c.reconnect_hello_interval = Duration::from_millis(100);
    c.max_queue_frames = 1;
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    ingest.answer.store(false, Ordering::Relaxed);
    expect(
        &cbs,
        &Cb::State(State::Disconnected),
        Duration::from_secs(2),
    );
    // Burst video into a one-frame queue: some frames drop locally.
    let outcomes: Vec<_> = (0..50)
        .map(|_| s.send_frame(FrameType::VideoDelta, clock::now_us(), &[1; 100]))
        .collect();
    assert!(
        outcomes.iter().any(|o| *o != Ok(Outcome::Queued)),
        "{outcomes:?}"
    );
    assert_eq!(s.stats().local_keyframe_requests, 0, "none while down");
    ingest.answer.store(true, Ordering::Relaxed);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    let got = drain(&cbs, Duration::from_millis(300));
    let keyframes = got.iter().filter(|c| **c == Cb::Keyframe).count();
    assert_eq!(keyframes, 1, "{got:?}");
    assert_eq!(s.stats().local_keyframe_requests, 1);
}

#[test]
fn rebind_moves_to_a_new_port() {
    let ingest = TestIngest::start(true);
    let (s, cbs) = start(config(ingest.addr));
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    assert!(wait_for(Duration::from_secs(1), || s
        .stats()
        .received_on_socket
        > 0));
    let before = ingest.ports.lock().unwrap().clone();
    assert_eq!(before.len(), 1);
    s.rebind();
    assert!(wait_for(Duration::from_secs(1), || s.stats().rebinds == 1));
    stream(&s, 12);
    assert!(wait_for(Duration::from_secs(2), || {
        ingest.ports.lock().unwrap().len() == 2 && s.stats().received_on_socket > 0
    }));
    assert!(wait_for(Duration::from_secs(3), || ingest.frames().len() == 12));
}

#[test]
fn stop_from_a_callback_does_not_deadlock() {
    let ingest = TestIngest::start(true);
    let slot: Arc<Mutex<Option<Arc<Sender>>>> = Arc::new(Mutex::new(None));
    struct StopOnConnect(Arc<Mutex<Option<Arc<Sender>>>>, mpsc::Sender<State>);
    impl Callbacks for StopOnConnect {
        fn on_state(&mut self, state: State) {
            let _ = self.1.send(state);
            if state == State::Connected {
                let s = self.0.lock().unwrap().clone();
                if let Some(s) = s {
                    s.stop();
                }
            }
        }
    }
    let (tx, rx) = mpsc::channel();
    let s = Arc::new(
        Sender::start(
            config(ingest.addr),
            Box::new(StopOnConnect(slot.clone(), tx)),
        )
        .unwrap(),
    );
    *slot.lock().unwrap() = Some(s.clone());
    let mut states = Vec::new();
    while let Ok(st) = rx.recv_timeout(Duration::from_secs(2)) {
        states.push(st);
        if st == State::Stopped {
            break;
        }
    }
    assert_eq!(
        states,
        [State::Connecting, State::Connected, State::Stopped]
    );
    slot.lock().unwrap().take();
    assert!(wait_for(Duration::from_secs(1), || !s.is_running()));
}

#[test]
fn stats_callback_runs_periodically() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    c.stats_interval = Duration::from_millis(50);
    let (s, cbs) = start(c);
    let end = Instant::now() + Duration::from_millis(400);
    let mut n = 0;
    while let Ok(cb) = cbs.recv_timeout(end.saturating_duration_since(Instant::now())) {
        if cb == Cb::Stats {
            n += 1;
        }
    }
    assert!((4..=10).contains(&n), "{n} stats callbacks in 400 ms");
    drop(s);
}

#[test]
fn stop_drops_queued_frames() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    let (entered_tx, entered) = mpsc::channel::<()>();
    let (release, release_rx) = mpsc::channel::<()>();
    let release_rx = Mutex::new(release_rx);
    c.filter = Some(Box::new(move |i: &DatagramInfo| {
        if i.frame_index == Some(0) && i.seq == Some(0) {
            let _ = entered_tx.send(());
            let _ = release_rx.lock().unwrap().recv();
        }
        true
    }));
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    let ts = clock::now_us();
    assert!(
        s.send_frame(FrameType::VideoKey, ts, &[1; 10])
            .unwrap()
            .is_queued()
    );
    entered.recv_timeout(Duration::from_secs(1)).unwrap();
    for _ in 0..3 {
        assert!(
            s.send_frame(FrameType::Audio, ts, &[2; 10])
                .unwrap()
                .is_queued()
        );
    }
    let s = Arc::new(s);
    let stopper = {
        let s = s.clone();
        thread::spawn(move || s.stop())
    };
    thread::sleep(Duration::from_millis(20));
    release.send(()).unwrap();
    let st = stopper.join().unwrap();
    assert_eq!(st.state, State::Stopped);
    assert_eq!(
        (st.frames_sent, st.queued_frames, st.queued_bytes),
        (1, 0, 0)
    );
    assert_eq!(
        s.send_frame(FrameType::Audio, ts, &[3]),
        Ok(Outcome::DroppedStopped)
    );
}

/// Counts the `CONTROL` datagrams the sender sends (only the session end).
fn count_controls(c: &mut SenderConfig) -> Arc<AtomicUsize> {
    let n = Arc::new(AtomicUsize::new(0));
    let m = n.clone();
    c.filter = Some(Box::new(move |i: &DatagramInfo| {
        if i.packet_type == protocol::PacketType::Control {
            m.fetch_add(1, Ordering::Relaxed);
        }
        true
    }));
    n
}

#[test]
fn stop_sends_the_session_end_three_times() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    let ends = count_controls(&mut c);
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    let t = Instant::now();
    s.stop();
    // About 100 ms (the receive threads' poll); slack for a loaded machine.
    assert!(
        t.elapsed() < Duration::from_millis(250),
        "{:?}",
        t.elapsed()
    );
    assert_eq!(ends.load(Ordering::Relaxed), 3);
}

#[test]
fn end_sends_once_and_stop_does_not_repeat_it() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    let ends = count_controls(&mut c);
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    assert!(s.end());
    assert!(s.end());
    assert!(wait_for(Duration::from_secs(1), || ends
        .load(Ordering::Relaxed)
        == 3));
    // Still running after `end`.
    assert!(s.is_running());
    thread::sleep(Duration::from_millis(50));
    s.stop();
    assert_eq!(ends.load(Ordering::Relaxed), 3);
    assert!(!s.end());
}

#[test]
fn skip_end_sends_no_session_end() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    let ends = count_controls(&mut c);
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    s.skip_end();
    s.skip_end();
    s.stop();
    assert_eq!(ends.load(Ordering::Relaxed), 0);
}

#[test]
fn reset_latency_sends_three_copies_and_keeps_streaming() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    let controls = count_controls(&mut c);
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    // No delay from the ingest yet: it has no reset, nothing is sent.
    assert!(s.reset_latency());
    thread::sleep(Duration::from_millis(100));
    assert_eq!(controls.load(Ordering::Relaxed), 0);
    ingest.feedback_latency(false, 0, Some(7500));
    assert!(wait_for(Duration::from_secs(1), || s
        .stats()
        .ingest_latency_ms
        == 7500));
    assert!(s.reset_latency());
    assert!(wait_for(Duration::from_secs(1), || controls
        .load(Ordering::Relaxed)
        == 3));
    thread::sleep(Duration::from_millis(100));
    assert_eq!(controls.load(Ordering::Relaxed), 3, "3 copies, one link");
    assert!(s.is_running());
    s.skip_end();
    s.stop();
    assert!(!s.reset_latency());
}

#[test]
fn set_privacy_waits_for_the_connection_then_repeats_on_every_link() {
    let ingest = TestIngest::start(false);
    let mut c = config(ingest.addr);
    c.links = vec![sender::LinkConfig::new(1, protocol::LinkKind::Cellular)];
    let per_link: Arc<Mutex<[usize; 2]>> = Arc::default();
    let counts = per_link.clone();
    c.filter = Some(Box::new(move |i: &DatagramInfo| {
        if i.packet_type == protocol::PacketType::Control {
            counts.lock().unwrap()[usize::from(i.link_id)] += 1;
        }
        true
    }));
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connecting), Duration::from_secs(1));
    assert!(s.set_privacy(Some([9; 16])));
    // Nothing goes out while connecting; the command is kept.
    thread::sleep(Duration::from_millis(200));
    assert_eq!(*per_link.lock().unwrap(), [0, 0]);
    ingest.answer.store(true, Ordering::Relaxed);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    assert!(wait_for(Duration::from_secs(5), || *per_link
        .lock()
        .unwrap()
        == [3, 3]));
    // Then a round a second, also with no media flowing.
    assert!(wait_for(Duration::from_secs(5), || per_link
        .lock()
        .unwrap()
        .iter()
        .all(|&n| n >= 4)));
    s.skip_end();
    s.stop();
    assert!(!s.set_privacy(None));
}

/// A tap in a tunnel: every round of the 30 s goes nowhere. When the link
/// comes back, the "on" goes out again with a new change number.
#[test]
fn set_privacy_goes_out_again_after_an_outage_longer_than_30_s() {
    use protocol::{CMD_PRIVACY, PrivacyCmd};
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    c.idle_timeout = Duration::from_millis(500);
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    ingest.answer.store(false, Ordering::Relaxed);
    expect(
        &cbs,
        &Cb::State(State::Disconnected),
        Duration::from_secs(3),
    );
    assert!(s.set_privacy(Some([9; 16])));
    thread::sleep(Duration::from_secs(32));
    let back = Instant::now();
    ingest.answer.store(true, Ordering::Relaxed);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(5));
    let after = || {
        ingest
            .controls
            .lock()
            .unwrap()
            .iter()
            .filter(|(at, cmd, _)| *at >= back && *cmd == CMD_PRIVACY)
            .filter_map(|(_, _, p)| PrivacyCmd::from_payload(p))
            .collect::<Vec<_>>()
    };
    assert!(wait_for(Duration::from_secs(5), || after().len() >= 3));
    assert!(
        after()
            .iter()
            .all(|c| c.change == 2 && c.scene == Some([9; 16])),
        "{:?}",
        after()
    );
    s.skip_end();
    s.stop();
}
