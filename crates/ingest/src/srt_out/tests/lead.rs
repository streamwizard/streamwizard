use super::*;

// ----- caller lead (SWIRL-185) -----

/// The hold's cap is the lead at 20 Mbit/s, at least 512 KiB. Held
/// messages are due from one lead after the first on, at 4x real time
/// (so a lead of 400 ms is caught up 533 ms after the first); at the cap
/// all of them are due at once.
#[test]
fn lead_hold_caps_and_paces() {
    assert!(LeadHold::new(Duration::ZERO).is_none());
    assert_eq!(LeadHold::cap_for(Duration::from_millis(400)), 1_000_000);
    assert_eq!(LeadHold::cap_for(Duration::from_secs(3)), 7_500_000);
    assert_eq!(LeadHold::cap_for(Duration::from_millis(10)), 512 * 1024);
    let ms = Duration::from_millis;
    let msg: Arc<[u8]> = Arc::from(&[0x47u8; MESSAGE_LEN][..]);
    let t0 = Instant::now();
    let mut h = LeadHold::new(ms(400)).unwrap();
    assert!(h.next_due().is_none() && !h.sending(t0 + ms(9_000)));
    // One message every 10 ms, as a stream would come, each looked at
    // as the sender loop does: hold, then send what is due.
    let mut sent_at = Vec::new();
    for i in 0..100u64 {
        let now = t0 + ms(10 * i);
        assert!(!h.hold(msg.clone(), now));
        assert_eq!(h.sending(now), 10 * i >= 400, "{i}");
        while h.pop_due(now).is_some() {
            sent_at.push(10 * i);
        }
    }
    // Received at 10 i ms, sent at 400 + 10 i / 4 (on the 10 ms grid)
    // until that catches up at 533 ms; then each as it comes.
    assert_eq!(sent_at.len(), 100);
    assert!(h.held.is_empty());
    for (i, at) in sent_at.iter().enumerate() {
        let due = (400 + 10 * i as u64 / 4).max(10 * i as u64);
        assert_eq!(*at, due.next_multiple_of(10), "message {i}");
    }
    assert_eq!(sent_at[..3], [400, 410, 410]);

    // At the cap: everything at once.
    let mut h = LeadHold::new(ms(400)).unwrap();
    let mut n = 0;
    while !h.hold(msg.clone(), t0) {
        n += 1;
    }
    assert_eq!(n + 1, 1_000_000_u64.div_ceil(MESSAGE_LEN as u64));
    assert!(!h.hold(msg.clone(), t0), "reported once");
    assert!(h.sending(t0));
    let mut popped = 0;
    while h.pop_due(t0).is_some() {
        popped += 1;
    }
    assert_eq!((popped, h.bytes), (n + 2, 0));
    assert_eq!(h.peak, (n as usize + 2) * MESSAGE_LEN);
}

/// Video PES starts in `msg` (whole TS packets): their PTS (90 kHz).
fn video_pts_in(msg: &[u8]) -> Vec<u64> {
    msg.chunks(TS_PACKET_LEN)
        .filter(|p| {
            p.len() == TS_PACKET_LEN
                && p[1] & 0x40 != 0
                && ((u16::from(p[1] & 0x1f) << 8) | u16::from(p[2])) == PID_VIDEO
        })
        .filter_map(pes_pts)
        .collect()
}

/// What one real caller of a muxed output got, fed in real time.
struct LeadRun {
    /// The caller's bytes, and the bytes queued for it (a subscriber
    /// without a sender thread next to it).
    ts: Vec<u8>,
    queued: Vec<u8>,
    /// When the session queued the caller's first message (its entry
    /// keyframe), and when `recv` gave it to the caller.
    first_queued: Instant,
    first_received: Instant,
    /// The first message's play time (below) on the `Instant` clock.
    first_play: Instant,
    /// (play time, PTS) of every video PES start the caller got: libsrt's
    /// TSBPD play time of its message (`srctime`, µs), the sender's send
    /// time + the latency. (The time `recv` returns is no measure: the
    /// receiver's libsrt gives the first messages of a connection up to
    /// the latency early, on the 50 ms receive timeout, with or without
    /// a lead.)
    video: Vec<(i64, u64)>,
    /// (capture time, hand-in time on libsrt's clock, µs) of every video
    /// frame from the caller's entry keyframe on: one per PES of `video`.
    handed: Vec<(u64, i64)>,
}

/// `secs` of the H.264 fixture through a real SRT output with `lead`
/// to a real caller, each frame handed in at its release time.
fn lead_run(lead: Duration, secs: u64, n: u64) -> LeadRun {
    let srt = output_with_lead(lead, 1 << 14);
    let key = format!("lead-key-{n}-0123456789");
    let (reg, mut rx) = srt.register(sid(n), &keys(&[&key]));
    let sock = connect(&srt, &key).unwrap();
    let caller = handed(&mut rx).unwrap();
    let media = real_media(VideoCodec::H264, secs);
    let frames = released(&media, n << 40, 0, (u64::MAX, u64::MAX));
    let t0 = Instant::now() + Duration::from_millis(100);
    let mut out = SessionOutput::new(sid(n), 1 << 14, Arc::default()).with_clock(t0);
    assert!(out.attach(caller, &reg));
    let (direct, direct_rx) = subscriber(1 << 20);
    out.subscribers.push(direct);
    let stop = Arc::new(AtomicBool::new(false));
    let receiver = {
        let stop = stop.clone();
        std::thread::spawn(move || {
            let mut got = Vec::new();
            let mut buf = [0u8; 1500];
            while !stop.load(Ordering::SeqCst) {
                match sock.recv_with_time(&mut buf) {
                    Ok(r) => got.push((Instant::now(), r.srctime_us, buf[..r.len].to_vec())),
                    Err(e) if e.kind() == ErrorKind::Timeout => {}
                    Err(e) => panic!("caller: {e}"),
                }
            }
            got
        })
    };
    let mut first_queued = None;
    let mut handed = Vec::new();
    for (f, r) in &frames {
        let at = t0 + Duration::from_micros(*r);
        std::thread::sleep(at.saturating_duration_since(Instant::now()));
        out.on_frame(f, Some(*r));
        out.tick(*r);
        if first_queued.is_none() && out.subscribers.iter().any(|s| s.started) {
            first_queued = Some(Instant::now());
        }
        if first_queued.is_some()
            && matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta)
        {
            handed.push((f.capture_ts, Instant::now()));
        }
    }
    // The SRT latency (120 ms) and the lead.
    std::thread::sleep(lead + Duration::from_millis(500));
    stop.store(true, Ordering::SeqCst);
    let got = receiver.join().unwrap();
    drop((out, reg, srt));
    // libsrt's clock against `Instant`.
    let (clock_at, clock_us) = (Instant::now(), srt::time_now());
    let play_at = |us: i64| {
        let ahead = Duration::from_micros(clock_us.saturating_sub(us).max(0) as u64);
        clock_at - ahead
    };
    let mut video = Vec::new();
    for (_, play, m) in &got {
        assert!(*play > 0, "libsrt gives a play time");
        video.extend(video_pts_in(m).into_iter().map(|p| (*play, p)));
    }
    let srt_us = |t: Instant| clock_us - clock_at.duration_since(t).as_micros() as i64;
    LeadRun {
        ts: got.iter().flat_map(|(.., m)| m.clone()).collect(),
        queued: drain(&direct_rx),
        first_queued: first_queued.expect("the caller started"),
        first_received: got[0].0,
        first_play: play_at(got[0].1),
        video,
        handed: handed.into_iter().map(|(c, t)| (c, srt_us(t))).collect(),
    }
}

/// For each video PES after the first, ms: when its frame was handed in
/// after the first's, and its lead margin: that minus when it played
/// after the first was due, `delay_ms` after it was handed in. Against
/// hand-in times, not PTS, and when the first was due, not when it played
/// (SWIRL-326): a feeder thread woken late hands the first frames in
/// at once, a sender thread woken late at the end of the lead plays the
/// first late (seen 30-60 ms under parallel builds), and every margin
/// would move with either.
fn lead_margins(r: &LeadRun, delay_ms: f64) -> Vec<(f64, f64)> {
    let ms = |us: i64| us as f64 / 1000.0;
    assert_eq!(
        r.handed.len(),
        r.video.len(),
        "a hand-in time per video PES"
    );
    let ((_, p0), (c0, h0)) = (r.video[0], r.handed[0]);
    r.video[1..]
        .iter()
        .zip(&r.handed[1..])
        .map(|(&(a, p), &(c, h))| {
            let pts_ms = (p.wrapping_sub(p0) & PTS_MASK) as f64 / 90.0;
            let capture_ms = (c - c0) as f64 / 1000.0;
            assert!(
                (pts_ms - capture_ms).abs() < 1.0,
                "PES {pts_ms} ms is frame {capture_ms} ms"
            );
            let handed_ms = ms(h - h0);
            (handed_ms, handed_ms - (ms(a - h0) - delay_ms))
        })
        .collect()
}

fn median(v: &[f64]) -> f64 {
    let mut v = v.to_vec();
    v.sort_by(f64::total_cmp);
    v[v.len() / 2]
}

/// The value at fraction `q` (0..=1) of the sorted values, nearest
/// rank below.
fn percentile(v: &[f64], q: f64) -> f64 {
    let mut v = v.to_vec();
    v.sort_by(f64::total_cmp);
    v[((v.len() - 1) as f64 * q) as usize]
}

fn min_max(v: &[f64]) -> (f64, f64) {
    v.iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), x| {
            (lo.min(*x), hi.max(*x))
        })
}

/// A real caller with the default lead (800 ms) gets nothing for the lead after its
/// keyframe was queued, then the held stream in one burst, and from
/// then on every frame arrives the lead earlier against its hand-in time
/// than the first one was due (the lead margin OBS's Media Source lacks); with
/// lead 0 the margin is about 0 (the behaviour before). The bytes are
/// the same with and without the lead, exactly what the session
/// queued, and start at PAT, PMT and a keyframe with continuous
/// counters. Real time, about 8 s.
#[test]
fn caller_lead_holds_then_bursts() {
    let _timing = timing();
    let lead = DEFAULT_CALLER_LEAD;
    let lead_ms = lead.as_millis() as f64;
    let with = lead_run(lead, 3, 1851);
    let without = lead_run(Duration::ZERO, 3, 1852);
    for (run, label) in [(&with, "lead 800"), (&without, "lead 0")] {
        assert!(
            run.ts == run.queued,
            "{label}: the caller gets what was queued"
        );
        let c = continuity(&run.ts);
        assert!(c.video.len() > 60, "{label}: {} video PES", c.video.len());
    }
    assert!(
        with.ts == without.ts,
        "the same bytes with and without the lead"
    );

    // Nothing before the lead: the first message's play time is the
    // lead + the SRT latency (120 ms) after it was queued (`recv` gave
    // it earlier, never before the lead).
    let ms = |d: Duration| d.as_secs_f64() * 1000.0;
    let wait = |r: &LeadRun| {
        (
            ms(r.first_play.saturating_duration_since(r.first_queued)),
            ms(r.first_received.saturating_duration_since(r.first_queued)),
        )
    };
    let ((p_with, r_with), (p_without, r_without)) = (wait(&with), wait(&without));
    eprintln!(
        "first message after it was queued: lead 800 played {p_with:.1} ms (received {r_with:.1}), lead 0 played {p_without:.1} ms (received {r_without:.1})"
    );
    let latency = 120.0;
    assert!(
        (lead_ms + latency - 10.0..lead_ms + latency + 100.0).contains(&p_with),
        "lead 800: first message played {p_with:.1} ms after it was queued"
    );
    assert!(r_with >= lead_ms - 5.0, "lead 800: received {r_with:.1} ms");
    assert!(
        (latency - 10.0..latency + 100.0).contains(&p_without),
        "lead 0: first message played {p_without:.1} ms after it was queued"
    );
    // The held frames: at 4x real time after the first was due (times
    // after the first's hand-in / 4).
    let m = lead_margins(&with, lead_ms + latency);
    let late: Vec<f64> = m
        .iter()
        .filter(|(t, _)| *t < lead_ms - 100.0)
        .map(|(t, margin)| t - margin - t / f64::from(LEAD_SEND_SPEED))
        .collect();
    let (early, worst) = min_max(&late);
    eprintln!(
        "held: {} video PES, arrival - hand-in/4 after the first: {early:.1}..{worst:.1} ms",
        late.len()
    );
    assert!(late.len() >= 8, "{late:?}");
    // Up to 100 ms late: frames due before a first message played late go
    // with it, and it may be that late (above).
    assert!(
        early > -25.0 && worst < 100.0,
        "the held frames come at 4x real time: arrival - hand-in/4 (ms after the first was due) {late:?}"
    );

    // Steady state: from hand-in lead + 300 ms on.
    let steady = |m: &[(f64, f64)]| -> Vec<f64> {
        m.iter()
            .filter(|(t, _)| *t > lead_ms + 300.0)
            .map(|(_, margin)| *margin)
            .collect()
    };
    let s_with = steady(&m);
    let s_without = steady(&lead_margins(&without, latency));
    let ((lo_w, hi_w), (lo_o, hi_o)) = (min_max(&s_with), min_max(&s_without));
    let (med_w, med_o) = (median(&s_with), median(&s_without));
    // The 5th percentile, not the minimum: the play time is libsrt's
    // send time + latency, so a feeder or sender thread that the
    // scheduler wakes late under a parallel test run sends one frame
    // late and lowers its margin (seen: one frame 150 ms low, the rest
    // fine). A lead that is not held lowers every frame's margin to
    // about 0, which this still fails on.
    let (p5_w, p5_o) = (percentile(&s_with, 0.05), percentile(&s_without, 0.05));
    eprintln!(
        "lead margin, steady state: lead 800 median {med_w:.1} ms (p5 {p5_w:.1}, min {lo_w:.1}, max {hi_w:.1}, {} frames); lead 0 median {med_o:.1} ms (p5 {p5_o:.1}, min {lo_o:.1}, max {hi_o:.1}, {} frames)",
        s_with.len(),
        s_without.len()
    );
    assert!(s_with.len() > 40 && s_without.len() > 40);
    assert!(
        p5_w >= lead_ms - 100.0,
        "lead 800: 95% of frames have a margin of at least the lead - 100 ms: p5 {p5_w:.1} ms (min {lo_w:.1})"
    );
    assert!(
        (med_w - lead_ms).abs() <= 50.0,
        "lead 800: median margin {med_w:.1} ms"
    );
    assert!(
        med_o.abs() <= 50.0 && hi_o <= 100.0,
        "lead 0: margin about 0: median {med_o:.1} ms, max {hi_o:.1} ms"
    );
}

/// The burst through libsrt: 800 messages queued at once (1 MB, the
/// lead at 20 Mbit/s, and more) with lead 400 fill the hold's cap, go
/// out early (a warning) and all arrive, in order, none dropped by the
/// sender (libsrt's default `SRTO_MAXBW` is unlimited).
#[test]
fn lead_burst_reaches_the_caller_whole() {
    // Its 800-message burst and the lead timing test disturb each other.
    let _timing = timing();
    let out = output();
    let (reg, mut rx) = out.register(sid(1853), &keys(&["burst-key-0123456789"]));
    let sock = connect(&out, "burst-key-0123456789").unwrap();
    let caller = handed(&mut rx).unwrap();
    let (tx, queue) = sync_channel::<Arc<[u8]>>(1024);
    let counters = QueueCounters::default();
    let stats = ServerStats::default();
    let sink = LogSink::default();
    let n = 800u32;
    let start = Instant::now();
    for i in 0..n {
        let mut m = [0x47u8; MESSAGE_LEN];
        m[1..5].copy_from_slice(&i.to_be_bytes());
        tx.send(Arc::from(&m[..])).unwrap();
        counters.queued.fetch_add(1, Ordering::Relaxed);
    }
    let (ended, got) = std::thread::scope(|scope| {
        let (caller, counters, stats, sink) = (&caller, &counters, &stats, &sink);
        let sender = scope.spawn(move || {
            let subscriber = tracing_subscriber::fmt()
                .with_writer(sink.clone())
                .with_ansi(false)
                .with_max_level(tracing::Level::INFO)
                .finish();
            tracing::subscriber::with_default(subscriber, || {
                send_loop(
                    &caller.socket,
                    &queue,
                    counters,
                    (RouteOwner::Live(sid(1853)), caller.peer, stats),
                    CALLER_STATS_EVERY,
                    Duration::from_millis(400),
                )
            })
        });
        let mut got: Vec<(Instant, u32)> = Vec::new();
        let mut buf = [0u8; 1500];
        let end = Instant::now() + Duration::from_secs(5);
        while got.len() < n as usize && Instant::now() < end {
            match sock.recv(&mut buf) {
                Ok(len) => {
                    assert_eq!(len, MESSAGE_LEN);
                    let i = u32::from_be_bytes(buf[1..5].try_into().unwrap());
                    got.push((Instant::now(), i));
                }
                Err(e) if e.kind() == ErrorKind::Timeout => {}
                Err(e) => panic!("caller: {e}"),
            }
        }
        let s = caller.socket.stats(false).unwrap();
        eprintln!(
            "burst: {} of {n} messages, first after {:.1} ms, all within {:.1} ms; sender drops {}, retransmits {}, max bw {:.0} Mbit/s",
            got.len(),
            got[0].0.duration_since(start).as_secs_f64() * 1000.0,
            got.last().unwrap().0.duration_since(got[0].0).as_secs_f64() * 1000.0,
            s.pkt_snd_drop_total,
            s.pkt_retrans_total,
            s.mbps_max_bw
        );
        assert_eq!(s.pkt_snd_drop_total, 0, "the sender dropped nothing");
        drop(tx);
        (sender.join().unwrap(), got)
    });
    assert_eq!(ended, ("session ended", u64::from(n)));
    let order: Vec<u32> = got.iter().map(|g| g.1).collect();
    assert!(
        order == (0..n).collect::<Vec<_>>(),
        "every message, in order"
    );
    // The cap (1 MB, 760 messages) sent them before the lead was up.
    assert!(
        got[0].0.duration_since(start) < Duration::from_millis(400),
        "sent early at the cap"
    );
    let log = String::from_utf8_lossy(&lock(&sink.0)).into_owned();
    assert!(log.contains("caller lead buffer full"), "{log}");
    assert!(log.contains("caller lead sent"), "{log}");
    assert!(!log.contains("burst-key"), "no key in the log: {log}");
    drop((sock, reg));
}

/// SWIRL-137: the session ends (the phone stopped) while the lead still
/// holds the end of the stream: the caller gets all of it before the
/// socket closes, and the thread ends soon after (ACKs + the latency).
#[test]
fn held_lead_reaches_the_caller_at_a_session_end() {
    let _timing = timing();
    let out = output();
    let (reg, mut rx) = out.register(sid(1854), &keys(&["tail-key-0123456789"]));
    let sock = connect(&out, "tail-key-0123456789").unwrap();
    let caller = handed(&mut rx).unwrap();
    let (tx, queue) = sync_channel::<Arc<[u8]>>(1024);
    let counters = QueueCounters::default();
    let stats = ServerStats::default();
    let n = 50u32;
    for i in 0..n {
        let mut m = [0x47u8; MESSAGE_LEN];
        m[1..5].copy_from_slice(&i.to_be_bytes());
        tx.send(Arc::from(&m[..])).unwrap();
    }
    // The phone stopped: the session drops the queue at once, all 50
    // still held.
    counters.set_close_reason(CloseReason::StreamEnded);
    drop(tx);
    let start = Instant::now();
    let (ended, took, got, last) = std::thread::scope(|scope| {
        let (caller, counters, stats) = (&caller, &counters, &stats);
        let sender = scope.spawn(move || {
            let r = send_loop(
                &caller.socket,
                &queue,
                counters,
                (RouteOwner::Live(sid(1854)), caller.peer, stats),
                CALLER_STATS_EVERY,
                Duration::from_millis(400),
            );
            (r, start.elapsed())
        });
        let mut got = Vec::new();
        let mut buf = [0u8; 1500];
        let end = Instant::now() + Duration::from_secs(5);
        while got.len() < n as usize && Instant::now() < end {
            match sock.recv(&mut buf) {
                Ok(_) => got.push(u32::from_be_bytes(buf[1..5].try_into().unwrap())),
                Err(e) if e.kind() == ErrorKind::Timeout => {}
                Err(e) => panic!("caller: {e}"),
            }
        }
        let last = start.elapsed();
        let (r, took) = sender.join().unwrap();
        (r, took, got, last)
    });
    eprintln!("session end -> last message {last:?}, caller thread done: {took:?}");
    assert_eq!(ended, ("stream ended", u64::from(n)));
    assert_eq!(
        got,
        (0..n).collect::<Vec<_>>(),
        "every held message, in order"
    );
    // The lead (400 ms), the ACKs, the caller's latency (120 ms) and the
    // slack.
    assert!(took < Duration::from_millis(1500), "{took:?}");
    // A caller on a busy machine hands the last message out later than its
    // latency: the connection must still be open then.
    assert!(
        took >= last + Duration::from_millis(100),
        "{last:?}, {took:?}"
    );
    drop((sock, reg));
}
