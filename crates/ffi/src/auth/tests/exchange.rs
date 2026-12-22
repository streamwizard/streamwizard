// SPDX-License-Identifier: MIT

use super::*;

#[test]
fn retry_in_is_rounded_up_to_ms() {
    let st = |ns| Status {
        state: State::Error,
        failure: plugin_auth::Failure::Transport,
        http_status: 0,
        retry_in: Duration::from_nanos(ns),
    };
    let ms = |ns| swirl_auth_status::from(st(ns)).retry_in_ms;
    assert_eq!(ms(0), 0);
    assert_eq!(ms(1), 1, "not yet passed is not 0");
    assert_eq!(ms(1_000_000), 1);
    assert_eq!(ms(1_000_001), 2);
    assert_eq!(ms(u64::MAX), u32::MAX);
    let c = swirl_auth_status::from(Status {
        state: State::Forbidden,
        http_status: 403,
        ..st(0)
    });
    assert_eq!((c.state, c.http_status), (SWIRL_AUTH_FORBIDDEN, 403));
}

/// A one-reply-per-connection HTTP server on 127.0.0.1:0; records the
/// request lines.
struct Api {
    url: String,
    seen: std::sync::mpsc::Receiver<String>,
}

fn api(replies: Vec<Vec<u8>>) -> Api {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let (tx, seen) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for reply in replies {
            let Ok((mut s, _)) = listener.accept() else {
                return;
            };
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut head = Vec::new();
            let mut buf = [0u8; 1024];
            while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                match s.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => head.extend_from_slice(&buf[..n]),
                }
            }
            let line = String::from_utf8_lossy(&head)
                .lines()
                .next()
                .unwrap_or("")
                .to_owned();
            let _ = tx.send(line);
            let _ = s.write_all(&reply);
            let _ = s.shutdown(std::net::Shutdown::Write);
            while matches!(s.read(&mut buf), Ok(n) if n > 0) {}
        }
    });
    Api { url, seen }
}

fn reply(status: u16, body: &str) -> Vec<u8> {
    format!(
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\
         Connection: close\r\n\r\n{body}",
        body.len()
    )
    .into_bytes()
}

fn session(id: u64, secret: &str, protocol: u32, port: u16) -> Vec<u8> {
    reply(
        201,
        &format!(
            r#"{{"session_id":"{id:016x}","session_secret":"{secret}","protocol_version":{protocol},"ingest":[{{"host":"127.0.0.1","port":{port}}}],"expires_at":"2026-11-28T10:00:00.000Z","expires_in":86400,"latency_ms":250,"instance":{{"id":"i-1","name":"Cloud OBS"}},"account":{{"display_name":""}}}}"#
        ),
    )
}

fn state() -> swirl_auth_status {
    let mut st = swirl_auth_status::default();
    // SAFETY: a valid, writable struct.
    unsafe { swirl_auth_get_status(&mut st) };
    st
}

fn wait_state(want: c_int) {
    let end = Instant::now() + Duration::from_secs(5);
    while state().state != want {
        assert!(
            Instant::now() < end,
            "waiting for {want}, have {:?}",
            state()
        );
        std::thread::sleep(Duration::from_millis(1));
    }
}

/// The feed list through `swirl_feeds_list`'s callback.
fn feeds() -> (swirl_feeds_status, Vec<(String, String)>) {
    unsafe extern "C" fn add(user: *mut c_void, id: *const c_char, name: *const c_char) {
        // SAFETY: `user` is the Vec below; the strings are valid C strings.
        unsafe {
            let v = &mut *user.cast::<Vec<(String, String)>>();
            let s = |p| CStr::from_ptr(p).to_str().unwrap().to_owned();
            v.push((s(id), s(name)));
        }
    }
    let mut v: Vec<(String, String)> = Vec::new();
    let mut st = swirl_feeds_status::default();
    // SAFETY: a writable status, a valid callback and its user.
    let n = unsafe { swirl_feeds_list(&mut st, Some(add), (&raw mut v).cast()) };
    assert_eq!(n as usize, v.len());
    (st, v)
}

fn base() -> swirl_client_config {
    swirl_client_config {
        host: std::ptr::null(),
        port: 0,
        session_id: 0,
        secret: [0; 32],
        latency_ms: 0,
        on_feed_state: None,
        on_frame: None,
        on_connection: None,
        user: std::ptr::null_mut::<c_void>(),
        on_failure: None,
        caps: 0,
    }
}

// The only test that uses the process-wide worker: the whole C flow.
#[test]
fn the_exchange_starts_clients_from_sessions() {
    // Before any start, and when not configured (read once).
    assert_eq!(state().state, SWIRL_AUTH_NOT_CONFIGURED);
    let mut reads = 0;
    let not = |reads: &mut i32| {
        *reads += 1;
        Config::new(None, false, None)
    };
    assert_eq!(
        start_with(|| not(&mut reads), Timing::default()),
        SWIRL_AUTH_NOT_CONFIGURED
    );
    assert_eq!(
        start_with(|| not(&mut reads), Timing::default()),
        SWIRL_AUTH_NOT_CONFIGURED
    );
    assert_eq!(reads, 1, "idempotent: the settings are read once");
    assert_eq!(swirl_auth_request(), SWIRL_AUTH_NOT_CONFIGURED);
    assert_eq!(swirl_feeds_request(0), SWIRL_FEEDS_NOT_CONFIGURED);
    assert_eq!(feeds().0.state, SWIRL_FEEDS_NOT_CONFIGURED);
    // SAFETY: a valid config.
    assert!(unsafe { swirl_client_start_from_session(&base()) }.is_null());
    swirl_auth_stop();

    // Configured, against a local rest-api.
    let dir = std::env::temp_dir().join(format!("swl-ffi-auth-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let token = dir.join("token");
    std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&token)
        .unwrap()
        .write_all(b"swlp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n")
        .unwrap();
    let udp = UdpSocket::bind("127.0.0.1:0").unwrap();
    let port = udp.local_addr().unwrap().port();
    let v = u32::from(protocol::PROTOCOL_VERSION);
    let a = 0x5726_0000_0000_2301;
    let b = 0x5726_0000_0000_2302;
    let c = 0x5726_0000_0000_2303;
    let api = api(vec![
        reply(
            200,
            r#"{"feeds":[{"id":"f-1","name":"Cam"},{"id":"f-2","name":"Bike"}]}"#,
        ),
        session(a, "cXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXE", v, port),
        session(
            b,
            "cnJycnJycnJycnJycnJycnJycnJycnJycnJycnJycnI",
            v + 98,
            port,
        ),
        session(c, "c3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3M", v, port),
        reply(204, ""),
    ]);
    let timing = Timing {
        churn_gap_first: Duration::from_millis(1),
        churn_gap_max: Duration::from_millis(1),
        ..Timing::default()
    };
    let config = || Config::new(Some(&api.url), false, Some(&token));
    assert_eq!(start_with(config, timing.clone()), SWIRL_AUTH_IDLE);
    assert_eq!(start_with(config, timing), SWIRL_AUTH_IDLE, "idempotent");
    assert_eq!(
        state(),
        swirl_auth_status {
            state: SWIRL_AUTH_IDLE,
            http_status: 0,
            retry_in_ms: 0
        }
    );
    // SAFETY: valid or NULL configs; each client is stopped once.
    unsafe {
        assert!(
            swirl_client_start_from_session(&base()).is_null(),
            "none ready"
        );
        assert!(swirl_client_start_from_session(std::ptr::null()).is_null());

        // The feed list (SWIRL-229), next to the session status.
        assert_eq!(feeds().0.state, SWIRL_FEEDS_NONE);
        assert_eq!(swirl_feeds_request(60_000), SWIRL_FEEDS_FETCHING);
        let end = Instant::now() + Duration::from_secs(5);
        while feeds().0.generation == 0 {
            assert!(Instant::now() < end);
            std::thread::sleep(Duration::from_millis(1));
        }
        let (st, list) = feeds();
        assert_eq!(
            st,
            swirl_feeds_status {
                state: SWIRL_FEEDS_READY,
                http_status: 0,
                generation: 1,
                count: 2
            }
        );
        assert_eq!(
            list,
            [("f-1".into(), "Cam".into()), ("f-2".into(), "Bike".into())]
        );
        let mut only = swirl_feeds_status::default();
        swirl_feeds_get_status(&mut only);
        assert_eq!(only, st);
        assert_eq!(swirl_feeds_request(60_000), SWIRL_FEEDS_READY, "fresh");
        assert_eq!(state().state, SWIRL_AUTH_IDLE);

        // A: a client starts from it.
        assert_eq!(swirl_auth_request(), SWIRL_AUTH_FETCHING);
        wait_state(SWIRL_AUTH_READY);
        let client = swirl_client_start_from_session(&base());
        assert!(!client.is_null());
        assert_eq!(state().state, SWIRL_AUTH_IDLE, "spent");
        // It sends to the session's ingest: a probe arrives.
        udp.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut buf = [0u8; 2048];
        assert!(udp.recv(&mut buf).unwrap() > 0);
        let mut st = swirl_client_stats::default();
        swirl_client_get_stats(client, &mut st);
        assert_eq!(st.run, 0);
        swirl_client_stop(client);
        assert!(swirl_client_start_from_session(&base()).is_null(), "once");

        // B: another protocol version: dropped, no client.
        wait_state(SWIRL_AUTH_IDLE);
        let end = Instant::now() + Duration::from_secs(5);
        while state().retry_in_ms > 0 {
            assert!(Instant::now() < end);
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(swirl_auth_request(), SWIRL_AUTH_FETCHING);
        wait_state(SWIRL_AUTH_READY);
        assert!(swirl_client_start_from_session(&base()).is_null());
        assert_eq!(state().state, SWIRL_AUTH_IDLE, "spent either way");

        // C: ready, never taken; stop ends it.
        while state().retry_in_ms > 0 {
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(swirl_auth_request(), SWIRL_AUTH_FETCHING);
        wait_state(SWIRL_AUTH_READY);
    }
    let t = Instant::now();
    swirl_auth_stop();
    assert!(t.elapsed() < Duration::from_millis(1600));
    assert_eq!(state().state, SWIRL_AUTH_NOT_CONFIGURED);
    assert_eq!(swirl_auth_request(), SWIRL_AUTH_NOT_CONFIGURED);
    let lines: Vec<String> = api.seen.try_iter().collect();
    assert_eq!(
        lines,
        [
            "GET /api/obs-plugin/feeds HTTP/1.1",
            "POST /api/obs-plugin/sessions HTTP/1.1",
            "POST /api/obs-plugin/sessions HTTP/1.1",
            "POST /api/obs-plugin/sessions HTTP/1.1",
            "POST /api/obs-plugin/sessions/5726000000002303/end HTTP/1.1",
        ]
    );
    let _ = std::fs::remove_dir_all(&dir);
}
