use std::path::{Path, PathBuf};
use std::process::Command;

use super::*;

fn asc(object_type: u8, sampling_index: u8, channel_config: u8) -> AudioSpecificConfig {
    AudioSpecificConfig {
        object_type,
        sampling_index,
        channel_config,
    }
}

const LC_48K_STEREO: AudioSpecificConfig = AudioSpecificConfig {
    object_type: 2,
    sampling_index: 3,
    channel_config: 2,
};

/// Capture time of frame `i` at 48 kHz, as the phone (and the fake
/// phone) computes it.
fn t48(i: u64) -> u64 {
    10_000_000 + i * 1024 * 1_000_000 / 48_000
}

#[test]
fn detect_exact_and_jitter() {
    // Back to back: nothing.
    for i in 0..100 {
        assert_eq!(detect(t48(i), t48(i + 1), 48_000), Gap::None);
    }
    // Jitter up to just under half a frame either way: nothing.
    let f = 21_333;
    for d in [
        f - 10_000,
        f - 3_000,
        f,
        f + 3_000,
        f + 10_000,
        f * 3 / 2 - 1,
    ] {
        assert_eq!(detect(0, d, 48_000), Gap::None, "delta {d}");
    }
    // Same time or backwards: nothing.
    assert_eq!(detect(5_000, 5_000, 48_000), Gap::None);
    assert_eq!(detect(5_000, 1_000, 48_000), Gap::None);
    // Half a frame of hole is rounded up to one frame.
    assert_eq!(detect(0, 32_000, 48_000), Gap::Fill(1));
}

#[test]
fn detect_missing_frames() {
    // 1 missing.
    assert_eq!(detect(t48(7), t48(9), 48_000), Gap::Fill(1));
    // 5 missing, with a little jitter.
    assert_eq!(detect(t48(7), t48(13), 48_000), Gap::Fill(5));
    assert_eq!(detect(t48(7), t48(13) + 4_000, 48_000), Gap::Fill(5));
    assert_eq!(detect(t48(7), t48(13) - 4_000, 48_000), Gap::Fill(5));
    // 44.1 kHz (23.22 ms frames).
    let t44 = |i: u64| i * 1024 * 1_000_000 / 44_100;
    assert_eq!(detect(t44(3), t44(4), 44_100), Gap::None);
    assert_eq!(detect(t44(3), t44(5), 44_100), Gap::Fill(1));
    assert_eq!(detect(t44(3), t44(10), 44_100), Gap::Fill(6));
}

#[test]
fn detect_caps_at_two_seconds() {
    // 2 s at 48 kHz is 93.75 frames: 93 are filled, 94 are not.
    assert_eq!(detect(t48(0), t48(94), 48_000), Gap::Fill(93));
    assert_eq!(detect(t48(0), t48(95), 48_000), Gap::TooLong(94));
    assert_eq!(
        detect(t48(0), t48(0) + 60_000_000, 48_000),
        Gap::TooLong(2812)
    );
    // 44.1 kHz: 86.13 frames.
    let t44 = |i: u64| i * 1024 * 1_000_000 / 44_100;
    assert_eq!(detect(t44(0), t44(87), 44_100), Gap::Fill(86));
    assert_eq!(detect(t44(0), t44(88), 44_100), Gap::TooLong(87));
}

#[test]
fn filler_timestamps_continue_the_last_frame() {
    let mut g = GapFiller::new();
    assert_eq!(g.next(LC_48K_STEREO, t48(0)), Outcome::Continuous);
    assert_eq!(g.next(LC_48K_STEREO, t48(1)), Outcome::Continuous);
    // Frames 2..=6 missing.
    let Outcome::Fill(fill) = g.next(LC_48K_STEREO, t48(7)) else {
        panic!("expected a fill");
    };
    assert_eq!(fill.count, 5);
    assert_eq!(fill.frame, SILENT_LC_STEREO);
    let ts: Vec<u64> = fill.timestamps().collect();
    // Sample-exact from the last real frame (the phone's own values
    // truncate, so allow 1 µs).
    for (k, t) in ts.iter().enumerate() {
        assert!(t.abs_diff(t48(2 + k as u64)) <= 1, "{ts:?}");
    }
    assert_eq!(g.next(LC_48K_STEREO, t48(8)), Outcome::Continuous);
    assert_eq!(
        g.stats(),
        FillStats {
            frames: 5,
            gaps: 1,
            unfilled: 0
        }
    );
}

#[test]
fn filler_cap_backwards_and_config_changes() {
    let mut g = GapFiller::new();
    g.next(LC_48K_STEREO, t48(0));
    // A 3 s hole: not filled.
    let r = g.next(LC_48K_STEREO, t48(0) + 3_000_000);
    assert!(
        matches!(r, Outcome::TooLong { missing: 140, hole_us } if hole_us == 3_000_000 - 21_333),
        "{r:?}"
    );
    // A frame slightly back in time: ignored, the newest time stays.
    let now = t48(0) + 3_000_000;
    assert_eq!(g.next(LC_48K_STEREO, now - 5_000), Outcome::Continuous);
    assert!(matches!(
        g.next(LC_48K_STEREO, now + 2 * 21_333),
        Outcome::Fill(Fill { count: 1, .. })
    ));
    // A big jump back restarts the timeline there.
    assert_eq!(g.next(LC_48K_STEREO, 1_000), Outcome::Continuous);
    assert!(matches!(
        g.next(LC_48K_STEREO, 1_000 + 3 * 21_333),
        Outcome::Fill(Fill { count: 2, .. })
    ));
    // A new config restarts too.
    let mono = asc(2, 3, 1);
    assert_eq!(g.next(mono, 1_000 + 10 * 21_333), Outcome::Continuous);
    let Outcome::Fill(f) = g.next(mono, 1_000 + 12 * 21_333) else {
        panic!()
    };
    assert_eq!(f.frame, SILENT_LC_MONO);
    // Reset: the next frame fills nothing.
    g.reset();
    assert_eq!(g.next(mono, 1_000 + 20 * 21_333), Outcome::Continuous);
    assert_eq!(g.stats().unfilled, 1);
}

#[test]
fn unsupported_configs_are_not_filled() {
    for c in [asc(1, 3, 2), asc(4, 3, 2), asc(2, 3, 3), asc(2, 4, 6)] {
        assert_eq!(silent_frame(c), None, "{c:?}");
        let mut g = GapFiller::new();
        g.next(c, 0);
        assert_eq!(g.next(c, 50_000), Outcome::Unsupported { first: true });
        assert_eq!(g.next(c, 100_000), Outcome::Unsupported { first: false });
        assert_eq!(g.stats().frames, 0);
    }
    assert_eq!(silent_frame(asc(2, 4, 1)), Some(SILENT_LC_MONO));
    assert_eq!(silent_frame(asc(2, 4, 2)), Some(SILENT_LC_STEREO));
}

// ----- the silent frames themselves -----

/// MSB-first bit writer for building raw data blocks per spec.
#[derive(Default)]
struct Bits {
    bits: Vec<bool>,
}

impl Bits {
    fn put(&mut self, value: u32, n: u32) {
        for i in (0..n).rev() {
            self.bits.push((value >> i) & 1 == 1);
        }
    }

    fn bytes(mut self) -> Vec<u8> {
        while !self.bits.len().is_multiple_of(8) {
            self.bits.push(false);
        }
        self.bits
            .chunks(8)
            .map(|c| c.iter().fold(0u8, |b, &bit| (b << 1) | u8::from(bit)))
            .collect()
    }
}

/// `ics_info` (ISO 14496-3 4.4.2.1) for a long window with no bands.
fn ics_info(b: &mut Bits) {
    b.put(0, 1); // ics_reserved_bit
    b.put(0, 2); // window_sequence: ONLY_LONG_SEQUENCE
    b.put(1, 1); // window_shape: KBD
    b.put(0, 6); // max_sfb
    b.put(0, 1); // predictor_data_present
}

/// `individual_channel_stream` with no bands: `global_gain`, (ics_info),
/// section/scale factor/spectral data empty, no pulse, TNS or gain
/// control.
fn ics(b: &mut Bits, with_info: bool) {
    b.put(160, 8); // global_gain
    if with_info {
        ics_info(b);
    }
    b.put(0, 3); // pulse, tns, gain_control data_present
}

/// Raw data blocks built from the spec, to check the constants.
fn built(channels: u8) -> Vec<u8> {
    let mut b = Bits::default();
    match channels {
        1 => {
            b.put(0, 3); // ID_SCE
            b.put(0, 4); // element_instance_tag
            ics(&mut b, true);
        }
        _ => {
            b.put(1, 3); // ID_CPE
            b.put(0, 4);
            b.put(1, 1); // common_window
            ics_info(&mut b);
            b.put(0, 2); // ms_mask_present
            ics(&mut b, false);
            ics(&mut b, false);
        }
    }
    b.put(7, 3); // ID_END
    b.bytes()
}

#[test]
fn constants_match_the_spec_layout() {
    assert_eq!(built(1), SILENT_LC_MONO);
    assert_eq!(built(2), SILENT_LC_STEREO);
}

fn scratch(name: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("swl-silence-{}-{name}", std::process::id()));
    let _ = std::fs::remove_file(&p);
    p
}

fn has_ffmpeg() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|o| o.status.success())
}

/// Decodes an ADTS file to interleaved f32 PCM; errors fail the test.
fn decode_f32(file: &Path) -> Vec<f32> {
    let out = Command::new("ffmpeg")
        .args(["-v", "error", "-xerror", "-f", "aac", "-i"])
        .arg(file)
        .args(["-f", "f32le", "-acodec", "pcm_f32le", "-"])
        .output()
        .expect("ffmpeg runs");
    assert!(
        out.status.success() && out.stderr.is_empty(),
        "ffmpeg decode of {}: {}",
        file.display(),
        String::from_utf8_lossy(&out.stderr)
    );
    let (samples, rest) = out.stdout.as_chunks::<4>();
    assert!(rest.is_empty(), "whole f32 samples");
    samples.iter().map(|c| f32::from_le_bytes(*c)).collect()
}

fn adts_stream(c: AudioSpecificConfig, frames: &[&[u8]]) -> Vec<u8> {
    let mut out = Vec::new();
    for f in frames {
        out.extend_from_slice(&c.adts_header(f.len()).unwrap());
        out.extend_from_slice(f);
    }
    out
}

/// Every supported config: ffmpeg decodes the silent frame to exactly
/// 1024 samples per channel, all zero.
#[test]
fn silent_frames_decode_to_zeros_with_ffmpeg() {
    if !has_ffmpeg() {
        eprintln!("ffmpeg not on PATH; skipping the decode check");
        return;
    }
    // 48, 44.1, 32 and 16 kHz.
    for sampling_index in [3, 4, 5, 8] {
        for channels in [1u8, 2] {
            let c = asc(2, sampling_index, channels);
            let frame = silent_frame(c).unwrap();
            let n = 20;
            let file = scratch(&format!("{sampling_index}-{channels}.aac"));
            std::fs::write(&file, adts_stream(c, &vec![frame; n])).unwrap();
            let pcm = decode_f32(&file);
            assert_eq!(
                pcm.len(),
                n * 1024 * usize::from(channels),
                "{c:?}: 1024 samples per channel and frame"
            );
            assert!(pcm.iter().all(|&s| s == 0.0), "{c:?}: silence");
            let _ = std::fs::remove_file(&file);
        }
    }
}

/// Real audio with silent frames in between decodes without errors and
/// keeps one frame of output per frame.
#[test]
fn silent_frames_mix_with_real_audio() {
    if !has_ffmpeg() {
        eprintln!("ffmpeg not on PATH; skipping the decode check");
        return;
    }
    let fixture =
        std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/av.aac")).unwrap();
    let frames = crate::media::adts_frames(&fixture).unwrap();
    let c = frames[0].config;
    let mixed: Vec<&[u8]> = frames
        .iter()
        .enumerate()
        .map(|(i, f)| {
            if (50..55).contains(&i) || i % 17 == 0 {
                silent_frame(c).unwrap()
            } else {
                f.payload
            }
        })
        .collect();
    let file = scratch("mixed.aac");
    std::fs::write(&file, adts_stream(c, &mixed)).unwrap();
    let pcm = decode_f32(&file);
    assert_eq!(
        pcm.len(),
        frames.len() * 1024 * usize::from(c.channel_config)
    );
    let _ = std::fs::remove_file(&file);
}
