// SPDX-License-Identifier: MIT

use super::*;

#[test]
fn config_layout_keeps_the_old_offsets() {
    // on_failure was appended (SWIRL-130); everything before it stays.
    let ptr = std::mem::size_of::<*const c_void>();
    assert_eq!(
        std::mem::offset_of!(swirl_client_config, on_failure),
        std::mem::offset_of!(swirl_client_config, user) + ptr
    );
    assert_eq!(std::mem::offset_of!(swirl_client_config, host), 0);
    // caps after it (SWIRL-174).
    assert_eq!(
        std::mem::offset_of!(swirl_client_config, caps),
        std::mem::offset_of!(swirl_client_config, on_failure) + ptr
    );
}

/// SWIRL-174: a C caller announces `CAP_PTS_OFFSET` only when it opts in
/// (a zeroed config, as an older plugin has, announces none), and only the
/// known bits.
#[test]
fn c_clients_announce_only_the_caps_they_opt_into() {
    let r = ReliabilityConfig::plugin();
    assert_eq!(client_start::downlink_config(r, 0).caps, 0);
    assert_eq!(
        client_start::downlink_config(r, SWIRL_CAP_PTS_OFFSET).caps,
        feed_client::CAP_PTS_OFFSET
    );
    assert_eq!(
        client_start::downlink_config(r, 0xFF).caps,
        feed_client::CAP_PTS_OFFSET
    );
    assert_eq!(client_start::downlink_config(r, 0).reliability, r);
    // The Rust client's own default announces it.
    assert_eq!(DownlinkConfig::default().caps, feed_client::CAP_PTS_OFFSET);
}

#[test]
fn stats_layout_matches_the_header() {
    // 2 × u32 then 19 × u64, clock_maps last (swirl_core.h).
    assert_eq!(std::mem::size_of::<swirl_client_stats>(), 8 + 19 * 8);
    assert_eq!(std::mem::offset_of!(swirl_client_stats, datagrams_in), 8);
    assert_eq!(
        std::mem::offset_of!(swirl_client_stats, keyframe_requests),
        8 + 15 * 8
    );
    assert_eq!(
        std::mem::offset_of!(swirl_client_stats, clock_maps),
        8 + 18 * 8
    );
}

#[test]
fn frame_timing_layout_matches_the_header() {
    use std::mem::{offset_of, size_of};
    assert_eq!(size_of::<swirl_frame_timing>(), 32);
    assert_eq!(offset_of!(swirl_frame_timing, capture_age_us), 8);
    assert_eq!(offset_of!(swirl_frame_timing, sync_uncertainty_us), 16);
    assert_eq!(offset_of!(swirl_frame_timing, has_original_capture_ts), 24);
    assert_eq!(offset_of!(swirl_frame_timing, has_capture_age), 25);
    assert_eq!(offset_of!(swirl_frame_timing, pts_offset_us), 28);
}

thread_local! {
    static GOT: std::cell::RefCell<Vec<(u8, u64, usize, swirl_frame_timing)>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

extern "C" fn record_frame(
    _user: *mut c_void,
    slot: u8,
    _frame_type: c_int,
    capture_ts_us: u64,
    _data: *const u8,
    len: usize,
    timing: *const swirl_frame_timing,
) {
    // SAFETY: valid during the call (swirl_core.h).
    let t = unsafe { *timing };
    GOT.with(|g| g.borrow_mut().push((slot, capture_ts_us, len, t)));
}

#[test]
fn frame_callback_gets_the_timing() {
    let mut cb = CCallbacks {
        on_feed_state: None,
        on_frame: Some(record_frame),
        on_connection: None,
        on_failure: None,
        user: std::ptr::null_mut(),
        reporter: None,
    };
    let mut frame = Frame {
        pts_offset: 0,
        feed_id: 3,
        frame_seq: 0,
        capture_ts: 1_234,
        frame_type: feed_client::FrameType::Audio,
        priority: 0,
        data: vec![1, 2, 3],
    };
    cb.on_frame(&frame, &FrameTiming::default());
    cb.on_frame(
        &frame,
        &FrameTiming {
            original_capture_ts: Some(1 << 60),
            capture_age_us: Some(-5),
            sync_uncertainty_us: Some(150),
        },
    );
    cb.on_frame(
        &frame,
        &FrameTiming {
            original_capture_ts: Some(7),
            capture_age_us: None,
            sync_uncertainty_us: Some(150),
        },
    );
    let got = GOT.with(|g| g.borrow().clone());
    assert_eq!(got.len(), 3);
    assert!(got.iter().all(|g| (g.0, g.1, g.2) == (3, 1_234, 3)));
    assert_eq!(got[0].3, swirl_frame_timing::default(), "nothing known");
    assert_eq!(
        got[1].3,
        swirl_frame_timing {
            original_capture_ts_us: 1 << 60,
            capture_age_us: -5,
            sync_uncertainty_us: 150,
            has_original_capture_ts: 1,
            has_capture_age: 1,
            reserved: [0; 2],
            pts_offset_us: 0,
        },
        "negative ages are passed on"
    );
    assert_eq!(
        (got[2].3.has_original_capture_ts, got[2].3.has_capture_age),
        (1, 0)
    );
    assert_eq!(got[2].3.sync_uncertainty_us, 0, "only with an age");
    // SWIRL-174: a frame's pts_offset rides in the timing.
    frame.pts_offset = 66_667;
    cb.on_frame(&frame, &FrameTiming::default());
    let last = GOT.with(|g| g.borrow().last().copied().unwrap());
    assert_eq!(last.3.pts_offset_us, 66_667);
}

#[test]
fn client_start_rejects_bad_config() {
    // SAFETY: valid or NULL pointers throughout.
    unsafe {
        assert!(swirl_client_start(std::ptr::null()).is_null());
        let mut c = config(c"127.0.0.1", 9);
        c.latency_ms = 50;
        assert!(swirl_client_start(&c).is_null());
        c.latency_ms = 0;
        c.session_id = 0;
        assert!(swirl_client_start(&c).is_null());
        let mut c = config(c"127.0.0.1", 9);
        c.host = std::ptr::null();
        assert!(swirl_client_start(&c).is_null());
        assert!(swirl_client_start(&config(c"no-such-host.invalid", 9)).is_null());
        swirl_client_stop(std::ptr::null_mut());
        let mut st = swirl_client_stats::default();
        swirl_client_get_stats(std::ptr::null(), &mut st);
        assert_eq!(st, swirl_client_stats::default());
    }
}

#[test]
fn the_credentials_latency_wins_and_a_contradiction_is_refused() {
    let ms = |c: Option<u32>, m: u32| client_reliability(c, m).map(|r| r.latency_us / 1000);
    assert_eq!(ms(None, 0), Ok(300));
    assert_eq!(ms(None, 150), Ok(150));
    assert_eq!(ms(Some(150), 0), Ok(150));
    assert_eq!(ms(Some(150), 150), Ok(150));
    assert!(
        ms(Some(150), 300).is_err(),
        "config contradicts the credentials"
    );
    assert!(ms(None, 50).is_err());
    assert!(ms(None, 2001).is_err());
    assert_eq!(
        client_reliability(Some(150), 0).unwrap().profile,
        protocol::reliability::Profile::Plugin
    );
}

#[test]
fn client_start_from_file() {
    let dir = std::env::temp_dir().join(format!("swl-ffi-devconn-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("dev-connection.json");
    let closed = UdpSocket::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    std::fs::write(
        &file,
        format!(
            r#"{{"ingest":"127.0.0.1:{}","session_id":"5726000000000f02","secret":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"}}"#,
            closed.port()
        ),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    let path = std::ffi::CString::new(file.to_str().unwrap()).unwrap();
    let missing = std::ffi::CString::new(dir.join("nope.json").to_str().unwrap()).unwrap();
    let base = config(c"ignored", 0);
    // SAFETY: valid or NULL pointers; the client is stopped once.
    unsafe {
        assert!(swirl_client_start_from_file(std::ptr::null(), &base).is_null());
        assert!(swirl_client_start_from_file(path.as_ptr(), std::ptr::null()).is_null());
        assert!(swirl_client_start_from_file(missing.as_ptr(), &base).is_null());
        let c = swirl_client_start_from_file(path.as_ptr(), &base);
        assert!(!c.is_null());
        std::thread::sleep(std::time::Duration::from_millis(50));
        let mut st = swirl_client_stats::default();
        swirl_client_get_stats(c, &mut st);
        assert_eq!(st.heartbeats, 1);
        swirl_client_stop(c);
    }
    // The file's latency_ms (SWIRL-133): used; base may only agree.
    std::fs::write(
        &file,
        format!(
            r#"{{"ingest":"127.0.0.1:{}","session_id":"5726000000000f03","secret":"EBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8","latency_ms":150}}"#,
            closed.port()
        ),
    )
    .unwrap();
    let mut contradicting = config(c"ignored", 0);
    contradicting.latency_ms = 300;
    // SAFETY: as above.
    unsafe {
        assert!(swirl_client_start_from_file(path.as_ptr(), &contradicting).is_null());
        let c = swirl_client_start_from_file(path.as_ptr(), &base);
        assert!(!c.is_null(), "a refused start does not use the credentials");
        swirl_client_stop(c);
    }
    std::fs::write(&file, "{\"ingest\":\"127.0.0.1\"}").unwrap();
    // SAFETY: as above.
    unsafe {
        assert!(swirl_client_start_from_file(path.as_ptr(), &base).is_null());
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn client_subscriptions_are_validated() {
    let closed = UdpSocket::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    // SAFETY: valid pointers; the client is stopped once.
    unsafe {
        let client = swirl_client_start(&config(c"127.0.0.1", closed.port()));
        assert!(!client.is_null());
        let sub = |slot, key: &CStr| swirl_subscription {
            slot,
            key: key.as_ptr(),
        };
        let ok = [sub(4, c"out-1"), sub(1, c"out-2")];
        assert_eq!(
            swirl_client_set_subscriptions(client, ok.as_ptr(), 2),
            SWIRL_OK
        );
        let dup = [sub(1, c"a"), sub(1, c"b")];
        assert_eq!(
            swirl_client_set_subscriptions(client, dup.as_ptr(), 2),
            SWIRL_ERR_INVALID
        );
        let bad = [sub(0, c"has space")];
        assert_eq!(
            swirl_client_set_subscriptions(client, bad.as_ptr(), 1),
            SWIRL_ERR_INVALID
        );
        let empty = [sub(0, c"")];
        assert_eq!(
            swirl_client_set_subscriptions(client, empty.as_ptr(), 1),
            SWIRL_ERR_INVALID
        );
        let null_key = [swirl_subscription {
            slot: 0,
            key: std::ptr::null(),
        }];
        assert_eq!(
            swirl_client_set_subscriptions(client, null_key.as_ptr(), 1),
            SWIRL_ERR_ARGUMENT
        );
        assert_eq!(
            swirl_client_set_subscriptions(client, std::ptr::null(), 1),
            SWIRL_ERR_ARGUMENT
        );
        assert_eq!(
            swirl_client_set_subscriptions(client, ok.as_ptr(), 65),
            SWIRL_ERR_ARGUMENT
        );
        assert_eq!(
            swirl_client_set_subscriptions(client, std::ptr::null(), 0),
            SWIRL_OK,
            "the empty set"
        );
        assert_eq!(
            swirl_client_set_subscriptions(std::ptr::null_mut(), ok.as_ptr(), 2),
            SWIRL_ERR_ARGUMENT
        );
        std::thread::sleep(std::time::Duration::from_millis(50));
        let mut st = swirl_client_stats::default();
        swirl_client_get_stats(client, &mut st);
        assert_eq!(st.run, 0, "running");
        assert_eq!(st.heartbeats, 1);
        assert!(st.subscribe_parts_sent >= 1);
        // Not live (nothing answers): accepted, but nothing is sent.
        assert_eq!(swirl_client_request_keyframe(client, 4), SWIRL_OK);
        assert_eq!(
            swirl_client_request_keyframe(std::ptr::null_mut(), 4),
            SWIRL_ERR_ARGUMENT
        );
        std::thread::sleep(std::time::Duration::from_millis(50));
        swirl_client_get_stats(client, &mut st);
        assert_eq!(st.keyframe_requests, 0);
        // A client whose thread has stopped.
        (*client).client.stop();
        assert_eq!(swirl_client_request_keyframe(client, 4), SWIRL_ERR_STOPPED);
        swirl_client_stop(client);
    }
}
