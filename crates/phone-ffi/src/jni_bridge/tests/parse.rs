use super::*;

#[test]
fn frame_types_match_the_kotlin_wire_values() {
    // EncodedFrame.kt: KEY(1), DELTA(2), CONFIG(3), AUDIO(4), AUDIO_CONFIG(5).
    assert_eq!(frame_type(1), Some(FrameType::VideoKey));
    assert_eq!(frame_type(2), Some(FrameType::VideoDelta));
    assert_eq!(frame_type(3), Some(FrameType::VideoConfig));
    assert_eq!(frame_type(4), Some(FrameType::Audio));
    assert_eq!(frame_type(5), Some(FrameType::AudioConfig));
    for bad in [0, 6, -1, 256 + 1, jint::MAX, jint::MIN] {
        assert_eq!(frame_type(bad), None, "{bad}");
    }
}

/// The app's defaults: start 2500, min 500, max 6000 kbit/s.
const B: (jint, jint, jint) = (2_500, 500, 6_000);

#[test]
fn create_arguments_are_validated() {
    let ok = parse_create("00112233445566ff", "127.0.0.1", 7000, 2000, B).unwrap();
    assert_eq!(ok.session_id, 0x0011_2233_4455_66ff);
    assert_eq!(ok.remote, "127.0.0.1:7000".parse().unwrap());
    assert_eq!(ok.reliability.latency_us, 2_000_000);
    assert_eq!(
        ok.bitrate,
        BitrateLimits {
            start_kbps: 2_500,
            min_kbps: 500,
            max_kbps: 6_000
        }
    );
    let v6 = parse_create("00112233445566ff", "::1", 9, 800, B).unwrap();
    assert_eq!(v6.remote, "[::1]:9".parse().unwrap());
    assert_eq!(
        parse_create("00112233445566FF", "127.0.0.1", 7000, 2000, B).unwrap_err(),
        CreateError::SessionId
    );
    assert_eq!(
        parse_create("0000000000000000", "127.0.0.1", 7000, 2000, B).unwrap_err(),
        CreateError::SessionId
    );
    for port in [0, -1, 65536] {
        assert_eq!(
            parse_create("00112233445566ff", "127.0.0.1", port, 2000, B).unwrap_err(),
            CreateError::Port(port)
        );
    }
    for ms in [0, 799, 10001, -5] {
        assert_eq!(
            parse_create("00112233445566ff", "127.0.0.1", 7000, ms, B).unwrap_err(),
            CreateError::Latency(ms)
        );
    }
    assert!(matches!(
        parse_create("00112233445566ff", "no such host.invalid", 7000, 2000, B),
        Err(CreateError::Resolve)
    ));
    assert!(
        parse_create("00112233445566ff", "localhost", 7000, 2000, B)
            .unwrap()
            .remote
            .ip()
            .is_loopback()
    );
}

#[test]
fn bitrate_limits_are_validated() {
    assert_eq!(parse_bitrate(500, 500, 500).unwrap().start_kbps, 500);
    assert_eq!(parse_bitrate(6_000, 500, 6_000).unwrap().max_kbps, 6_000);
    for (start, min, max) in [
        (2_500, 0, 6_000),
        (2_500, -1, 6_000),
        (400, 500, 6_000),
        (7_000, 500, 6_000),
        (2_500, 3_000, 2_000),
        (2_500, 500, MAX_BITRATE_KBPS + 1),
        (jint::MIN, jint::MIN, jint::MAX),
    ] {
        assert_eq!(
            parse_bitrate(start, min, max).unwrap_err(),
            CreateError::Bitrate(start, min, max)
        );
    }
    assert_eq!(
        parse_create(
            "00112233445566ff",
            "127.0.0.1",
            7000,
            2000,
            (100, 500, 6_000)
        )
        .unwrap_err(),
        CreateError::Bitrate(100, 500, 6_000)
    );
    assert_eq!(
        CreateError::Bitrate(100, 500, 6_000).to_string(),
        "bitrate start 100, min 500, max 6000 kbit/s: need 0 < min <= start <= max <= 1000000"
    );
}

#[test]
fn secret_length_error_message() {
    assert_eq!(
        CreateError::SecretLength(31).to_string(),
        "session secret must be 32 bytes, got 31"
    );
}

#[test]
fn buffer_ranges() {
    assert_eq!(buffer_range(10, 0, 10), Some((0, 10)));
    assert_eq!(buffer_range(10, 4, 6), Some((4, 6)));
    assert_eq!(buffer_range(10, 4, 7), None);
    assert_eq!(buffer_range(10, -1, 1), None);
    assert_eq!(buffer_range(10, 0, -1), None);
    assert_eq!(buffer_range(10, 10, 0), Some((10, 0)));
    assert!(buffer_range(usize::MAX, jint::MAX, jint::MAX).is_some());
}

#[test]
fn stats_values_follow_the_field_order() {
    let s = Stats {
        state: State::Disconnected,
        frames_sent: 42,
        srtt_us: u64::MAX,
        ..Stats::default()
    };
    let v = stats_values(&s);
    assert_eq!(v.len(), Stats::LEN);
    assert_eq!(v[0], 2);
    let at = |n: &str| Stats::FIELDS.iter().position(|&x| x == n).unwrap();
    assert_eq!(v[at("frames_sent")], 42);
    assert_eq!(v[at("srtt_us")], jlong::MAX, "saturates");
}

/// SWIRL-476: the normal values are today's behaviour; out-of-range
/// values are clamped and reported.
#[test]
fn power_switches_are_clamped() {
    assert_eq!(
        parse_power(100, true, 2_000, false),
        (PowerConfig::default(), false)
    );
    let (p, clamped) = parse_power(1_000, false, 20_000, true);
    assert!(!clamped);
    assert_eq!(
        p,
        PowerConfig {
            link_probe_interval_us: 1_000_000,
            audio_copies: false,
            wake_quantum_us: 20_000,
            standby_silent: true,
        }
    );
    for (ms, us, want) in [
        (50, 2_000, (100_000, 2_000)),
        (-1, 2_000, (100_000, 2_000)),
        (60_000, 2_000, (5_000_000, 2_000)),
        (100, -5, (100_000, 0)),
        (100, 50_000, (100_000, 20_000)),
    ] {
        let (p, clamped) = parse_power(ms, true, us, false);
        assert!(clamped, "{ms} {us}");
        assert_eq!((p.link_probe_interval_us, p.wake_quantum_us), want);
    }
}

#[test]
fn net_test_values_match_the_kotlin_enum() {
    use std::num::NonZeroU32;

    use sender::NetTest;

    use super::net_test_ops::parse_net_test;

    // NetTest.kt: NORMAL(0), NO_SIGNAL(-1), the rates in kbit/s.
    assert_eq!(parse_net_test(0), Some(None));
    assert_eq!(parse_net_test(-1), Some(Some(NetTest::NoSignal)));
    for k in [2000, 1000, 700, 500, 300] {
        let want = NetTest::Rate(NonZeroU32::new(k as u32).unwrap());
        assert_eq!(parse_net_test(k), Some(Some(want)));
    }
    for bad in [-2, jint::MIN] {
        assert_eq!(parse_net_test(bad), None, "{bad}");
    }
}
