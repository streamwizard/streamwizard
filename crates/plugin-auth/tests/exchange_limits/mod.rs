// SPDX-License-Identifier: MIT
use super::*;

// ---- limits and rules ----------------------------------------------------

#[test]
fn oversized_answers_are_refused() {
    let big = format!("{}{}", session_json(|_| {}), " ".repeat(MAX_ANSWER_BYTES));
    // With Content-Length.
    assert_eq!(
        create_with(json(201, &big)).unwrap_err(),
        Error::AnswerTooLarge
    );
    // Without Content-Length: read until the limit + 1, then refused.
    assert_eq!(
        create_with(response_until_close(201, big.as_bytes())).unwrap_err(),
        Error::AnswerTooLarge
    );
    // Exactly the limit is fine, with and without Content-Length.
    let s = session_json(|_| {});
    let exact = format!("{s}{}", " ".repeat(MAX_ANSWER_BYTES - s.len()));
    assert_eq!(exact.len(), MAX_ANSWER_BYTES);
    assert_eq!(create_with(json(201, &exact)).unwrap().session_id, 0xa1);
    assert_eq!(
        create_with(response_until_close(201, exact.as_bytes()))
            .unwrap()
            .session_id,
        0xa1
    );
}

#[test]
fn redirects_are_not_followed() {
    let target = TcpListener::bind("127.0.0.1:0").unwrap();
    target.set_nonblocking(true).unwrap();
    let location = format!(
        "http://{}/api/obs-plugin/sessions",
        target.local_addr().unwrap()
    );
    for status in [301, 302, 303, 307, 308] {
        let m = Mock::once(response(status, &[("Location", &location)], b""));
        assert_eq!(
            client(&m.url()).0.create_session().unwrap_err(),
            Error::UnexpectedStatus(status)
        );
        m.request();
    }
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(
        target.accept().map(|_| ()).unwrap_err().kind(),
        ErrorKind::WouldBlock,
        "the redirect target saw a connection"
    );
}

#[test]
fn https_is_required_for_a_non_loopback_host() {
    let warnings = Arc::new(Mutex::new(Vec::<&'static str>::new()));
    let hook = {
        let w = warnings.clone();
        Arc::new(move |m: &'static str| w.lock().unwrap().push(m))
    };
    // 192.0.2.1 is TEST-NET-1: refused at construction, no connection.
    for url in [
        "http://192.0.2.1",
        "http://192.0.2.1:7100/rest",
        "http://localhost:7100",
    ] {
        let cfg = Config::new(Some(url), false, None).with_warn_hook(hook.clone());
        assert_eq!(
            Client::with_token_source(cfg, Arc::new(Fixed::default())).unwrap_err(),
            Error::InsecureUrl,
            "{url}"
        );
    }
    assert!(warnings.lock().unwrap().is_empty());

    // Allowed with the flag (never called here: no network), with a warning.
    let cfg = Config::new(Some("http://192.0.2.1"), true, None).with_warn_hook(hook.clone());
    Client::with_token_source(cfg, Arc::new(Fixed::default())).unwrap();
    {
        let w = warnings.lock().unwrap();
        assert_eq!(w.len(), 1);
        assert!(w[0].contains("SWL_PLUGIN_ALLOW_HTTP"));
    }

    // Loopback http and https need no flag and give no warning.
    for url in [
        "http://127.0.0.1:7100",
        "http://[::1]:7100",
        "https://api.example",
    ] {
        let cfg = Config::new(Some(url), false, None).with_warn_hook(hook.clone());
        Client::with_token_source(cfg, Arc::new(Fixed::default())).unwrap();
    }
    assert_eq!(warnings.lock().unwrap().len(), 1);

    // Userinfo, query and fragment are refused; no URL is no client.
    for url in [
        "https://u:p@api.example",
        "https://api.example/?x=1",
        "https://api.example/#x",
    ] {
        let cfg = Config::new(Some(url), true, None);
        assert_eq!(
            Client::with_token_source(cfg, Arc::new(Fixed::default())).unwrap_err(),
            Error::BadUrl
        );
    }
    assert_eq!(
        Client::with_token_source(Config::new(None, false, None), Arc::new(Fixed::default()))
            .unwrap_err(),
        Error::NotConfigured("SWL_API_URL")
    );
}

#[test]
fn bad_answers() {
    let cases: Vec<(String, &str)> = vec![
        (
            session_json(|v| v["session_id"] = "00000000000000A1".into()),
            "session_id",
        ),
        (
            session_json(|v| v["session_id"] = "0000000000000000".into()),
            "session_id",
        ),
        (
            session_json(|v| v["session_id"] = "a1".into()),
            "session_id",
        ),
        (session_json(|v| v["session_id"] = 161.into()), "json"),
        (
            session_json(|v| v["session_secret"] = "c2VjcmV0".into()),
            "session_secret",
        ),
        (
            session_json(|v| v["session_secret"] = SECRET[..42].into()),
            "session_secret",
        ),
        (
            session_json(|v| v["session_secret"] = format!("{SECRET}A").into()),
            "session_secret",
        ),
        (session_json(|v| v["latency_ms"] = 99.into()), "latency_ms"),
        (
            session_json(|v| v["latency_ms"] = 2001.into()),
            "latency_ms",
        ),
        (
            session_json(|v| v["ingest"] = serde_json::json!([])),
            "ingest",
        ),
        (
            session_json(|v| {
                v["ingest"] =
                    serde_json::Value::Array(vec![serde_json::json!({"host": "h", "port": 1}); 9])
            }),
            "ingest",
        ),
        (
            session_json(|v| v["ingest"] = serde_json::json!([{"host": "", "port": 1}])),
            "ingest.host",
        ),
        (
            session_json(|v| {
                v["ingest"] = serde_json::json!([{"host": "h".repeat(254), "port": 1}])
            }),
            "ingest.host",
        ),
        (
            session_json(|v| v["ingest"] = serde_json::json!([{"host": "h", "port": 0}])),
            "ingest.port",
        ),
        (
            session_json(|v| v["ingest"] = serde_json::json!([{"host": "h"}])),
            "ingest.port",
        ),
        (session_json(|v| v["expires_in"] = 0.into()), "expires_in"),
        (
            session_json(|v| v["expires_in"] = 86_401.into()),
            "expires_in",
        ),
        (
            session_json(|v| v["expires_at"] = "x".repeat(65).into()),
            "expires_at",
        ),
        (
            session_json(|v| v["instance"]["name"] = "n".repeat(257).into()),
            "instance.name",
        ),
        (
            session_json(|v| v["account"]["display_name"] = "a\u{7}b".into()),
            "account.display_name",
        ),
        (
            session_json(|v| v["instance"]["id"] = "".into()),
            "instance.id",
        ),
        (
            session_json(|v| {
                v.as_object_mut().unwrap().remove("protocol_version");
            }),
            "protocol_version",
        ),
        (
            session_json(|v| {
                v.as_object_mut().unwrap().remove("session_secret");
            }),
            "session_secret",
        ),
        (
            session_json(|v| v["account"] = serde_json::Value::Null),
            "account",
        ),
        ("[]".into(), "json"),
        ("".into(), "json"),
        (format!("{} x", session_json(|_| {})), "json"),
    ];
    for (body, field) in cases {
        assert_eq!(
            create_with(json(201, &body)).unwrap_err(),
            Error::BadAnswer(field),
            "{body}"
        );
    }
    // The upper bounds themselves are fine.
    let s = create_with(json(
        201,
        &session_json(|v| {
            v["latency_ms"] = 2000.into();
            v["ingest"] =
                serde_json::Value::Array(vec![serde_json::json!({"host": "h", "port": 65535}); 8]);
        }),
    ))
    .unwrap();
    assert_eq!((s.latency_ms, s.ingest.len()), (2000, 8));
    let s = create_with(json(201, &session_json(|v| v["latency_ms"] = 100.into()))).unwrap();
    assert_eq!(s.latency_ms, 100);
}
