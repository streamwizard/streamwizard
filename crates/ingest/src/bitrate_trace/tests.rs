use super::*;

fn packet(t: u64, seq: u32) -> DataPacket {
    DataPacket {
        arrival_us: t,
        tx_counter: u64::from(seq) + 7,
        seq,
        capture_ts: 1_763_650_000_000_000 + t,
        frame_seq: seq / 3,
        frame_type: FrameType::VideoDelta,
        frag_index: (seq % 3) as u16,
        frag_count: 3,
        wire_len: 1200,
    }
}

#[test]
fn lines_round_trip_and_are_compact() {
    let p = packet(179_999_999, 117_000);
    let line = serde_json::to_string(&Event::Data(PacketLine::from(&p))).unwrap();
    assert!(line.len() <= 110, "{} B: {line}", line.len());
    match serde_json::from_str::<Event>(&line).unwrap() {
        Event::Data(l) => assert_eq!(l.packet(), Some(p)),
        other => panic!("{other:?}"),
    }
    let step = serde_json::to_string(&Event::Step { t: 5, e: None }).unwrap();
    assert_eq!(step, r#"{"k":"u","t":5}"#);
    let step = serde_json::to_string(&Event::Step { t: 5, e: Some(0) }).unwrap();
    assert_eq!(step, r#"{"k":"u","t":5,"e":0}"#);
    let h = header(
        SessionId::new(0xabc).unwrap(),
        OffsetDateTime::UNIX_EPOCH,
        "env_fallback",
        &BitrateConfig::default(),
    );
    let text = format!(
        "{}\n{line}\n{step}\n{{\"k\":\"d\",\"t\":",
        serde_json::to_string(&Event::Start(Box::new(h.clone()))).unwrap()
    );
    let f = parse(&text).unwrap();
    assert_eq!(f.header, h);
    assert_eq!(f.header.config, BitrateConfig::default());
    assert_eq!(f.events.len(), 2);
    assert_eq!(f.bad_lines, 1, "the partial last line");
    assert_eq!(f.dropped(), None);
    assert!(parse("{\"k\":\"u\",\"t\":1}").is_err());
    // SWIRL-209: the tuning preset, and none in an older header.
    assert_eq!(f.header.tuning_preset, None);
    let named = h.with_tuning_preset("s209-all");
    let line = serde_json::to_string(&Event::Start(Box::new(named.clone()))).unwrap();
    assert!(line.contains(r#""tuning_preset":"s209-all""#), "{line}");
    assert_eq!(parse(&line).unwrap().header, named);
}

#[test]
fn writer_writes_header_events_and_end_and_caps_the_size() {
    let dir = std::env::temp_dir().join(format!(
        "swl-bitrate-trace-test-{}-{}",
        std::process::id(),
        line!()
    ));
    let _ = fs::remove_dir_all(&dir);
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    let session = SessionId::new(0x1234).unwrap();
    let started = OffsetDateTime::now_utc();
    let params = |max_bytes| TraceParams {
        dir: dir.clone(),
        session,
        started,
        max_bytes,
        queue: 100_000,
        header: header(session, started, "session", &BitrateConfig::default()),
    };
    // Uncapped: everything arrives, in order.
    let mut t = BitrateTrace::start(params(DEFAULT_MAX_BYTES)).unwrap();
    for i in 0..1000 {
        t.event(Event::Data(PacketLine::from(&packet(i * 1000, i as u32))));
    }
    t.event(Event::Step {
        t: 1_000_000,
        e: Some(2500),
    });
    rt.block_on(t.finish(1_000_001, 3));
    // Capped: a truncated line, then still the end line.
    let mut t = BitrateTrace::start(params(5_000)).unwrap();
    for i in 0..1000 {
        t.event(Event::Data(PacketLine::from(&packet(i * 1000, i as u32))));
    }
    rt.block_on(t.finish(2_000_000, 0));
    let mut files: Vec<_> = fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    // `<base>.jsonl` first, then `<base>-1.jsonl`.
    files.sort_by_key(|p| p.as_os_str().len());
    assert_eq!(files.len(), 2, "{files:?}");
    let name = files[0].file_name().unwrap().to_str().unwrap().to_owned();
    assert!(
        name.starts_with("0000000000001234-") && name.ends_with(".jsonl"),
        "{name}"
    );
    let full = read(&files[0]).unwrap();
    assert_eq!(full.events.len(), 1002);
    assert_eq!(full.dropped(), Some(0));
    assert!(!full.truncated());
    assert_eq!(
        full.events.last(),
        Some(&Event::End {
            t: 1_000_001,
            dropped: 0,
            cuts: 3
        })
    );
    let capped = read(&files[1]).unwrap();
    assert!(capped.truncated());
    assert_eq!(capped.dropped(), Some(0));
    assert!(fs::metadata(&files[1]).unwrap().len() < 5_300);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn full_queue_drops_and_counts() {
    let dir = std::env::temp_dir().join(format!(
        "swl-bitrate-trace-test-{}-{}",
        std::process::id(),
        line!()
    ));
    let _ = fs::remove_dir_all(&dir);
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    let session = SessionId::new(0x99).unwrap();
    let started = OffsetDateTime::now_utc();
    let mut t = BitrateTrace::start(TraceParams {
        dir: dir.clone(),
        session,
        started,
        max_bytes: DEFAULT_MAX_BYTES,
        queue: 1,
        header: header(session, started, "session", &BitrateConfig::default()),
    })
    .unwrap();
    // Far more than a queue of one takes while the writer runs.
    let t0 = Instant::now();
    for i in 0..200_000 {
        t.event(Event::Late { t: i });
    }
    assert!(t0.elapsed() < Duration::from_secs(2), "never blocks");
    let dropped = t.dropped();
    assert!(dropped > 0);
    rt.block_on(t.finish(1, 0));
    let path = fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
    let f = read(&path).unwrap();
    assert_eq!(f.dropped(), Some(dropped));
    assert_eq!(f.events.len() as u64, 200_000 - dropped + 1);
    let _ = fs::remove_dir_all(&dir);
}
