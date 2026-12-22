use super::*;

// ----- the A/V relation across a blackout (SWIRL-185 follow-up) -----

/// `seconds` of media with an unbroken audio cadence: the video (and
/// its configs) of [`real_media`], and the H.264 fixture's AAC frames,
/// cycled, every 1024 samples from 0, the audio config first.
fn steady_media(codec: VideoCodec, seconds: u64) -> Vec<MediaFrame> {
    let fx = fixture_media();
    let config = fx
        .iter()
        .find(|f| f.frame_type == FrameType::AudioConfig)
        .unwrap()
        .clone();
    let rate = crate::media::AudioSpecificConfig::parse(&config.data)
        .unwrap()
        .sample_rate();
    let units: Vec<&MediaFrame> = fx
        .iter()
        .filter(|f| f.frame_type == FrameType::Audio)
        .collect();
    let mut out: Vec<MediaFrame> = real_media(codec, seconds)
        .into_iter()
        .filter(|f| !matches!(f.frame_type, FrameType::Audio | FrameType::AudioConfig))
        .collect();
    out.push(MediaFrame { ts_us: 0, ..config });
    let frame = u64::from(crate::media::AAC_FRAME_SAMPLES);
    let mut k = 0u64;
    loop {
        let ts_us = k * frame * 1_000_000 / u64::from(rate);
        if ts_us >= seconds * 1_000_000 {
            break;
        }
        out.push(MediaFrame {
            frame_type: FrameType::Audio,
            ts_us,
            data: units[k as usize % units.len()].data.clone(),
        });
        k += 1;
    }
    // Stable: configs stay in front of their frame.
    out.sort_by_key(|f| f.ts_us);
    out
}

/// What a gap takes away.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GapKind {
    /// Everything (a blackout: the phone's network, or the uplink).
    Both,
    /// Video only (audio goes on).
    Video,
    /// Audio only (video goes on).
    Audio,
}

/// A gap as the session task sees it: nothing of `kind` captured in
/// `[start, start + len - recovered)` (media time) arrives; what was
/// captured after (for a phone-side blackout: what the phone still had
/// inside the latency budget, retransmitted after it) comes at its own
/// release time, as before. Frames at their release times (capture +
/// `delay`), the timer every 20 ms in between and after each frame, a
/// video gap reported before the first video frame after a video hole.
/// Returns the caller's TS, the frames handed in and the stats.
fn gap_run(
    codec: VideoCodec,
    seconds: u64,
    kind: GapKind,
    hole: (u64, u64),
    recovered: u64,
) -> (Vec<u8>, Vec<(Frame, u64)>, SessionOutputStats) {
    let epoch = 13 << 40;
    let media = steady_media(codec, seconds);
    let all = released(&media, epoch, 2_000_000, (u64::MAX, u64::MAX));
    let lost = hole.0..hole.0 + hole.1 - recovered;
    let takes = |t: FrameType| match kind {
        GapKind::Both => true,
        GapKind::Video => t.is_video(),
        GapKind::Audio => t == FrameType::Audio,
    };
    let mut out = fill_output();
    let (s, rx) = subscriber(1 << 22);
    out.subscribers.push(s);
    let mut handed = Vec::new();
    let mut next_tick = 0;
    let mut gap_told = kind == GapKind::Audio;
    for (f, r) in all {
        let t = f.capture_ts - epoch;
        if lost.contains(&t) && takes(f.frame_type) {
            continue;
        }
        while next_tick < r {
            out.tick(next_tick);
            next_tick += 20_000;
        }
        if t >= lost.end && f.frame_type.is_video() && !gap_told {
            gap_told = true;
            out.video_gap(0);
        }
        out.on_frame(&f, Some(r));
        out.tick(r);
        handed.push((f, r));
    }
    (drain(&rx), handed, out.stats())
}

/// SWIRL-185 follow-up: after any gap the filler bridges in one session
/// (both streams: a blackout on the phone side, with what the phone
/// still had inside the budget arriving afterwards, or lost on the
/// way; video only; audio only), of 1, 6 and 20 s and at several
/// phases against the frame grids, H.264 and HEVC, the real frames sit
/// at their own release-clock times: audio PTS minus video PTS for
/// frames captured at the same instant is the same after the gap as
/// before it, within 2 ms (it is 0 here: the same release clock and
/// the same sample-continuous timeline carry both). The timeline stays
/// continuous: PTS never step back, no hole over a frame interval.
///
/// (The OBS run of 2026-11-25 saw the SRT Media Source's offset move by
/// 2 frames after a phone-side blackout, and by 1 frame in a run with
/// no fill at all (`loss-jitter`): not in the muxed TS, which this
/// test and `tests/srt_outage_av.rs` check.)
#[test]
fn av_relation_survives_gaps() {
    let epoch = 13 << 40;
    for codec in [VideoCodec::H264, VideoCodec::Hevc] {
        for len_s in [1u64, 6, 20] {
            let len = len_s * 1_000_000;
            let blackout_recovered = if len > 2_000_000 { 1_980_000 } else { len / 2 };
            let cases = [
                (GapKind::Both, blackout_recovered),
                (GapKind::Both, 0),
                (GapKind::Video, 0),
                (GapKind::Audio, 0),
            ];
            for (kind, recovered) in cases {
                for phase in [0u64, 13_000, 517_000] {
                    let start = 5_000_000 + phase;
                    let seconds = 5 + len_s + 8;
                    let (ts, frames, st) = gap_run(codec, seconds, kind, (start, len), recovered);
                    let label = format!(
                        "{codec}, {kind:?} gap of {len_s} s from {start} us, {recovered} us recovered"
                    );
                    let c = continuity(&ts);
                    assert!(
                        c.max_video_gap <= 3_010,
                        "{label}: video gap {}",
                        c.max_video_gap
                    );
                    assert!(
                        c.max_audio_gap <= 1_925,
                        "{label}: audio gap {}",
                        c.max_audio_gap
                    );
                    if kind != GapKind::Audio {
                        assert!(st.video_fill_frames > 0, "{label}: filled");
                    }
                    let (v, a) = real_pts(&ts, &frames);
                    let before = av_relation(&v, &a, epoch, 1_500_000..start);
                    let after =
                        av_relation(&v, &a, epoch, start + len + 1_500_000..seconds * 1_000_000);
                    assert!(
                        before.1 > 60 && before.2 > 100 && after.1 > 120 && after.2 > 200,
                        "{label}: frames matched {before:?} {after:?}"
                    );
                    assert!(before.0.abs() <= AV_TOLERANCE, "{label}: before {before:?}");
                    assert!(
                        (after.0 - before.0).abs() <= AV_TOLERANCE,
                        "{label}: A/V relation {:.2} ms before, {:.2} ms after",
                        before.0 / 90.0,
                        after.0 / 90.0
                    );
                }
            }
        }
    }
}
