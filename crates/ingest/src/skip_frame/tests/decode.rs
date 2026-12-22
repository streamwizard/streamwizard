use super::*;

/// `ffmpeg -f framemd5` of a raw elementary stream: one MD5 per decoded
/// picture, and ffmpeg's error output (with `-xerror`, a decode error
/// fails the run).
pub(crate) fn framemd5(codec: VideoCodec, es: &[u8], threads: u32) -> (Vec<String>, String) {
    let dir = std::env::temp_dir().join(format!("swl-skip-{}-{}", std::process::id(), es.len()));
    std::fs::create_dir_all(&dir).unwrap();
    let input = dir.join(format!("in.{}", codec.extension()));
    std::fs::write(&input, es).unwrap();
    let out = Command::new("ffmpeg")
        .args(["-hide_banner", "-nostdin", "-v", "error", "-xerror"])
        .args(["-threads", &threads.to_string()])
        .args([
            "-f",
            if codec == VideoCodec::H264 {
                "h264"
            } else {
                "hevc"
            },
        ])
        .arg("-i")
        .arg(&input)
        .args(["-f", "framemd5", "-"])
        .output()
        .unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    let md5s = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| l.rsplit(',').next().map(|s| s.trim().to_owned()))
        .collect();
    (md5s, String::from_utf8_lossy(&out.stderr).into_owned())
}

/// Encodes a test pattern with ffmpeg (`size`, 30 fps, one GOP).
pub(crate) fn encode(codec: VideoCodec, size: &str, frames: u32, extra: &[&str]) -> Vec<u8> {
    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-hide_banner", "-nostdin", "-v", "error"])
        .args(["-f", "lavfi", "-i"])
        .arg(format!("testsrc2=size={size}:rate=30"))
        .args(["-frames:v", &frames.to_string()]);
    match codec {
        VideoCodec::H264 => cmd.args(["-c:v", "libx264", "-bf", "0", "-g", "60"]),
        VideoCodec::Hevc => cmd.args([
            "-c:v",
            "libx265",
            "-x265-params",
            "bframes=0:keyint=60:log-level=error",
        ]),
    };
    cmd.args(extra).args([
        "-f",
        if codec == VideoCodec::H264 {
            "h264"
        } else {
            "hevc"
        },
        "-",
    ]);
    let out = cmd.output().unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
}

/// The real pictures, then `n` skip frames: ffmpeg decodes all of them
/// without an error, every skip frame is bit for bit the last real
/// picture, and a keyframe after them (behind an end-of-sequence NAL
/// unit) decodes as it did without them.
pub(crate) fn check_decodes(codec: VideoCodec, es: &[u8], n: usize, label: &str) {
    let aus = media::access_units(codec, es).len();
    check_decodes_at(codec, es, aus / 2, n, label);
}

/// The H.264 slice type (0 P, 1 B, 2 I) of an access unit's first
/// slice.
fn h264_slice_type(au: &[u8]) -> Option<u32> {
    let nal = media::nal_units(au).find(|n| matches!(n.unit[0] & 0x1f, 1 | 5))?;
    let head = rbsp(&nal.unit[1..nal.unit.len().min(32)]);
    let mut r = BitReader::new(&head);
    r.ue()?;
    Some(r.ue()? % 5)
}

/// [`check_decodes`] with the real pictures up to `cut` (decode order).
pub(crate) fn check_decodes_at(codec: VideoCodec, es: &[u8], cut: usize, n: usize, label: &str) {
    let aus = media::access_units(codec, es);
    let mut g = SkipFrames::new(codec);
    let mut stream = Vec::new();
    for au in &aus[..cut] {
        g.observe(au);
        stream.extend_from_slice(au);
    }
    g.check()
        .unwrap_or_else(|e| panic!("{label}: {}", e.as_str()));
    let before = stream.len();
    for _ in 0..n {
        stream.extend(g.next_frame().unwrap());
    }
    eprintln!(
        "{label}: {} bytes per skip frame (PPS and slice)",
        (stream.len() - before) / n.max(1)
    );
    // Back at the first keyframe of the stream (its parameter sets in
    // front): a new start, as after an outage.
    stream.extend_from_slice(g.end_of_sequence());
    stream.extend_from_slice(aus[0]);
    for threads in [1, 16] {
        let (md5, err) = framemd5(codec, &stream, threads);
        assert!(err.is_empty(), "{label}, {threads} threads: ffmpeg: {err}");
        assert_eq!(md5.len(), cut + n + 1, "{label}: pictures");
        let real = framemd5(codec, &aus[..cut].concat(), threads).0;
        assert_eq!(md5[..cut], real[..], "{label}: real pictures unchanged");
        for (i, m) in md5[cut..cut + n].iter().enumerate() {
            assert_eq!(
                m,
                &real[cut - 1],
                "{label}: skip frame {i} repeats the last picture"
            );
        }
        let first = framemd5(codec, aus[0], threads).0;
        assert_eq!(md5[cut + n], first[0], "{label}: the keyframe after them");
    }
}

/// The fixtures (H.264 Constrained Baseline, HEVC Main from x265) and
/// ffmpeg-encoded 1080p streams of both codecs (x264 High with CABAC,
/// x265 with SAO, TMVP, AMP and WPP; 1080 rows is not a multiple of the
/// CTB): skip frames decode to the last picture. Needs `ffmpeg` with
/// libx264 and libx265 on PATH.
#[test]
#[ignore = "needs ffmpeg with libx264 and libx265"]
fn skip_frames_decode_with_ffmpeg() {
    assert!(have_ffmpeg(), "ffmpeg is not on PATH");
    for codec in [VideoCodec::H264, VideoCodec::Hevc] {
        let es: Vec<u8> = fixture_aus(codec).concat();
        check_decodes(codec, &es, 40, &format!("{codec} fixture"));
    }
    let h264 = encode(VideoCodec::H264, "1920x1080", 20, &["-profile:v", "high"]);
    check_decodes(VideoCodec::H264, &h264, 90, "H.264 1080p High");
    let h264_poc2 = encode(VideoCodec::H264, "640x360", 20, &["-x264-params", "ref=3"]);
    check_decodes(VideoCodec::H264, &h264_poc2, 300, "H.264 360p ref=3");
    // x264 without B-frames writes POC type 2; with them type 0, so the
    // POC LSB path is tested with B-frames, cut right after a P picture
    // (the last decoded picture is then the newest in output order, as
    // in a stream without B-frames).
    let mut g = SkipFrames::new(VideoCodec::H264);
    g.observe(&h264_poc2);
    assert_eq!(poc_type(&g), 2, "x264 -bf 0");
    let poc0 = encode(
        VideoCodec::H264,
        "640x360",
        40,
        &["-bf", "2", "-x264-params", "b-pyramid=none"],
    );
    let mut g = SkipFrames::new(VideoCodec::H264);
    g.observe(&poc0);
    assert_eq!(poc_type(&g), 0, "x264 -bf 2");
    let aus = media::access_units(VideoCodec::H264, &poc0);
    let cut = (aus.len() / 2..aus.len() - 1)
        .find(|&i| h264_slice_type(aus[i - 1]) == Some(0) && h264_slice_type(aus[i]) == Some(1))
        .expect("a P picture before B pictures");
    check_decodes_at(VideoCodec::H264, &poc0, cut, 300, "H.264 POC type 0");
    for (size, params) in [
        ("1920x1080", "bframes=0:keyint=60:log-level=error"),
        ("1280x720", "bframes=0:keyint=60:ctu=32:log-level=error"),
        (
            "1920x1080",
            "bframes=0:keyint=60:ctu=16:min-cu-size=8:log-level=error",
        ),
    ] {
        let es = encode(VideoCodec::Hevc, size, 20, &["-x265-params", params]);
        check_decodes(VideoCodec::Hevc, &es, 300, &format!("HEVC {size} {params}"));
    }
}

/// The same on a recording of the app's own stream (the S24's HEVC
/// 1080p30): `SWL_TEST_PHONE_HEVC=<feed0.hevc>`, the first few MB are
/// enough.
#[test]
#[ignore = "needs ffmpeg and SWL_TEST_PHONE_HEVC"]
fn skip_frames_decode_on_a_phone_recording() {
    let Ok(path) = std::env::var("SWL_TEST_PHONE_HEVC") else {
        panic!("set SWL_TEST_PHONE_HEVC to a recorded feed0.hevc");
    };
    let mut es = std::fs::read(path).unwrap();
    es.truncate(4_000_000);
    let aus = media::access_units(VideoCodec::Hevc, &es);
    // Whole access units only, up to the second keyframe.
    let keys: Vec<usize> = (0..aus.len())
        .filter(|&i| media::is_random_access(VideoCodec::Hevc, aus[i]))
        .collect();
    let end = keys.get(1).copied().unwrap_or(aus.len() - 1);
    let es: Vec<u8> = aus[..end].concat();
    check_decodes(VideoCodec::Hevc, &es, 300, "phone recording");
}
