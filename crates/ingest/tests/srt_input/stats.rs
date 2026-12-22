use std::collections::BTreeSet;

use super::*;

/// `kbps` and what ingest-media takes from `srt_bstats`
/// (`libsrt.py:get_stats`, ingest-server `d492702`).
const SRT_FIELDS: [&str; 19] = [
    "kbps",
    "mbps_recv_rate",
    "mbps_bandwidth",
    "mbps_max_bw",
    "rtt_ms",
    "pkt_recv",
    "pkt_recv_loss",
    "pkt_recv_drop",
    "pkt_recv_retrans",
    "pkt_recv_belated",
    "pkt_recv_undecrypt",
    "pkt_reorder_distance",
    "ms_rcv_buf",
    "byte_rcv_buf",
    "pkt_flight_size",
    "pkt_recv_loss_total",
    "pkt_recv_drop_total",
    "pkt_recv_undecrypt_total",
    "byte_recv_total",
];
/// ingest-media's A/V skew sample (`av_sync.py`). With [`SRT_FIELDS`]
/// exactly the `stats` fields ingest-media sent.
const AV_FIELDS: [&str; 8] = [
    "av_skew_ms",
    "av_skew_raw_ms",
    "av_audio_pes_interval_ms",
    "av_skew_raw_ms_min",
    "av_skew_raw_ms_max",
    "av_skew_samples",
    "video_pes_count",
    "audio_pes_count",
];
/// Python floats in ingest-media; every other field is a Python int.
const FLOATS: [&str; 9] = [
    "mbps_recv_rate",
    "mbps_bandwidth",
    "mbps_max_bw",
    "rtt_ms",
    "av_skew_ms",
    "av_skew_raw_ms",
    "av_audio_pes_interval_ms",
    "av_skew_raw_ms_min",
    "av_skew_raw_ms_max",
];

fn keys(o: &serde_json::Map<String, serde_json::Value>) -> BTreeSet<&str> {
    o.keys().map(String::as_str).collect()
}

/// SWIRL-90: a real SRT sender's session reports what ingest-media
/// reports, field for field: the `srt_bstats` fields and `kbps` every
/// second (as ws-server `ingest_stats` frames), the A/V skew sample of its
/// TS, and the session end with the session's average. Plus `latency_ms`
/// (ours).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn srt_session_reports_ingest_medias_fields() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srt-in-stats", &control_mock, |_| {}).await;
    let ts = fixture_ts(1);
    let sock = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).expect("connects");
    let sender = Sender::start(sock, Arc::new(ts.messages.clone()), 1.0, true);
    drop(sender.join().await);
    assert!(wait_for(Duration::from_secs(3), || control.count(END) == 1).await);
    ingest.stop().await;

    let session = "0d3f8a2e-0000-4000-8000-000000000001";
    let stats = control.calls(FRAME);
    assert!(stats.len() >= 4, "{} stats posts in ~5 s", stats.len());
    let (mut with_av, mut video_pes) = (0, 0);
    for (i, c) in stats.iter().enumerate() {
        let b = c.body.as_object().unwrap();
        assert_eq!(
            keys(b),
            BTreeSet::from(["at", "kind", "protocol", "session_id", "stats"])
        );
        assert_eq!(
            (&b["protocol"], &b["session_id"]),
            (&"srt".into(), &session.into())
        );
        let s = b["stats"].as_object().unwrap();
        let av = s.contains_key("av_skew_ms");
        // The window after the sender closed (SWIRL-335's tail) has no
        // libsrt statistics left: kbps only, and only as the last sample.
        let mut want: BTreeSet<&str> = if s.contains_key("pkt_recv") {
            SRT_FIELDS.into_iter().collect()
        } else {
            assert_eq!(i, stats.len() - 1, "only the last lacks libsrt's: {s:?}");
            BTreeSet::from(["kbps"])
        };
        want.insert("latency_ms");
        // ingest-control's derived rates, when packets were expected.
        let count = |k: &str| s.get(k).and_then(|v| v.as_u64()).unwrap_or(0);
        if count("pkt_recv") + count("pkt_recv_loss") > 0 {
            want.extend(["loss_pct", "drop_pct", "retrans_pct"]);
        }
        if av {
            want.extend(AV_FIELDS);
        }
        assert_eq!(keys(s), want, "all or none of the A/V fields: {s:?}");
        for (k, v) in s {
            let n = v.as_f64().unwrap_or_else(|| panic!("{k} is a number: {v}"));
            assert!(
                FLOATS.contains(&k.as_str()) || n.fract() == 0.0,
                "{k} is whole, as ingest-media's int: {v}"
            );
        }
        if av {
            with_av += 1;
            video_pes += s["video_pes_count"].as_u64().unwrap();
            // Our muxer: one AAC frame per audio PES, in sync with video.
            let skew = s["av_skew_ms"].as_f64().unwrap();
            let interval = s["av_audio_pes_interval_ms"].as_f64().unwrap();
            assert!(skew.abs() < 100.0, "skew {skew} ms");
            assert!((10.0..=50.0).contains(&interval), "interval {interval} ms");
            assert!(s["av_skew_samples"].as_u64() <= s["audio_pes_count"].as_u64());
        }
    }
    assert!(
        with_av + 1 >= stats.len(),
        "{with_av} of {} with A/V",
        stats.len()
    );
    // Every window but the last part (after the last sample) is counted.
    let total = demux(&ts.bytes).unwrap().stream_pes(PID_VIDEO).count() as u64;
    assert!(
        video_pes <= total && video_pes * 4 >= total * 3,
        "{video_pes} of {total} video PES"
    );

    eprintln!("a stats post: {}", stats[1].body);
    let end = control.calls(END);
    let end = end[0].body.as_object().unwrap();
    // `session_id` is the URL's (the mock adds it to the body).
    assert_eq!(
        keys(end),
        BTreeSet::from(["last_bitrate_kbps", "session_id"])
    );
    assert_eq!(end["session_id"], session);
    assert!(end["last_bitrate_kbps"].is_u64(), "an integer: {end:?}");
}
