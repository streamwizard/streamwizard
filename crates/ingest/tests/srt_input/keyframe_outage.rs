use super::*;

/// The keyframe gate: an OBS caller that joins mid-stream starts with PAT,
/// PMT and a keyframe, so the join offset (delay map 5d) is gone; with the
/// gate off it starts wherever the stream is, as ingest-media.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keyframe_gate_starts_callers_at_a_keyframe() {
    let ts = fixture_ts(2);
    // Join points inside the 1 s GOP of the fixture.
    let joins = [1300u64, 2550, 3800, 5050, 6700];
    let mut offsets = Vec::new();
    for gate in [true, false] {
        let (control_mock, _control) = Control::start().await;
        let name = if gate {
            "srt-in-gate-on"
        } else {
            "srt-in-gate-off"
        };
        let ingest = ingest(name, &control_mock, |c| {
            c.srt_input_settings.gate.enabled = gate;
            // One caller per join point, more than the default cap.
            c.srt_caller_caps.per_key = joins.len();
        })
        .await;
        let sock = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).unwrap();
        assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
        let sender = Sender::start(sock, Arc::new(ts.messages.clone()), 1.0, true);
        let t0 = loop {
            if let Some(t) = sender.started_at() {
                break t;
            }
            tokio::time::sleep(Duration::from_millis(1)).await;
        };
        let mut pullers = Vec::new();
        for ms in joins {
            tokio::time::sleep_until((t0 + Duration::from_millis(ms)).into()).await;
            let attached = Instant::now();
            pullers.push((
                attached,
                Puller::start(ingest.srt_addr.unwrap(), OUT, Duration::from_secs(2), true),
            ));
        }
        let sock = sender.join().await.unwrap();
        tokio::time::sleep(Duration::from_millis(500)).await;
        let mut mode = Vec::new();
        for (attached, p) in pullers {
            let got = p.finish().await;
            let first = got.first().expect("data").0;
            let bytes = concat(&got);
            let d = demux(&program(&bytes)).unwrap();
            let offset = join_offset_ms(&d).expect("audio and a keyframe");
            if gate {
                assert_eq!(pid(&bytes), 0, "PAT first");
                assert_eq!(pid(&bytes[TS_PACKET_LEN..]), PID_PMT, "then the PMT");
                assert!(
                    d.pes[0].pid == PID_VIDEO && d.pes[0].random_access,
                    "the first PES is a keyframe"
                );
                assert_eq!(d.cc_errors, 0);
                // Audio starts with the keyframe, not before it.
                assert!(offset < 40.0, "offset {offset} ms");
            }
            mode.push((offset, (first - attached).as_millis() as u64));
        }
        drop(sock);
        let snap = ingest.stop().await;
        if gate {
            assert_eq!(snap.srt_in_gate_starts, joins.len() as u64);
            assert_eq!(snap.srt_in_gate_fallbacks, 0);
        } else {
            assert_eq!(snap.srt_in_gate_starts, 0);
        }
        offsets.push(mode);
    }
    eprintln!(
        "join offset ms / first data after attach ms, gate on: {:?}",
        offsets[0]
    );
    eprintln!(
        "join offset ms / first data after attach ms, gate off: {:?}",
        offsets[1]
    );
    // Gate off: OBS would sit up to one GOP behind for good.
    let off_mean = offsets[1].iter().map(|o| o.0).sum::<f64>() / joins.len() as f64;
    let on_mean = offsets[0].iter().map(|o| o.0).sum::<f64>() / joins.len() as f64;
    assert!(off_mean > 200.0, "gate off: mean offset {off_mean} ms");
    assert!(on_mean < 40.0, "gate on: mean offset {on_mean} ms");
}

/// A stream without `random_access_indicator`: the first caller waits out
/// the bound and then gets plain passthrough (logged once); later callers
/// start at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keyframe_gate_falls_back_without_an_indicator() {
    let (control_mock, _control) = Control::start().await;
    let ingest = ingest("srt-in-gate-fallback", &control_mock, |c| {
        c.srt_input_settings.gate.timeout = Duration::from_millis(1500);
        // The join times below are the gate's alone (the caller lead,
        // SWIRL-185, adds its own time; `srt_out.rs` tests it).
        c.srt_caller_lead = Duration::ZERO;
    })
    .await;
    let ts = without_rai(&fixture_ts(2));
    let sock = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).unwrap();
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    let sender = Sender::start(sock, Arc::new(ts.messages.clone()), 1.0, true);
    tokio::time::sleep(Duration::from_millis(500)).await;
    let attached = Instant::now();
    let first = Puller::start(ingest.srt_addr.unwrap(), OUT, Duration::from_secs(2), true);
    tokio::time::sleep(Duration::from_millis(2500)).await;
    let attached2 = Instant::now();
    let second = Puller::start(ingest.srt_addr.unwrap(), OUT, Duration::from_secs(2), true);
    let sock = sender.join().await.unwrap();
    tokio::time::sleep(Duration::from_millis(800)).await;
    let a = first.finish().await;
    let b = second.finish().await;
    let wait_a = a[0].0 - attached;
    let wait_b = b[0].0 - attached2;
    eprintln!("no indicator: first caller's data after {wait_a:?}, second after {wait_b:?}");
    assert!(
        wait_a >= Duration::from_millis(1400) && wait_a < Duration::from_millis(2500),
        "the first waits out the bound: {wait_a:?}"
    );
    assert!(
        wait_b < Duration::from_millis(400),
        "later callers start at once: {wait_b:?}"
    );
    // Plain passthrough: the bytes are the stream's own from some message on.
    let bytes = concat(&a);
    let i = ts
        .messages
        .iter()
        .position(|(_, m)| *m == a[0].1)
        .expect("a message of the stream");
    let expect: Vec<u8> = ts.messages[i..]
        .iter()
        .flat_map(|(_, m)| m.iter().copied())
        .collect();
    assert!(
        bytes == expect,
        "the stream from that message on, unchanged"
    );
    drop(sock);
    let snap = ingest.stop().await;
    assert_eq!(snap.srt_in_gate_fallbacks, 2);
    assert_eq!(snap.srt_in_gate_starts, 0);
}

/// SWIRL-164: the sender's video stops for 1.5 s while audio goes on
/// (SWIRL-163: ffmpeg as SRT sender with a 3 s hole left OBS's Media Source
/// distorted for the rest of the run). With a 500 ms threshold the ingest
/// closes the OBS caller during the hole. A caller that connects during it,
/// as OBS does after its reconnect delay, gets nothing until video is back
/// and starts at the keyframe there with PAT and PMT in front: nothing from
/// inside the hole reaches it, and what it gets decodes cleanly.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn video_outage_closes_relayed_callers() {
    let (control_mock, _control) = Control::start().await;
    let ingest = ingest("srt-in-video-outage", &control_mock, |c| {
        c.srt_video_outage = VideoOutageConfig {
            mode: VideoOutageMode::Close,
            threshold: Duration::from_millis(500),
        };
    })
    .await;
    // Video back at 3 s with a keyframe.
    let (hole_from, hole_to) = (1_500_000u64, 3_000_000u64);
    let ts = fixture_ts_without_video(1, hole_from, hole_to);
    let output = ingest.srt_addr.unwrap();
    let sock = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).unwrap();
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    let first = Puller::start(output, OUT, Duration::from_secs(3), true);
    assert!(first.wait_connected(Duration::from_secs(3)).await);
    // The relay attaches it within one receive poll.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let sender = Sender::start(sock, Arc::new(ts.messages.clone()), 1.0, true);
    let t0 = loop {
        if let Some(t) = sender.started_at() {
            break t;
        }
        tokio::time::sleep(Duration::from_millis(1)).await;
    };
    assert!(
        wait_for(Duration::from_secs(4), || first.closed()).await,
        "the ingest closes the caller in the hole"
    );
    // 1.5 s + 0.5 s of media, plus the ingress latency; video is back at
    // 3 s.
    let closed = t0.elapsed();
    let second = Puller::start(output, OUT, Duration::from_secs(2), true);
    assert!(second.wait_connected(Duration::from_secs(2)).await);
    let connected = t0.elapsed();
    let sock = sender.join().await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    let a = first.finish().await;
    let b = second.finish().await;
    drop(sock);
    let snap = ingest.stop().await;
    eprintln!(
        "video outage: first caller closed after {closed:?}, second connected after \
         {connected:?}, its first data after {:?}",
        b.first().map(|m| m.0 - t0)
    );
    assert!(
        closed > Duration::from_millis(1900) && closed < Duration::from_millis(2700),
        "closed at {closed:?}"
    );
    assert!(
        connected < Duration::from_millis(2800),
        "the second caller came during the hole: {connected:?}"
    );

    // The source: its first video PES after the hole and its time base.
    let src = demux(&ts.bytes).unwrap();
    let video: Vec<u64> = src.stream_pes(PID_VIDEO).filter_map(|p| p.pts).collect();
    let (last_before, back) = video
        .windows(2)
        .find(|w| w[1] - w[0] > 90 * (hole_to - hole_from) / 1000)
        .map(|w| (w[0], w[1]))
        .expect("the hole");

    // The first caller: the stream up to the threshold, no later.
    let da = demux(&concat(&a)).unwrap();
    assert_eq!(da.cc_errors, 0);
    let last_audio = da
        .stream_pes(PID_AUDIO)
        .filter_map(|p| p.pts)
        .max()
        .unwrap();
    assert!(
        last_audio < last_before + 90 * 700,
        "first caller's last audio {} ms after the last video",
        (last_audio as i64 - last_before as i64) / 90
    );

    // The second caller: nothing until video is back, then the keyframe
    // there with PAT and PMT in front.
    let (first_at, _) = b.first().expect("data after the hole");
    assert!(
        *first_at - t0 >= Duration::from_millis(2950),
        "{:?}",
        *first_at - t0
    );
    let bytes = concat(&b);
    assert_eq!(pid(&bytes), 0, "PAT first");
    assert_eq!(pid(&bytes[TS_PACKET_LEN..]), PID_PMT, "then the PMT");
    let db = demux(&bytes).unwrap();
    assert_eq!(db.cc_errors, 0);
    assert!(db.pes[0].pid == PID_VIDEO && db.pes[0].random_access);
    assert_eq!(
        db.pes[0].pts,
        Some(back),
        "the keyframe where video is back"
    );
    let first_audio = db
        .stream_pes(PID_AUDIO)
        .filter_map(|p| p.pts)
        .min()
        .unwrap();
    assert!(
        first_audio + 90 * 40 >= back,
        "no audio from inside the hole: {} ms before the keyframe",
        (back as i64 - first_audio as i64) / 90
    );
    assert!(db.stream_pes(PID_AUDIO).count() > 50);
    assert_eq!(snap.srt_in_gate_starts, 2);
    assert_eq!(snap.srt_in_gate_fallbacks, 0);
}

/// Two OBS callers on one key get the same bytes; a stalled one (never
/// reads) does not hurt the other or the session.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_pullers_and_a_stalled_one() {
    let (control_mock, _control) = Control::start().await;
    let ingest = ingest("srt-in-fanout", &control_mock, |c| {
        c.srt_queue = 64;
    })
    .await;
    let output = ingest.srt_addr.unwrap();
    let sock = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).unwrap();
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    let a = Puller::start(output, OUT, Duration::from_secs(3), true);
    let b = Puller::start(output, OUT, Duration::from_secs(3), true);
    let stalled = Puller::start(output, OUT, Duration::from_secs(3), false);
    for p in [&a, &b, &stalled] {
        assert!(p.wait_connected(Duration::from_secs(3)).await);
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    // Twice the fixture at 4x: 10 s of media in 2.5 s, ~1.6 Mbit/s.
    let ts = fixture_ts(2);
    let sender = Sender::start(sock, Arc::new(ts.messages.clone()), 4.0, true);
    let sock = sender.join().await.unwrap();
    let n = ts.messages.len() as u64;
    assert!(
        wait_for(Duration::from_secs(5), || a.messages() >= n
            && b.messages() >= n)
        .await,
        "{} / {} of {n}",
        a.messages(),
        b.messages()
    );
    let (ga, gb) = (a.finish().await, b.finish().await);
    assert!(concat(&ga) == ts.bytes && concat(&gb) == ts.bytes);
    // Message arrival spread between the two: the fan-out never waits for
    // the stalled caller. If it did, one of the two would get every
    // message later than the other, so the 90th percentile is judged, not
    // the largest (SWIRL-267): each puller stamps a message in its own
    // thread after libsrt's delivery thread handed it over, and under
    // machine load one of those threads waits for a CPU for a few
    // messages. Measured 2026-11-27 with this binary's tests in parallel:
    // largest under 10 ms at load average 5; at 24, 2 of 468 messages over
    // 50 ms (largest 63 ms, 90th percentile 23 ms).
    let mut skews: Vec<Duration> = ga
        .iter()
        .zip(&gb)
        .map(|(x, y)| if x.0 > y.0 { x.0 - y.0 } else { y.0 - x.0 })
        .collect();
    skews.sort();
    let (p90, largest) = (skews[(skews.len() - 1) * 9 / 10], skews[skews.len() - 1]);
    eprintln!(
        "two pullers: arrival skew 90th percentile {p90:?}, largest {largest:?}; stalled caller dropped {} messages",
        ingest.snap().srt_messages_dropped
    );
    assert!(
        p90 < Duration::from_millis(50),
        "90th percentile {p90:?}, largest {largest:?}"
    );
    stalled.finish().await;
    drop(sock);
    ingest.stop().await;
}
