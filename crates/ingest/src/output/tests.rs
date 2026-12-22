use super::*;

const SPS_PPS: &[u8] = &[
    0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x0d, 0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80,
];
const IDR: &[u8] = &[0, 0, 1, 0x65, 0x88, 0x84];
const P: &[u8] = &[0, 0, 1, 0x41, 0x9a, 0x01];

fn frame(frame_type: FrameType, data: &[u8]) -> Frame {
    Frame {
        pts_offset: 0,
        feed_id: 0,
        frame_seq: 0,
        capture_ts: 0,
        frame_type,
        priority: 0,
        data: data.to_vec(),
    }
}

fn root(name: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("swl-output-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&p);
    p
}

fn session() -> SessionId {
    SessionId::new(0x0123_4567_89ab_cdef).unwrap()
}

#[test]
fn video_out_of_band_params_and_gaps() {
    let root = root("video");
    let mut r = Recording::new(&root, session(), OffsetDateTime::UNIX_EPOCH);
    // Delta and key before any config: skipped, nothing created.
    r.write_frame(&frame(FrameType::VideoDelta, P)).unwrap();
    r.write_frame(&frame(FrameType::VideoKey, IDR)).unwrap();
    assert!(r.dir().is_none());
    r.write_frame(&frame(FrameType::VideoConfig, SPS_PPS))
        .unwrap();
    r.write_frame(&frame(FrameType::VideoDelta, P)).unwrap(); // still no keyframe
    r.write_frame(&frame(FrameType::VideoKey, IDR)).unwrap();
    r.write_frame(&frame(FrameType::VideoDelta, P)).unwrap();
    // Same config again: not rewritten.
    r.write_frame(&frame(FrameType::VideoConfig, SPS_PPS))
        .unwrap();
    r.write_frame(&frame(FrameType::VideoKey, IDR)).unwrap();
    // Gap: deltas skipped until the next keyframe.
    r.video_gap(0);
    r.write_frame(&frame(FrameType::VideoDelta, P)).unwrap();
    // Changed config: written before the next keyframe.
    let new_params = [&SPS_PPS[..10], &[0x0e], &SPS_PPS[10..]].concat();
    r.write_frame(&frame(FrameType::VideoConfig, &new_params))
        .unwrap();
    r.write_frame(&frame(FrameType::VideoKey, IDR)).unwrap();
    r.write_frame(&frame(FrameType::VideoDelta, P)).unwrap();
    let dir = r.dir().unwrap().to_owned();
    assert_eq!(
        dir.file_name().unwrap(),
        "0123456789abcdef-19700101T000000Z"
    );
    let stats = r.finish().unwrap();
    assert_eq!(stats.video_frames, 5);
    assert_eq!(stats.video_skipped, 4);
    let got = fs::read(dir.join("feed0.h264")).unwrap();
    let want = [SPS_PPS, IDR, P, IDR, &new_params, IDR, P].concat();
    assert_eq!(got, want);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn video_in_band_params_are_not_duplicated() {
    let root = root("inband");
    let mut r = Recording::new(&root, session(), OffsetDateTime::UNIX_EPOCH);
    let key = [SPS_PPS, IDR].concat();
    r.write_frame(&frame(FrameType::VideoConfig, SPS_PPS))
        .unwrap();
    r.write_frame(&frame(FrameType::VideoKey, &key)).unwrap();
    r.write_frame(&frame(FrameType::VideoDelta, P)).unwrap();
    let dir = r.dir().unwrap().to_owned();
    r.finish().unwrap();
    assert_eq!(
        fs::read(dir.join("feed0.h264")).unwrap(),
        [&key[..], P].concat()
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn audio_gets_adts_headers() {
    let root = root("audio");
    let mut r = Recording::new(&root, session(), OffsetDateTime::UNIX_EPOCH);
    r.write_frame(&frame(FrameType::Audio, &[1, 2, 3])).unwrap(); // no config yet
    r.write_frame(&frame(FrameType::AudioConfig, &[0x11, 0x90]))
        .unwrap();
    r.write_frame(&frame(FrameType::Audio, &[1, 2, 3])).unwrap();
    r.write_frame(&frame(FrameType::Audio, &[4, 5])).unwrap();
    r.write_frame(&frame(FrameType::AudioConfig, &[0xff]))
        .unwrap(); // bad, ignored
    let dir = r.dir().unwrap().to_owned();
    let stats = r.finish().unwrap();
    assert_eq!(
        (stats.audio_frames, stats.audio_skipped, stats.bad_config),
        (2, 1, 1)
    );
    let data = fs::read(dir.join("feed0.aac")).unwrap();
    let frames = media::adts_frames(&data).unwrap();
    let payloads: Vec<&[u8]> = frames.iter().map(|f| f.payload).collect();
    assert_eq!(payloads, [&[1u8, 2, 3][..], &[4, 5]]);
    assert_eq!(frames[0].config.to_bytes(), [0x11, 0x90]);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn audio_holes_are_filled_with_silence() {
    let root = root("audio-gaps");
    let mut r = Recording::new(&root, session(), OffsetDateTime::UNIX_EPOCH);
    r.write_frame(&frame(FrameType::AudioConfig, &[0x11, 0x90]))
        .unwrap();
    // 48 kHz frames 0..40 with 1 (5), 5 (20..25) and 3 s (after 39)
    // missing.
    let t = |i: u64| 7_000_000 + i * 1024 * 1_000_000 / 48_000;
    let lost = |i: u64| i == 5 || (20..25).contains(&i);
    for i in (0..40).filter(|&i| !lost(i)) {
        let mut f = frame(FrameType::Audio, &[i as u8 + 1; 9]);
        f.capture_ts = t(i);
        r.write_frame(&f).unwrap();
    }
    let mut f = frame(FrameType::Audio, &[0xee; 9]);
    f.capture_ts = t(39) + 3_000_000;
    r.write_frame(&f).unwrap();
    let dir = r.dir().unwrap().to_owned();
    let stats = r.finish().unwrap();
    assert_eq!(
        (
            stats.audio_frames,
            stats.audio_silence_frames,
            stats.audio_gaps_unfilled
        ),
        (35, 6, 1)
    );
    let data = fs::read(dir.join("feed0.aac")).unwrap();
    let payloads: Vec<Vec<u8>> = media::adts_frames(&data)
        .unwrap()
        .iter()
        .map(|f| f.payload.to_vec())
        .collect();
    let mut want: Vec<Vec<u8>> = (0..40)
        .map(|i| {
            if lost(i) {
                crate::silence::SILENT_LC_STEREO.to_vec()
            } else {
                vec![i as u8 + 1; 9]
            }
        })
        .collect();
    want.push(vec![0xee; 9]);
    assert_eq!(payloads, want);
    assert_eq!(stats.bytes, data.len() as u64);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn unknown_codec_config_is_ignored() {
    let root = root("badcodec");
    let mut r = Recording::new(&root, session(), OffsetDateTime::UNIX_EPOCH);
    r.write_frame(&frame(FrameType::VideoConfig, &[0, 0, 1, 0x68, 0xce]))
        .unwrap();
    r.write_frame(&frame(FrameType::VideoKey, IDR)).unwrap();
    assert!(r.dir().is_none());
    assert_eq!(r.stats().bad_config, 1);
    assert_eq!(r.stats().video_skipped, 1);
}
