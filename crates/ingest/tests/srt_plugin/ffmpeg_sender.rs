use super::*;

/// What [`ffmpeg_to_plugin`] saw.
struct FfmpegRun {
    got: Vec<Got>,
    downlink: feed_client::DownlinkStats,
    /// Frames the plugin connection held back at its start gate.
    gated: u64,
    snap: ingest::StatsSnapshot,
}

/// ffmpeg as the SRT sender (`-re`, its own mpegts muxer with its default
/// initial burst and audio PES size) of a fixture, looped 3 times (6 s).
/// `None` without ffmpeg with SRT on PATH (the test is skipped).
async fn ffmpeg_to_plugin(name: &str, fixture_name: &str, seed: u8) -> Option<FfmpegRun> {
    ffmpeg_to_plugin_at(name, fixture_name, seed, IN_LATENCY, 3, CAP_PTS_OFFSET).await
}

/// [`ffmpeg_to_plugin`] with an SRT latency (both ends), a loop count and
/// the plugin's caps (0: a plugin before SWIRL-174).
async fn ffmpeg_to_plugin_at(
    name: &str,
    fixture_name: &str,
    seed: u8,
    latency: Duration,
    loops: u32,
    caps: u8,
) -> Option<FfmpegRun> {
    let has_srt = std::process::Command::new("ffmpeg")
        .args(["-hide_banner", "-protocols"])
        .output()
        .is_ok_and(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .any(|l| l.trim() == "srt")
        });
    if !has_srt {
        eprintln!("ffmpeg with SRT not on PATH; skipping");
        return None;
    }
    // The session-end line (offset, spread, late frames, jitter) with
    // --nocapture.
    let _ = tracing_subscriber::fmt()
        .with_env_filter("ingest::srt_in=info,ingest::srt_feed=info")
        .with_test_writer()
        .try_init();
    let rest = MockServer::start().await;
    let psecret = secret(seed);
    let ingest = ingest(name, &rest, &psecret, |c| {
        c.srt_input_settings.latency = latency;
    })
    .await;
    let (client, log) = plugin_with_caps(&ingest, psecret, &[0], caps).await;
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(fixture_name);
    let url = format!(
        "srt://{}?streamid={KEY}&latency={}&pkt_size=1316",
        ingest.srt_in_addr.unwrap(),
        latency.as_micros()
    );
    let loop_arg = (loops - 1).to_string();
    let mut ffmpeg = std::process::Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-stream_loop",
            &loop_arg,
            "-re",
            "-i",
        ])
        .arg(&src)
        .args(["-c", "copy", "-f", "mpegts", &url])
        .stdin(std::process::Stdio::null())
        .spawn()
        .expect("ffmpeg starts");
    let status = tokio::task::spawn_blocking(move || ffmpeg.wait())
        .await
        .unwrap()
        .unwrap();
    assert!(status.success(), "ffmpeg: {status}");
    wait_done(&log).await;
    let got = log.lock().unwrap().slot(0);
    let downlink = client.stats().downlink;
    let gated = ingest
        .plugin
        .as_ref()
        .unwrap()
        .conn_stats(plugin_id())
        .unwrap()
        .snapshot()
        .frames_gated;
    client.stop();
    let snap = ingest.stop().await;
    eprintln!(
        "{fixture_name}: {} frames at the plugin, {gated} gated, {} released, {} late; jitter max {} µs; {downlink:?}",
        got.len(),
        snap.srt_in_plugin_frames,
        snap.srt_in_plugin_late_frames,
        snap.srt_in_plugin_release_jitter_max_us
    );
    Some(FfmpegRun {
        got,
        downlink,
        gated,
        snap,
    })
}

/// ffmpeg's TS (no B-frames): its 0.5 s start burst and audio PES of up to
/// ~16 AAC frames put audio up to ~330 ms behind video relative to the
/// PTS. The release scheduler absorbs that: every frame the ingest
/// releases reaches the plugin (or waits at its start gate), none late.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ffmpeg_sender_reaches_the_plugin() {
    let Some(r) = ffmpeg_to_plugin("srt-plugin-ffmpeg", "h264-nobf.ts", 170).await else {
        return;
    };
    assert_eq!(
        r.downlink.frames_lost, 0,
        "nothing late or lost at the plugin"
    );
    // The gate keeps the configs it held back and sends them again with
    // the keyframe it opens at (video and audio config: counted twice).
    assert_eq!(
        r.got.len() as u64 + r.gated - 2,
        r.snap.srt_in_plugin_frames,
        "every released frame reached the plugin"
    );
    assert_timing(&r.snap);
    assert_eq!(r.snap.srt_in_plugin_video_gaps, 0);
    // 6 s at 30 fps and 48 kHz, less the start window's skip (~1 s).
    let video = r
        .got
        .iter()
        .filter(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
        .count();
    let audio = r
        .got
        .iter()
        .filter(|f| f.frame_type == FrameType::Audio)
        .count();
    eprintln!("video {video} audio {audio}");
    assert!(video >= 120 && audio >= 180, "video {video} audio {audio}");
}

/// The same with a 2 s SRT latency (10 s of stream): the sender works off
/// its start-up backlog within the latency, so the delay grows for
/// seconds; the start window waits until it is stable. Before that fix
/// every frame was late at a 4 s latency.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ffmpeg_sender_with_a_long_srt_latency() {
    let Some(r) = ffmpeg_to_plugin_at(
        "srt-plugin-ffmpeg-long",
        "h264-nobf.ts",
        172,
        Duration::from_millis(2000),
        5,
        CAP_PTS_OFFSET,
    )
    .await
    else {
        return;
    };
    assert_eq!(r.downlink.frames_lost, 0);
    assert_timing(&r.snap);
    assert_eq!(r.snap.srt_in_plugin_video_gaps, 0);
    assert_eq!(
        r.got.len() as u64 + r.gated - 2,
        r.snap.srt_in_plugin_frames
    );
    let video = r
        .got
        .iter()
        .filter(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
        .count();
    eprintln!("video {video}");
    assert!(video >= 120, "video {video}");
}

/// An access unit's NAL units without AUD and parameter sets (types 7–9),
/// trailing zeros trimmed: ffmpeg's TS muxer (`-c copy`) puts the
/// parameter sets in front of keyframes that had none.
fn slices(au: &[u8]) -> Vec<Vec<u8>> {
    ingest::media::nal_units(au)
        .filter(|n| {
            n.first_byte()
                .is_some_and(|b| !(7..=9).contains(&(b & 0x1f)))
        })
        .map(|n| {
            let end = n.unit.iter().rposition(|&b| b != 0).map_or(0, |i| i + 1);
            n.unit[..end].to_vec()
        })
        .collect()
}

/// The fixture's video as the ingest's demuxer makes it, in decode order:
/// each frame's data, decode time and PTS − DTS (µs).
fn source_video(fixture_name: &str) -> Vec<(Vec<u8>, u64, u32)> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(fixture_name);
    let bytes = std::fs::read(path).unwrap();
    let mut d = TsDemuxer::new();
    let mut events = Vec::new();
    for m in bytes.chunks(7 * TS_PACKET_LEN) {
        d.push(m, 0, &mut events);
    }
    d.flush(&mut events);
    events
        .into_iter()
        .filter_map(|e| match e {
            DemuxEvent::Frame { frame, .. }
                if matches!(
                    frame.frame_type,
                    FrameType::VideoKey | FrameType::VideoDelta
                ) =>
            {
                Some((frame.data, frame.capture_ts, frame.pts_offset))
            }
            _ => None,
        })
        .collect()
}

/// SWIRL-174 checks of a B-frame run: nothing lost, the video in the
/// source's decode order on rising decode times, and with `caps` the
/// source's PTS offsets, its decode and presentation spacing, and capture
/// timestamps of the presentation time. Without `caps` (a plugin before
/// SWIRL-174) no offset at all.
///
/// ffmpeg's `-stream_loop` leaves out each later loop's first keyframe
/// when the stream has B-frames (its own remux has 178 of 180 frames), so
/// a loop may start at the source's second frame.
fn check_b_frames(r: &FfmpegRun, fixture_name: &str, caps: bool) {
    assert_eq!(r.downlink.frames_lost, 0, "nothing late or lost");
    assert_eq!(
        r.got.len() as u64 + r.gated - 2,
        r.snap.srt_in_plugin_frames,
        "every released frame reached the plugin"
    );
    assert_timing(&r.snap);
    assert_eq!(r.snap.srt_in_plugin_video_gaps, 0);
    let src = source_video(fixture_name);
    assert!(src.iter().any(|f| f.2 > 0), "the fixture has B-frames");
    let video: Vec<&Got> = r
        .got
        .iter()
        .filter(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
        .collect();
    eprintln!("{fixture_name}: video {} caps {caps}", video.len());
    assert!(video.len() >= 120, "video {}", video.len());
    // Decode order: each frame is the source's next one (looped).
    let mut k = src
        .iter()
        .position(|f| slices(&f.0) == slices(&video[0].data))
        .expect("the first frame is the fixture's");
    let mut skipped = 0;
    for (i, f) in video.iter().enumerate() {
        if i > 0 {
            k = (k + 1) % src.len();
            if k == 0 && slices(&f.data) == slices(&src[1].0) {
                (k, skipped) = (1, skipped + 1);
            } else if k == 0 {
                // A new loop: no spacing to compare across it.
            } else if caps {
                // Spacing as in the source (the release slews by at most
                // 0.1 %, the stamps round to 1 µs).
                let (p, s) = (video[i - 1], &src[k - 1]);
                let got_dts = f.capture_ts as i64 - p.capture_ts as i64;
                let got_pts = got_dts + i64::from(f.pts_offset) - i64::from(p.pts_offset);
                let want_dts = src[k].1 as i64 - s.1 as i64;
                let want_pts = want_dts + i64::from(src[k].2) - i64::from(s.2);
                assert!((got_dts - want_dts).abs() <= 300, "frame {i}: decode step");
                assert!(
                    (got_pts - want_pts).abs() <= 300,
                    "frame {i}: presentation step"
                );
            }
        }
        assert!(
            slices(&f.data) == slices(&src[k].0),
            "frame {i}: not the source's decode order"
        );
        // ±1 µs: PTS and DTS round to µs apart, and the sender shifts both.
        let want = if caps { src[k].2 } else { 0 };
        assert!(
            f.pts_offset.abs_diff(want) <= 1,
            "frame {i}: offset {} for {want}",
            f.pts_offset
        );
        assert!(caps || f.pts_offset == 0);
    }
    assert!(skipped <= 2, "{skipped} loop starts without their keyframe");
    assert!(video.windows(2).all(|w| w[1].capture_ts > w[0].capture_ts));
    if !caps {
        return;
    }
    // CLOCK_MAP maps the presentation time: original − shown is one offset
    // (within the 1 ms the mapping may move by before a new entry).
    let d: Vec<i128> = video
        .iter()
        .filter_map(|f| {
            let o = f.timing.original_capture_ts?;
            Some(i128::from(o) - i128::from(f.capture_ts + u64::from(f.pts_offset)))
        })
        .collect();
    assert_eq!(d.len(), video.len(), "every frame mapped");
    let spread = d.iter().max().unwrap() - d.iter().min().unwrap();
    assert!(spread <= 2_000, "original − shown spread {spread} µs");
}

/// SWIRL-174: ffmpeg's libx264 with 2 B-frames as the SRT sender. The
/// ingest releases by decode time with each frame's PTS offset, so the
/// plugin gets every frame in decode order with its presentation time.
/// (Before: in PTS order, which a decoder cannot decode.)
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ffmpeg_sender_with_b_frames_reaches_the_plugin() {
    let Some(r) = ffmpeg_to_plugin("srt-plugin-ffmpeg-bf", "h264-bf.ts", 171).await else {
        return;
    };
    check_b_frames(&r, "h264-bf.ts", true);
}

/// OBS's x264 defaults (veryfast: 3 B-frames, B-pyramid; some frames have
/// PTS = DTS) as ffmpeg's libx264 with the same settings: the stand-in for
/// OBS as an SRT sender.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn x264_defaults_with_b_pyramid_reach_the_plugin() {
    let fixture = "h264-bf3-pyramid.ts";
    let Some(r) = ffmpeg_to_plugin("srt-plugin-ffmpeg-bf3", fixture, 173).await else {
        return;
    };
    check_b_frames(&r, fixture, true);
}

/// A plugin before SWIRL-174 (no caps in its set) never gets a
/// `pts_offset`, which its decoder would drop as an unknown frame type:
/// the same frames in decode order on decode-time stamps, nothing lost.
/// (They decode, but its presentation stutters: pictures are shown on
/// their frame's decode time; `plugin/conn.rs`.)
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_older_plugin_gets_b_frames_without_the_offset() {
    let Some(r) = ffmpeg_to_plugin_at(
        "srt-plugin-ffmpeg-bf-old",
        "h264-bf.ts",
        174,
        IN_LATENCY,
        3,
        0,
    )
    .await
    else {
        return;
    };
    check_b_frames(&r, "h264-bf.ts", false);
}
