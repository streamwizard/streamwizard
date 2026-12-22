use super::*;

#[test]
fn bitrate_fallback_after_a_second_of_silence_then_feedback_takes_over() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    c.start_bitrate_kbps = 4_000;
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    let s = Arc::new(s);
    let _streamer = Streamer::start(s.clone());

    // A target equal to the encoder's start bitrate: nothing to change.
    ingest.feedback(false, 4_000);
    let got = drain(&cbs, Duration::from_millis(1_500));
    assert!(bitrates(&got).is_empty(), "{got:?}");
    let st = s.stats();
    assert_eq!((st.bitrate_kbps, st.bitrate_source), (4_000, 1), "{st:?}");
    assert_eq!(st.bitrate_target_kbps, 4_000);
    // ~600 B every 10 ms; at least some of it in the last whole second.
    assert!(st.send_rate_kbps > 100, "{st:?}");
    assert!(st.send_rate_kbps * 125 <= st.media_bytes_sent, "{st:?}");

    // The return path dies (the ingest ignores everything); media keeps
    // flowing.
    ingest.answer.store(false, Ordering::Relaxed);
    let t0 = Instant::now();
    // The stats keep the target (the steps); the encoder gets it less the
    // FEC the fallback adds (SWIRL-281: at least 20 %, measured).
    let first = wait_steps(&s, 1, Duration::from_millis(2_500));
    assert!(first >= Duration::from_millis(800), "after ~1 s: {first:?}");
    assert_eq!(s.stats().bitrate_kbps, 2_000);
    let v = expect_bitrate_at_most(&cbs, 1_666, Duration::from_millis(500));
    assert!(v > 0, "{v}");
    wait_steps(&s, 2, Duration::from_millis(3_000));
    let second = t0.elapsed() - first;
    assert!(
        second >= Duration::from_millis(1_800),
        "2 s later: {second:?}"
    );
    let st = s.stats();
    assert_eq!(
        (
            st.bitrate_kbps,
            st.bitrate_source,
            st.bitrate_fallback_steps
        ),
        (1_400, 2, 2),
        "{st:?}"
    );

    // Back: the ingest's target is still its last value, 4000. The encoder
    // has 1400, so it is reported again.
    ingest.answer.store(true, Ordering::Relaxed);
    ingest.feedback(false, 4_000);
    expect(&cbs, &Cb::Bitrate(4_000), Duration::from_secs(2));
    let st = s.stats();
    assert_eq!((st.bitrate_kbps, st.bitrate_source), (4_000, 1), "{st:?}");
}

#[test]
fn no_bitrate_fallback_before_connect_without_sending_or_while_acked() {
    let ingest = TestIngest::start(false);
    let (s, cbs) = start(config(ingest.addr));
    let s = Arc::new(s);
    let streamer = Streamer::start(s.clone());
    // Handshake: every frame is dropped, nothing is sent, nothing is owed.
    let got = drain(&cbs, Duration::from_millis(1_500));
    assert!(bitrates(&got).is_empty(), "{got:?}");
    let st = s.stats();
    assert_eq!(st.state, State::Connecting);
    assert_eq!(st.frames_sent, 0);
    assert_eq!(
        (
            st.bitrate_kbps,
            st.bitrate_source,
            st.bitrate_fallback_steps
        ),
        (2_500, 0, 0),
        "the start bitrate until a target: {st:?}"
    );

    // Connected; this ingest ACKs but never sends a target: quiet.
    ingest.answer.store(true, Ordering::Relaxed);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    let got = drain(&cbs, Duration::from_millis(2_500));
    assert!(bitrates(&got).is_empty(), "{got:?}");
    assert!(s.stats().frames_sent > 50);
    assert!(s.stats().acks > 5);

    // Nothing sent any more (encoder stopped), then the ingest goes quiet:
    // no ACK is owed, so no fallback.
    drop(streamer);
    thread::sleep(Duration::from_millis(300));
    ingest.answer.store(false, Ordering::Relaxed);
    let got = drain(&cbs, Duration::from_millis(2_000));
    assert!(bitrates(&got).is_empty(), "{got:?}");
    let st = s.stats();
    assert_eq!((st.bitrate_kbps, st.bitrate_fallback_steps), (2_500, 0));
}

#[test]
fn bitrate_fallback_stops_at_the_floor() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    c.start_bitrate_kbps = 800;
    c.min_bitrate_kbps = 500;
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    let s = Arc::new(s);
    let _streamer = Streamer::start(s.clone());
    thread::sleep(Duration::from_millis(300));
    ingest.answer.store(false, Ordering::Relaxed);
    // 0.5 × 800 = 400 is below the floor: 500, then no more steps. The
    // encoder gets 500 less the fallback's FEC (SWIRL-281: at least 20 %;
    // it may follow the measured share, but never comes back up).
    wait_steps(&s, 1, Duration::from_millis(2_500));
    expect_bitrate_at_most(&cbs, 416, Duration::from_millis(500));
    let got = drain(&cbs, Duration::from_millis(2_500));
    assert!(bitrates(&got).iter().all(|&k| k <= 416), "{got:?}");
    let st = s.stats();
    assert_eq!(
        (
            st.bitrate_kbps,
            st.bitrate_source,
            st.bitrate_fallback_steps
        ),
        (500, 2, 1)
    );
}

#[test]
fn feedback_targets_are_clamped_to_the_limits() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    c.max_bitrate_kbps = 5_000;
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    ingest.feedback(false, 9_000);
    ingest.feedback(false, 7_000);
    ingest.feedback(false, 100);
    let got = drain(&cbs, Duration::from_millis(400));
    assert_eq!(bitrates(&got), [5_000, 200]);
    let st = s.stats();
    assert_eq!(st.bitrate_target_kbps, 100, "as received");
    assert_eq!(st.bitrate_kbps, 200);
}

/// Bitrate control with pacing (SWIRL-38 with SWIRL-135): the send rate
/// counts what the pacer puts on the wire, not what `send_frame` takes, and
/// frames the pacer drops as stale count as nothing sent.
#[test]
fn send_rate_follows_the_paced_wire_not_the_queued_frames() {
    let ingest = TestIngest::start(true);
    let (s, cbs) = start(config(ingest.addr));
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    // 240 kbit/s of full 1200 B datagrams: 25 per second. The streamer
    // offers about 100 one-datagram audio frames per second (600 B each).
    s.set_pacing_rate(240);
    let s = Arc::new(s);
    let streamer = Streamer::start(s.clone());
    thread::sleep(Duration::from_millis(2_500));
    let st = s.stats();
    drop(streamer);
    assert!(st.frames_dropped_pacer > 0, "{st:?}");
    // 25 × 600 B × 8 = 120 kbit/s of payload; the offered load is ~480.
    assert!(
        (60..=180).contains(&st.send_rate_kbps),
        "send rate {} kbit/s: {st:?}",
        st.send_rate_kbps
    );
    // Media sent is what went out, far below what was accepted.
    assert!(st.media_bytes_sent * 2 < st.frames_accepted * 600, "{st:?}");
    // The ingest ACKs what arrives: no fallback step.
    assert_eq!((st.bitrate_kbps, st.bitrate_fallback_steps), (2_500, 0));
}
