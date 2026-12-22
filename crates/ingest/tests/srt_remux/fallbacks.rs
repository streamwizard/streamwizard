use super::analysis::*;
use super::*;

// ---------------------------------------------------------------------------
// (d) Fallbacks and the setting

/// Runs `s` and returns the caller's bytes and the counters.
async fn one(
    name: &str,
    s: &Stream,
    tweak: impl FnOnce(&mut ServerConfig),
) -> (Vec<u8>, ingest::StatsSnapshot) {
    let (got, snap) = run(name, std::slice::from_ref(s), Duration::ZERO, false, tweak).await;
    (concat(&got), snap)
}

/// The caller got the sender's bytes unchanged from a keyframe on (after
/// the gate's PAT and PMT copies).
fn assert_passthrough(name: &str, out: &[u8], input: &[u8]) {
    assert!(
        out.len() > 100 * TS_PACKET_LEN,
        "{name}: {} bytes",
        out.len()
    );
    let probe = &out[2 * TS_PACKET_LEN..12 * TS_PACKET_LEN];
    let at = input
        .windows(probe.len())
        .position(|w| w == probe)
        .unwrap_or_else(|| panic!("{name}: the output is not the sender's TS"));
    let tail = &out[2 * TS_PACKET_LEN..];
    assert_eq!(&input[at..at + tail.len()], tail, "{name}: unchanged");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unsupported_layouts_fall_back_to_passthrough() {
    let base = Stream::new(Codec::H264, Audio::Stereo48, 4);
    type Edit = fn(&mut Vec<(u8, u16)>);
    let cases: [(&str, Edit); 4] = [
        ("mpeg2-video", |es| es[0].0 = 0x02),
        ("mp2-audio", |es| es[1].0 = 0x03),
        ("scte35", |es| es.push((0x86, 0x1f0))),
        ("two-audio", |es| es.push((0x0f, 0x102))),
    ];
    for (label, edit) in cases {
        let mut s = base.clone();
        for (_, m) in &mut s.messages {
            rewrite_pmt(m, edit);
        }
        let name = format!("remux-fallback-{label}");
        let (out, snap) = one(&name, &s, |_| {}).await;
        assert_eq!(snap.srt_in_remux_sessions, 1, "{name}");
        assert_eq!(snap.srt_in_relay_fallbacks, 1, "{name}");
        assert_passthrough(&name, &out, &s.bytes());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn b_frames_and_5_1_audio_fall_back_to_passthrough() {
    // ffmpeg's H.264 with B-frames (the fixture), 2 s.
    let bytes = fixture("h264-bf.ts");
    let s = Stream {
        messages: bytes
            .chunks(MSG)
            .enumerate()
            .map(|(i, c)| {
                (
                    Duration::from_micros(i as u64 * 2_000_000 / (bytes.len() / MSG) as u64),
                    c.to_vec(),
                )
            })
            .collect(),
        ..Stream::new(Codec::H264, Audio::Stereo48, 1)
    };
    let (out, snap) = one("remux-fallback-bframes", &s, |_| {}).await;
    assert_eq!(snap.srt_in_relay_fallbacks, 1);
    // ffmpeg's TS has an SDT the gate does not copy: compare from the
    // keyframe on.
    assert_passthrough("remux-fallback-bframes", &out, &s.bytes());

    // AAC 5.1: no silent frame.
    let mut s = Stream::new(Codec::H264, Audio::Stereo48, 4);
    let six = AudioSpecificConfig {
        object_type: 2,
        sampling_index: 3,
        channel_config: 6,
    };
    for (_, m) in &mut s.messages {
        for p in m.chunks_mut(TS_PACKET_LEN) {
            // The ADTS channel configuration of every audio PES start.
            if pid(p) == PID_AUDIO && p[1] & 0x40 != 0 {
                let pos = if p[3] & 0x20 != 0 {
                    5 + usize::from(p[4])
                } else {
                    4
                };
                let h = &mut p[pos + 14..];
                if h[0] == 0xff && h[1] & 0xf0 == 0xf0 {
                    h[2] = (h[2] & !0x01) | ((six.channel_config >> 2) & 1);
                    h[3] = (h[3] & 0x3f) | ((six.channel_config & 3) << 6);
                }
            }
        }
    }
    let (out, snap) = one("remux-fallback-51", &s, |_| {}).await;
    assert_eq!(snap.srt_in_relay_fallbacks, 1);
    assert_passthrough("remux-fallback-51", &out, &s.bytes());
}

/// `SWL_SRT_RELAY=passthrough` relays the bytes; the default remuxes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_setting_chooses_the_relay() {
    let s = Stream::new(Codec::H264, Audio::Stereo48, 4);
    let (out, snap) = one("remux-setting-pass", &s, |c| {
        c.srt_input_settings.relay = RelayMode::Passthrough;
    })
    .await;
    assert_eq!(snap.srt_in_remux_sessions, 0);
    assert_eq!(out, s.bytes(), "the sender's bytes");
    let (out, snap) = one("remux-setting-remux", &s, |_| {}).await;
    assert_eq!(snap.srt_in_remux_sessions, 1);
    assert_eq!(snap.srt_in_relay_fallbacks, 0);
    assert_ne!(out, s.bytes());
    let r = analyze(&out, &[s]);
    r.assert_clean("remux-setting-remux");
    // Our muxer's timeline: PTS from 1.4 s, not the sender's (near 2^33).
    assert!(r.video[0].pts_us < 10e6, "{}", r.video[0].pts_us);
}

/// Without the plugin listener the release thread still runs for the
/// remuxed output; with it, both get the same frames.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remux_with_and_without_a_plugin_feed() {
    let s = Stream::new(Codec::H264, Audio::Stereo48, 6);
    for (plugin, name) in [(false, "remux-no-plugin"), (true, "remux-plugin")] {
        let (out, snap) = one(name, &s, |c| {
            if plugin {
                c.plugin_listen = Some("127.0.0.1:0".parse().unwrap());
            }
        })
        .await;
        let r = analyze(&out, std::slice::from_ref(&s));
        r.print(name);
        r.assert_clean(name);
        assert!(r.real_video() > 100);
        if plugin {
            assert!(snap.srt_in_plugin_frames > 0, "{name}");
        } else {
            assert_eq!(snap.srt_in_plugin_frames, 0, "{name}");
        }
    }
}
