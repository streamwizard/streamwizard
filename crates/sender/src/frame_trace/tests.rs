use super::*;

fn line(r: &Rec) -> String {
    let mut v = Vec::new();
    format_rec(&mut v, r);
    String::from_utf8(v).unwrap()
}

#[test]
fn records_are_json_with_their_fields() {
    let base = |ev| Rec {
        t_us: 1_000,
        frame_type: FrameType::Audio,
        capture_ts: 900,
        size: 372,
        ev,
    };
    let q = line(&base(Ev::Queued {
        depth: 3,
        queued_bytes: 9000,
    }));
    assert_eq!(
        q,
        r#"{"t_us":1000,"ev":"queued","frame_type":"audio","capture_ts":900,"size":372,"depth":3,"queued_bytes":9000}"#
    );
    let s = line(&base(Ev::Start {
        frame_seq: 7,
        seq: 70,
        frags: 2,
        wait_us: 100,
        pacer_frames: 1,
    }));
    assert_eq!(
        s,
        r#"{"t_us":1000,"ev":"start","frame_type":"audio","capture_ts":900,"size":372,"frame_seq":7,"seq":70,"frags":2,"wait_us":100,"pacer_frames":1}"#
    );
    let d = line(&Rec {
        frame_type: FrameType::VideoDelta,
        ..base(Ev::Drop(Dropped::QueueFull))
    });
    assert_eq!(
        d,
        r#"{"t_us":1000,"ev":"drop","frame_type":"video_delta","capture_ts":900,"size":372,"reason":"queue_full"}"#
    );
    let mut links = TraceLinks::default();
    for id in [0, 0, 1, 0] {
        links.add(id);
    }
    let t = line(&base(Ev::Sent {
        frame_seq: 7,
        frags: 2,
        wait_us: 120,
        filtered: 2,
        failed: 0,
        links: Some(links),
    }));
    assert!(t.ends_with(r#","links":[[0,3],[1,1]]}"#), "{t}");
    assert!(
        t.contains(r#""ev":"sent""#) && t.contains(r#""filtered":2"#),
        "{t}"
    );
}

fn test_dir(name: &str) -> PathBuf {
    let p = std::env::temp_dir()
        .join(format!("swl-frame-trace-{}", std::process::id()))
        .join(name);
    let _ = fs::remove_dir_all(&p);
    p
}

#[test]
fn writer_writes_header_records_and_stats_and_stops_at_the_limit() {
    let dir = test_dir("limit");
    let config = FrameTraceConfig {
        dir: dir.clone(),
        max_bytes: 1_000,
    };
    let header = Header {
        session_id: 0x5719_0000_0000_0001,
        t_us: 5,
        feed_id: 0,
        latency_us: 800_000,
    };
    let (tracer, writer) = start(&config, &header).unwrap();
    for i in 0..100u64 {
        tracer.record(Rec {
            t_us: 10 + i,
            frame_type: FrameType::Audio,
            capture_ts: i,
            size: 300,
            ev: Ev::Drop(Dropped::Stale),
        });
    }
    tracer.end(999);
    let path = writer.path.clone();
    writer.join();
    assert!(
        path.file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("frames-5719000000000001-")
    );
    let text = fs::read_to_string(&path).unwrap();
    let lines: Vec<_> = text.lines().collect();
    assert!(
        lines[0].contains(r#""trace":"swl-sender-frames""#),
        "{}",
        lines[0]
    );
    assert!(lines[0].contains(r#""session":"5719000000000001""#));
    assert!(lines.contains(&r#"{"truncated":true}"#));
    let last = lines.last().unwrap();
    assert!(last.starts_with(r#"{"t_us":999,"stats":{"#), "{last}");
    assert!(last.contains(r#""truncated":true"#));
    // Every line before the stats fits the limit.
    let body: usize = lines[..lines.len() - 2].iter().map(|l| l.len() + 1).sum();
    assert!(body <= 1_000, "{body}");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rx_lines_have_type_counter_and_rtt_only_when_sampled() {
    let rec = RxRec {
        t_us: 1_000,
        link_id: 1,
        packet_type: PacketType::Probe,
        tx_counter: 311,
        size: 52,
        rtt_us: Some(48_210),
    };
    let fmt = |r: &RxRec| {
        let mut v = Vec::new();
        format_rx(&mut v, r);
        String::from_utf8(v).unwrap()
    };
    assert_eq!(
        fmt(&rec),
        r#"{"t_us":1000,"ev":"rx","link":1,"type":"PROBE","tx_counter":311,"size":52,"rtt_us":48210}"#
    );
    let ack = RxRec {
        packet_type: PacketType::Ack,
        rtt_us: None,
        ..rec
    };
    assert_eq!(
        fmt(&ack),
        r#"{"t_us":1000,"ev":"rx","link":1,"type":"ACK","tx_counter":311,"size":52}"#
    );
    // Through the writer thread, counted as records, header version 2.
    let dir = test_dir("rx");
    let header = Header {
        session_id: 1,
        t_us: 5,
        feed_id: 0,
        latency_us: 800_000,
    };
    let (tracer, writer) = start(&FrameTraceConfig::new(&dir), &header).unwrap();
    tracer.record_rx(ack);
    tracer.end(9);
    let path = writer.path.clone();
    writer.join();
    let text = fs::read_to_string(&path).unwrap();
    let lines: Vec<_> = text.lines().collect();
    assert!(lines[0].contains(r#""version":2"#), "{}", lines[0]);
    assert_eq!(lines[1], fmt(&ack));
    assert!(lines[2].contains(r#""records":1,"#), "{}", lines[2]);
    let _ = fs::remove_dir_all(&dir);
}
