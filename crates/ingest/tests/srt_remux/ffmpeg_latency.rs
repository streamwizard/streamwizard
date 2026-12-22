use super::*;

// ---------------------------------------------------------------------------
// ffmpeg as the sender

fn ffmpeg(args: &[&str]) {
    let out = std::process::Command::new("ffmpeg")
        .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y"])
        .args(args)
        .output()
        .expect("ffmpeg runs");
    assert!(
        out.status.success(),
        "ffmpeg {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// `input` sent by ffmpeg in real time over SRT (`-c copy`, `pre` before
/// `-i`, `post` after it) to a test ingest; the TS an OBS-like caller got,
/// and the ingest's counters at the end.
async fn ffmpeg_send(
    name: &str,
    input: &std::path::Path,
    pre: &[&str],
    post: &[&str],
) -> (Vec<u8>, ingest::StatsSnapshot) {
    let (ingest, _control) = ingest(name, |_| {}).await;
    let puller = Puller::start(ingest.srt_addr.unwrap());
    let url = format!(
        "srt://{}?streamid={KEY}&latency=120000&pkt_size=1316",
        ingest.srt_in_addr.unwrap()
    );
    let mut sender = std::process::Command::new("ffmpeg")
        .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-re"])
        .args(pre)
        .arg("-i")
        .arg(input)
        .args(["-c", "copy"])
        .args(post)
        .args(["-f", "mpegts", &url])
        .spawn()
        .expect("ffmpeg starts");
    puller.wait_connected().await;
    let status = tokio::task::spawn_blocking(move || sender.wait())
        .await
        .unwrap()
        .unwrap();
    assert!(status.success());
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(10), || stats
            .snapshot()
            .srt_in_sessions_ended
            == 1)
        .await
    );
    let got = puller.finish().await;
    (concat(&got), ingest.stop().await)
}

/// ffmpeg as a real sender, as phone apps mux: the HEVC fixture looped to
/// 10 s with its audio as AAC-LC 44.1 kHz mono (several frames per PES,
/// PCR of its own), timestamps kept 3 s before the 33-bit wrap
/// (`-copyts`), sent in real time over SRT. A caller gets a clean,
/// sample-continuous TS from our muxer that ffmpeg decodes without an
/// error: a picture per video PES, 44.1 kHz mono audio.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "needs ffmpeg with SRT, libx265"]
async fn ffmpeg_sender_hevc_44k_mono() {
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join("swirl186-ffmpeg");
    let _ = std::fs::create_dir_all(&dir);
    let fixture =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/hevc-nobf.ts");
    let input = dir.join("in.ts");
    let out_file = dir.join("out.ts");
    ffmpeg(&[
        "-stream_loop",
        "4",
        "-i",
        fixture.to_str().unwrap(),
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-ar",
        "44100",
        "-ac",
        "1",
        "-b:a",
        "64k",
        "-output_ts_offset",
        "95440",
        "-f",
        "mpegts",
        input.to_str().unwrap(),
    ]);
    let (bytes, snap) = ffmpeg_send(
        "remux-ffmpeg-sender",
        &input,
        &["-copyts"],
        &["-max_interleave_delta", "100000"],
    )
    .await;
    std::fs::write(&out_file, &bytes).unwrap();
    assert_eq!(snap.srt_in_relay_fallbacks, 0);
    assert_eq!(snap.srt_in_remux_late_dropped, 0);
    let d = demux(&bytes).unwrap();
    assert_eq!(d.cc_errors, 0);
    let audio: Vec<u64> = d.stream_pes(PID_AUDIO).filter_map(|p| p.pts).collect();
    let video: Vec<u64> = d.stream_pes(PID_VIDEO).filter_map(|p| p.pts).collect();
    // 1024 samples at 44.1 kHz in 90 kHz ticks: 2089.8.
    for w in audio.windows(2) {
        let s = w[1].wrapping_sub(w[0]) & ((1 << 33) - 1);
        assert!((2089..=2091).contains(&s), "audio step {s}");
    }
    for w in video.windows(2) {
        let s = w[1].wrapping_sub(w[0]) & ((1 << 33) - 1);
        assert!(s > 0 && s <= 4 * 3003, "video step {s}");
    }
    let (pictures, err) = decode(&out_file);
    assert!(err.is_empty(), "ffmpeg: {err}");
    assert_eq!(pictures, video.len());
    let probe = std::process::Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=sample_rate,channels",
            "-of",
            "csv=p=0",
        ])
        .arg(&out_file)
        .output()
        .unwrap();
    // ffprobe lists the stream under its program too.
    let probed = String::from_utf8_lossy(&probe.stdout).to_string();
    assert!(
        probed
            .lines()
            .filter(|l| !l.trim().is_empty())
            .all(|l| l.trim() == "44100,1"),
        "{probed}"
    );
    eprintln!(
        "ffmpeg sender: {} video PES ({} pictures), {} audio PES; {} late, {} steps",
        video.len(),
        pictures,
        audio.len(),
        snap.srt_in_plugin_late_frames,
        snap.srt_in_release_steps_up + snap.srt_in_release_steps_down
    );
    assert!(video.len() >= 200, "{}", video.len());
}

/// SWIRL-331: `ffmpeg -v error -i pull.ts -f null -` on 60 s of a remuxed
/// ffmpeg sender (H.264 30 fps, no B-frames) reported "non monotonically
/// increasing dts" on video, twice, 1000 frames apart. Not in the TS: the
/// sender's and the caller's video DTS both increase strictly. ffmpeg
/// re-stamps each decoded frame in a 1/30 s time base (rounded) for its
/// null muxer. When the start window's offset held the sender's start
/// burst, the release offset slews down at 1 ms/s some seconds in
/// (`srt_feed`, "Steady state: slew"; 49 ms in one of three runs here, none
/// in the others) and the remuxed video follows the release clock, so its
/// frames are 0.1 % closer than 1/30 s and two round to one slot once per
/// 1000 frames. Each shared slot is paid for by a frame interval of that
/// slew, and in its own time base ffmpeg finds no DTS problem.
/// Deterministic: `ts::tests::release_clock::slew_down_keeps_video_dts_increasing`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "needs ffmpeg with SRT and libx264; 60 s"]
async fn ffmpeg_sender_60s_video_dts() {
    // 30 fps in 90 kHz ticks.
    const FRAME: u64 = 3000;
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join("swirl331-dts");
    let _ = std::fs::create_dir_all(&dir);
    let (input, out_file) = (dir.join("in.ts"), dir.join("out.ts"));
    ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=640x360:rate=30:duration=60",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000:duration=60",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-bf",
        "0",
        "-g",
        "60",
        "-b:v",
        "1500k",
        "-c:a",
        "aac",
        "-b:a",
        "64k",
        "-ac",
        "2",
        "-f",
        "mpegts",
        input.to_str().unwrap(),
    ]);
    let (bytes, snap) = ffmpeg_send("remux-ffmpeg-dts", &input, &[], &[]).await;
    std::fs::write(&out_file, &bytes).unwrap();
    assert_eq!(snap.srt_in_relay_fallbacks, 0);
    // Video DTS steps as ffprobe reads them (no wrap in 60 s from 1.4 s).
    let steps = |file: &std::path::Path| -> Vec<u64> {
        let probe = std::process::Command::new("ffprobe")
            .args(["-v", "error", "-select_streams", "v", "-show_entries"])
            .args(["packet=dts", "-of", "csv=p=0"])
            .arg(file)
            .output()
            .expect("ffprobe runs");
        let dts: Vec<i64> = String::from_utf8_lossy(&probe.stdout)
            .lines()
            .map(|l| l.trim_matches(',').parse().expect("a DTS"))
            .collect();
        dts.windows(2)
            .map(|w| (w[1] - w[0]).max(0) as u64)
            .collect()
    };
    let sent = steps(&input);
    assert!(sent.iter().all(|&s| s == FRAME), "sender's video steps");
    assert_eq!(null_check(&input, &[]), "", "sender");
    let out = steps(&out_file);
    assert!(out.len() >= 1500, "{} video frames", out.len() + 1);
    assert!(
        out.iter().all(|&s| s > 0 && s <= 4 * FRAME),
        "caller's video DTS increase strictly"
    );
    // ffmpeg's slots: round(t / FRAME), t from the first frame.
    let (mut t, mut shared) = (0, 0u64);
    for &s in &out {
        let slot = (t + FRAME / 2) / FRAME;
        t += s;
        shared += u64::from((t + FRAME / 2) / FRAME == slot);
    }
    let slewed: u64 = out.iter().map(|&s| FRAME.saturating_sub(s)).sum();
    eprintln!(
        "caller: {} video frames, {shared} share a 1/30 s slot, {:.1} ms slewed down; ffmpeg -f null: {:?}; late dropped {}, steps {}",
        out.len() + 1,
        slewed as f64 / 90.0,
        null_check(&out_file, &[]),
        snap.srt_in_remux_late_dropped,
        snap.srt_in_release_steps_up + snap.srt_in_release_steps_down
    );
    assert!(
        shared <= slewed / FRAME + 1,
        "{shared} slots, {slewed} ticks"
    );
    // SWIRL-335: and no decode error, also not at the sender's close
    // (its last PES went out cut: "error while decoding MB 28 4").
    let own = null_check(&out_file, &["-enc_time_base", "-1"]);
    assert_eq!(own, "", "caller in its own time base");
}

/// ffmpeg's errors decoding `file` to its null muxer (`args` before it).
fn null_check(file: &std::path::Path, args: &[&str]) -> String {
    let out = std::process::Command::new("ffmpeg")
        .args(["-nostdin", "-hide_banner", "-v", "error", "-i"])
        .arg(file)
        .args(args)
        .args(["-f", "null", "-"])
        .output()
        .expect("ffmpeg runs");
    String::from_utf8_lossy(&out.stderr).trim().to_owned()
}

// ---------------------------------------------------------------------------
// Latency against passthrough

/// How much later a remuxed frame reaches the caller than the same frame
/// passed through: per video frame, arrival at the caller of the message
/// that starts its PES, minus the sender's send time of the message that
/// started it. Loose bounds; the numbers are printed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remux_adds_the_release_hold() {
    let s = Stream::new(Codec::H264, Audio::Stereo48, 8);
    let mut medians = Vec::new();
    for (mode, name) in [
        (RelayMode::Passthrough, "remux-delay-pass"),
        (RelayMode::Remux, "remux-delay-remux"),
    ] {
        let (ingest, _control) = ingest(name, |c| c.srt_input_settings.relay = mode).await;
        let puller = Puller::start(ingest.srt_addr.unwrap());
        let sock = connect(ingest.srt_in_addr.unwrap());
        puller.wait_connected().await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        let t0 = Instant::now();
        join(send(sock, s.messages.clone(), true)).await;
        tokio::time::sleep(Duration::from_secs(5)).await;
        let got = puller.finish().await;
        ingest.stop().await;
        // Sender: video id → send time of the message its PES starts in.
        let mut sent = std::collections::HashMap::new();
        let input = s.bytes();
        let d = demux(&input).unwrap();
        for p in d.stream_pes(PID_VIDEO) {
            if let Some(id) = read_id(&p.data) {
                let msg = p.first_packet * TS_PACKET_LEN / MSG;
                sent.insert(id, t0 + s.messages[msg].0);
            }
        }
        // Caller: packet index → arrival.
        let mut arrival = Vec::new();
        for (at, m) in &got {
            arrival.extend(std::iter::repeat_n(*at, m.len() / TS_PACKET_LEN));
        }
        let bytes = concat(&got);
        let d = demux(&bytes).unwrap();
        let mut delays: Vec<f64> = d
            .stream_pes(PID_VIDEO)
            .filter_map(|p| {
                let id = read_id(&p.data)?;
                Some(
                    arrival[p.first_packet]
                        .saturating_duration_since(*sent.get(&id)?)
                        .as_secs_f64()
                        * 1000.0,
                )
            })
            .collect();
        delays.sort_by(f64::total_cmp);
        let med = delays[delays.len() / 2];
        eprintln!(
            "{name}: video delay sender → caller: min {:.1} median {med:.1} max {:.1} ms over {} frames",
            delays[0],
            delays[delays.len() - 1],
            delays.len()
        );
        medians.push(med);
    }
    let added = medians[1] - medians[0];
    eprintln!("remux adds {added:.1} ms at the median");
    // The hold (100 ms) plus at most a frame or two of the sender's
    // interleaving; never the SRT latency.
    assert!((50.0..400.0).contains(&added), "{added}");
}
