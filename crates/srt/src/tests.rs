use super::*;

#[test]
fn version_is_1_5() {
    let (major, minor, _) = version();
    assert_eq!((major, minor), (1, 5), "built against libsrt 1.5");
    assert_eq!(check_version().expect("supported"), version());
}

#[test]
fn only_the_1_5_series_is_supported() {
    for ok in [(1, 5, 0), (1, 5, 3), (1, 5, 4), (1, 5, 255)] {
        supported(ok).expect("1.5.x is supported");
    }
    for bad in [(1, 4, 4), (1, 6, 0), (2, 5, 3), (0, 0, 0)] {
        let e = supported(bad).expect_err("not 1.5.x");
        assert_eq!(e.op(), "srt_getversion");
        assert_eq!(e.kind(), ErrorKind::Other);
        let (major, minor, patch) = bad;
        let text = e.to_string();
        assert!(
            text.contains(&format!("libsrt {major}.{minor}.{patch} is not supported")),
            "{text}"
        );
        assert!(text.contains("1.5.x"), "{text}");
    }
}

#[test]
fn stats_struct_matches_the_c_layout() {
    // sizeof / offsetof from a C program compiled against srt.h 1.5.3
    // on x86_64 Linux.
    #[cfg(all(target_os = "linux", target_pointer_width = "64"))]
    {
        use std::mem::{offset_of, size_of};
        assert_eq!(size_of::<sys::SRT_TRACEBSTATS>(), 496);
        assert_eq!(offset_of!(sys::SRT_TRACEBSTATS, msRTT), 328);
        assert_eq!(offset_of!(sys::SRT_TRACEBSTATS, byteRecvUnique), 488);
    }
}

#[test]
fn msgctrl_struct_matches_the_c_layout() {
    // sizeof / offsetof from a C program compiled against srt.h 1.5.3
    // on x86_64 Linux.
    #[cfg(all(target_os = "linux", target_pointer_width = "64"))]
    {
        use std::mem::{offset_of, size_of};
        assert_eq!(size_of::<sys::SRT_MSGCTRL>(), 48);
        assert_eq!(offset_of!(sys::SRT_MSGCTRL, srctime), 16);
        assert_eq!(offset_of!(sys::SRT_MSGCTRL, pktseq), 24);
        assert_eq!(offset_of!(sys::SRT_MSGCTRL, msgno), 28);
        assert_eq!(offset_of!(sys::SRT_MSGCTRL, grpdata), 32);
        assert_eq!(offset_of!(sys::SRT_MSGCTRL, grpdata_size), 40);
    }
}

#[test]
fn time_now_is_monotonic() {
    let a = time_now();
    std::thread::sleep(Duration::from_millis(5));
    let b = time_now();
    assert!(a > 0 && b - a >= 4_000, "{a} {b}");
}

#[test]
fn options_debug_hides_stream_id() {
    let o = Options {
        stream_id: Some("very-secret-key".into()),
        ..Options::default()
    };
    assert!(!format!("{o:?}").contains("very-secret"));
}

#[test]
fn long_stream_id_is_rejected_locally() {
    let o = Options {
        stream_id: Some("x".repeat(MAX_STREAM_ID + 1)),
        ..Options::default()
    };
    let e = SrtSocket::connect("127.0.0.1:9".parse().unwrap(), &o).unwrap_err();
    assert_eq!(e.kind(), ErrorKind::InvalidArgument);
}
