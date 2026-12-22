use super::*;

#[test]
fn stream_key_formats() {
    assert_eq!(parse_stream_key("abc"), "abc");
    assert_eq!(parse_stream_key("#!::r=abc,m=request"), "abc");
    assert_eq!(parse_stream_key("#!::u=me,r=abc"), "abc");
    assert_eq!(parse_stream_key("#!::m=request"), "");
    assert_eq!(parse_stream_key(""), "");
}

/// The queue counters follow what `fan_out` did: queued messages, and
/// one refused per full-queue event (the rest of that frame is not
/// tried).
#[test]
fn fan_out_counts_queued_and_refused_messages() {
    let (s, rx) = subscriber(4);
    let counters = s.counters.clone();
    let mut subs = vec![s];
    let stats = ServerStats::default();
    let mut log = LogLimiter::new(2);
    let chunks: Vec<Arc<[u8]>> = (0..3u8).map(|i| Arc::from(&[i; 8][..])).collect();
    let owner = RouteOwner::SrtInput(7);
    // Joins with 3, then 3 more of which 1 fits.
    fan_out(
        &mut subs,
        &chunks,
        Join::Here(&chunks, None),
        Instant::now(),
        (owner, &stats, &mut log),
    );
    fan_out(
        &mut subs,
        &chunks,
        Join::Wait,
        Instant::now(),
        (owner, &stats, &mut log),
    );
    assert_eq!(counters.queued.load(Ordering::Relaxed), 4);
    assert_eq!(counters.dropped_full.load(Ordering::Relaxed), 1);
    assert_eq!(rx.try_iter().count(), 4);
    assert!(!subs[0].started, "waits for the next keyframe again");
}

/// A caller's sender over real libsrt: it logs its stats line with the
/// queue and libsrt send-side figures, and no key; when the session
/// drops its queue it ends with the session's reason.
#[test]
fn sender_logs_caller_stats() {
    let out = output();
    let (reg, mut rx) = out.register(sid(161), &keys(&["stats-key-0123456789"]));
    let sock = connect(&out, "stats-key-0123456789").unwrap();
    let caller = handed(&mut rx).unwrap();
    let (tx, queue) = sync_channel::<Arc<[u8]>>(16);
    let counters = QueueCounters::default();
    for _ in 0..3 {
        tx.send(Arc::from(&[0x47u8; MESSAGE_LEN][..])).unwrap();
        counters.queued.fetch_add(1, Ordering::Relaxed);
    }
    drop(tx);
    let sink = LogSink::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(sink.clone())
        .with_ansi(false)
        .with_max_level(tracing::Level::DEBUG)
        .finish();
    let stats = ServerStats::default();
    let (reason, sent) = tracing::subscriber::with_default(subscriber, || {
        send_loop(
            &caller.socket,
            &queue,
            &counters,
            (RouteOwner::Live(sid(161)), caller.peer, &stats),
            Duration::ZERO,
            Duration::ZERO,
        )
    });
    assert_eq!((reason, sent), ("session ended", 3));
    assert_eq!(stats.snapshot().srt_messages_out, 3);
    let log = String::from_utf8_lossy(&lock(&sink.0)).into_owned();
    let line = log
        .lines()
        .rfind(|l| l.contains("SRT output: caller stats"))
        .unwrap_or_else(|| panic!("no stats line: {log}"));
    eprintln!("{line}");
    assert!(line.contains(CALLER_STATS_TARGET), "{line}");
    for field in [
        "queued=3",
        "sent=3",
        "dropped_queue_full=0",
        "dropped_send_timeout=0",
        "queue_depth=0",
        "srt_stats=true",
        "snd_buf_pkts=",
        "snd_buf_ms=",
        "snd_drop_pkts=",
        "retrans_pkts=",
        "rtt_ms=",
        "send_mbps=",
        "flight_pkts=",
    ] {
        assert!(line.contains(field), "{field} missing: {line}");
    }
    assert!(!log.contains("stats-key"), "no key in the log: {log}");

    // A queue the session dropped for a reason ends with that reason.
    for (reason, text) in [
        (CloseReason::VideoOutage, "video outage"),
        (CloseReason::KeyMoved, "output key moved"),
    ] {
        let (tx, queue) = sync_channel::<Arc<[u8]>>(1);
        let counters = QueueCounters::default();
        counters.set_close_reason(reason);
        drop(tx);
        let got = send_loop(
            &caller.socket,
            &queue,
            &counters,
            (RouteOwner::Live(sid(161)), caller.peer, &stats),
            CALLER_STATS_EVERY,
            Duration::ZERO,
        );
        assert_eq!(got, (text, 0));
    }
    drop((sock, reg));
}

/// The fixture TS through a passthrough output: a caller that joins
/// mid-stream starts at a keyframe; a stalled one (full queue) only
/// loses its own messages and resyncs at a keyframe; the fast one
/// gets every byte.
#[test]
fn passthrough_gates_and_isolates_a_stalled_caller() {
    use crate::ts::demux::demux;
    let ts = crate::ts_gate::tests::fixture_ts();
    let msgs: Vec<&[u8]> = ts.chunks(MESSAGE_LEN).collect();
    let stats = Arc::new(ServerStats::default());
    let mut out = SessionOutput::passthrough(
        RouteOwner::SrtInput(1),
        16,
        stats.clone(),
        GateConfig::default(),
    );
    let (fast, fast_rx) = subscriber(100_000);
    let (slow, slow_rx) = subscriber(4);
    out.subscribers.push(fast);
    out.subscribers.push(slow);
    let mut late_rx = None;
    for (i, m) in msgs.iter().enumerate() {
        if i == msgs.len() / 3 {
            let (late, rx) = subscriber(100_000);
            out.subscribers.push(late);
            late_rx = Some(rx);
        }
        out.on_ts(m);
    }
    assert_eq!(drain(&fast_rx), ts, "the fast caller gets everything");
    let late = drain(late_rx.as_ref().unwrap());
    let d = demux(&late).unwrap();
    assert_eq!(d.cc_errors, 0);
    assert!(d.pes[0].pid == crate::ts::PID_VIDEO && d.pes[0].random_access);
    assert!(late.len() < ts.len() * 3 / 4);
    // The stalled caller got its first 4 messages, then drops.
    assert_eq!(drain(&slow_rx).len(), 4 * MESSAGE_LEN);
    assert!(out.subscribers[1].dropped > 0);
    assert!(stats.snapshot().srt_messages_dropped > 0);
    let p = out.passthrough_stats().unwrap();
    assert_eq!(p.messages, msgs.len() as u64);
    assert_eq!(p.bytes, ts.len() as u64);
    assert!(p.gate_starts >= 3, "{p:?}");
    assert_eq!(p.plain_starts, 0);
    // A muxed output ignores relayed TS, and the other way round.
    let mut mux = SessionOutput::new(sid(9), 16, stats);
    mux.on_ts(msgs[0]);
    assert!(mux.passthrough_stats().is_none());
}

/// With the gate off a caller starts at the next message, as
/// ingest-media.
#[test]
fn passthrough_without_gate_starts_at_once() {
    let ts = crate::ts_gate::tests::fixture_ts();
    let msgs: Vec<&[u8]> = ts.chunks(MESSAGE_LEN).collect();
    let gate = GateConfig {
        enabled: false,
        ..GateConfig::default()
    };
    let mut out = SessionOutput::passthrough(RouteOwner::SrtInput(2), 16, Arc::default(), gate);
    out.on_ts(msgs[0]);
    let (s, rx) = subscriber(100_000);
    out.subscribers.push(s);
    for m in &msgs[1..] {
        out.on_ts(m);
    }
    assert_eq!(drain(&rx), ts[MESSAGE_LEN..]);
    assert_eq!(out.passthrough_stats().unwrap().plain_starts, 1);
    assert_eq!(format!("{}", RouteOwner::SrtInput(2)), "srt-in-2");
}
