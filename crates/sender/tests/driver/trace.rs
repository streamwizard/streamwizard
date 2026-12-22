use super::*;

#[test]
fn frame_trace_has_queued_sent_and_dropped_frames_and_nothing_secret() {
    let ingest = TestIngest::start(false);
    let dir = std::env::temp_dir().join(format!("swl-sender-trace-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut c = config(ingest.addr);
    c.frame_trace = Some(sender::FrameTraceConfig::new(&dir));
    // The first sends of the third frame that starts are lost on the phone
    // (its retransmit may repair it).
    c.filter = Some(Box::new(|i: &DatagramInfo| i.frame_index != Some(2)));
    let (s, cbs) = start(c);
    let path = s.frame_trace_path().expect("trace on").to_path_buf();
    assert!(s.frame_trace_error().is_none());
    // A recognisable payload, to check that no media bytes are written.
    let marker = b"MEDIA-BYTES-MUST-NOT-APPEAR".repeat(200);
    let ts0 = clock::now_us();
    assert_eq!(
        s.send_frame(FrameType::VideoKey, ts0, &marker),
        Ok(Outcome::DroppedNotConnected)
    );
    assert_eq!(
        s.send_frame(FrameType::VideoDelta, ts0 + 1, &marker),
        Ok(Outcome::DroppedGated)
    );
    ingest.answer.store(true, Ordering::Relaxed);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    let mut sent = Vec::new();
    for (i, ft) in [
        FrameType::VideoConfig,
        FrameType::VideoKey,
        FrameType::Audio,
        FrameType::VideoDelta,
        FrameType::Audio,
    ]
    .into_iter()
    .enumerate()
    {
        let ts = clock::now_us();
        let len = if ft == FrameType::VideoKey {
            3000
        } else {
            200 + i
        };
        assert!(s.send_frame(ft, ts, &marker[..len]).unwrap().is_queued());
        sent.push((ft, ts, len));
        thread::sleep(Duration::from_millis(5));
    }
    assert!(wait_for(Duration::from_secs(3), || ingest.frames().len() >= 4));
    s.stop();

    let text = std::fs::read_to_string(&path).unwrap();
    assert!(!text.contains("MEDIA-BYTES"), "no media bytes");
    let hex: String = secret().iter().map(|b| format!("{b:02x}")).collect();
    assert!(!text.contains(&hex), "no secret");
    let lines = trace_lines(&path);
    let header = &lines[0];
    assert_eq!(header["trace"], "swl-sender-frames");
    assert_eq!(header["version"], 2);
    assert_eq!(header["session"], format!("{SID:016x}"));
    assert!(header["wall_us"].as_u64().unwrap() > 0);
    let allowed = [
        "t_us",
        "ev",
        "frame_type",
        "capture_ts",
        "size",
        "depth",
        "queued_bytes",
        "frame_seq",
        "seq",
        "frags",
        "wait_us",
        "pacer_frames",
        "filtered",
        "failed",
        "reason",
    ];
    let (rx, events): (Vec<_>, Vec<_>) = lines[1..lines.len() - 1]
        .iter()
        .cloned()
        .partition(|e| e["ev"] == "rx");
    // `rx` lines (SWIRL-279): the ingest's replies, each with its own
    // counter, and only these fields.
    assert!(!rx.is_empty(), "rx lines");
    let mut counters = std::collections::HashSet::new();
    for e in &rx {
        let mut keys: Vec<_> = e.as_object().unwrap().keys().map(|k| k.as_str()).collect();
        keys.retain(|&k| k != "rtt_us");
        keys.sort_unstable();
        assert_eq!(
            keys,
            ["ev", "link", "size", "t_us", "tx_counter", "type"],
            "{e}"
        );
        assert!(counters.insert(e["tx_counter"].as_u64().unwrap()), "{e}");
        let ty = e["type"].as_str().unwrap();
        assert!(["ACK", "NACK", "PROBE", "FEEDBACK"].contains(&ty), "{e}");
        if e.get("rtt_us").is_some() {
            assert_eq!(ty, "PROBE");
        }
    }
    for e in &events {
        for k in e.as_object().unwrap().keys() {
            assert!(allowed.contains(&k.as_str()), "unexpected field {k} in {e}");
        }
    }
    let of = |ts: u64, ev: &str| {
        events
            .iter()
            .filter(|e| e["capture_ts"] == ts && e["ev"] == ev)
            .cloned()
            .collect::<Vec<_>>()
    };
    let d = of(ts0, "drop");
    assert_eq!(d.len(), 1);
    assert_eq!(
        (d[0]["frame_type"].as_str(), d[0]["reason"].as_str()),
        (Some("video_key"), Some("not_connected"))
    );
    let d = of(ts0 + 1, "drop");
    assert_eq!(d[0]["reason"], "gated");
    for (i, &(ft, ts, len)) in sent.iter().enumerate() {
        let q = of(ts, "queued");
        assert_eq!(q.len(), 1, "frame {i}: {events:?}");
        assert_eq!(q[0]["size"], len as u64);
        let st = of(ts, "start");
        let done = of(ts, "sent");
        assert_eq!((st.len(), done.len()), (1, 1), "frame {i}");
        assert_eq!(st[0]["frame_seq"], i as u64);
        assert_eq!(
            st[0]["frame_type"],
            sender::frame_trace::frame_type_name(ft)
        );
        let frags = if ft == FrameType::VideoKey { 3 } else { 1 };
        assert_eq!(done[0]["frags"], frags);
        let filtered = if i == 2 { frags } else { 0 };
        assert_eq!(done[0]["filtered"], filtered, "frame {i}");
        let (tq, ts_, td) = (
            q[0]["t_us"].as_u64().unwrap(),
            st[0]["t_us"].as_u64().unwrap(),
            done[0]["t_us"].as_u64().unwrap(),
        );
        assert!(tq <= ts_ && ts_ <= td, "frame {i}: {tq} {ts_} {td}");
        assert!(tq >= ts);
    }
    let stats = &lines.last().unwrap()["stats"];
    assert_eq!(stats["lost_records"], 0);
    assert_eq!(stats["truncated"], false);
    assert_eq!(stats["records"], (events.len() + rx.len()) as u64);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn frame_trace_off_by_default_and_a_bad_dir_does_not_stop_the_stream() {
    let ingest = TestIngest::start(true);
    let (s, _cbs) = start(config(ingest.addr));
    assert!(s.frame_trace_path().is_none() && s.frame_trace_error().is_none());
    drop(s);
    let file = std::env::temp_dir().join(format!("swl-sender-trace-file-{}", std::process::id()));
    std::fs::write(&file, b"x").unwrap();
    let mut c = config(ingest.addr);
    // A file, not a directory: the trace cannot be created.
    c.frame_trace = Some(sender::FrameTraceConfig::new(file.join("sub")));
    let (s, cbs) = start(c);
    assert!(s.frame_trace_path().is_none());
    assert!(s.frame_trace_error().is_some());
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    assert!(
        s.send_frame(FrameType::Audio, clock::now_us(), &[1; 10])
            .unwrap()
            .is_queued()
    );
    drop(s);
    let _ = std::fs::remove_file(&file);
}
