use super::*;

#[test]
fn session_id_roundtrip_and_rejects() {
    let id = id();
    assert_eq!(id.get(), 0x9f3c_2a71_e04b_5d18);
    assert_eq!(id.to_string(), ID);
    assert_eq!(SessionId::new(1).unwrap().to_string(), "0000000000000001");
    for bad in [
        "",
        "9f3c2a71e04b5d1",
        "9f3c2a71e04b5d188",
        "9F3C2A71E04B5D18",
        "0000000000000000",
        "+f3c2a71e04b5d18",
        "9f3c2a71e04b5d1g",
    ] {
        assert!(
            bad.parse::<SessionId>().is_err(),
            "{bad:?} should be rejected"
        );
    }
}

#[tokio::test]
async fn ok_is_parsed_and_key_sent_as_bearer() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(format!("/api/ingest-nodes/live-sessions/{ID}")))
        .and(header("Authorization", format!("Bearer {KEY}").as_str()))
        .respond_with(ResponseTemplate::new(200).set_body_json(valid_body()))
        .expect(1)
        .mount(&server)
        .await;

    let session = client(&server)
        .lookup(id())
        .await
        .unwrap()
        .expect("session");
    assert_eq!(session.id, id());
    assert_eq!(session.secret.expose_secret(), &secret_bytes());
    assert_eq!(session.protocol_version, 1);
    assert_eq!(session.user_id, "4b1d7c2e-0000-4000-8000-000000000001");
    assert_eq!(
        session.stream_key_id,
        "4b1d7c2e-0000-4000-8000-000000000002"
    );
    assert_eq!(*session.output_keys, ["out-1", "out-2"]);
    assert_eq!(
        session.created_at,
        Some(OffsetDateTime::parse("2026-11-20T09:59:58.123Z", &Rfc3339).unwrap())
    );
    // 2999 is more than 24 h ahead: clamped to the lookup time + 24 h.
    let left = session.expires_at - OffsetDateTime::now_utc();
    assert!(
        left <= MAX_SESSION_LIFETIME && left > MAX_SESSION_LIFETIME - Duration::from_secs(60),
        "{left}"
    );
    assert_eq!(session.latency_ms, Some(4000));

    // The key never shows up in the URL.
    let requests = server.received_requests().await.unwrap();
    assert_eq!(requests.len(), 1);
    assert!(!requests[0].url.as_str().contains(KEY));
}

#[tokio::test]
async fn base_url_with_path_and_trailing_slash() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(format!("/prefix/api/ingest-nodes/live-sessions/{ID}")))
        .respond_with(ResponseTemplate::new(200).set_body_json(valid_body()))
        .expect(1)
        .mount(&server)
        .await;
    let base = format!("{}/prefix/", server.uri());
    let c = SessionClient::from_lookup(vars(Some(&base), Some(KEY))).unwrap();
    assert!(c.lookup(id()).await.unwrap().is_some());
}

#[tokio::test]
async fn not_found_is_none() {
    let server = serve(404, Some(revoked_body())).await;
    assert!(client(&server).lookup(id()).await.unwrap().is_none());
}

/// Only rest-api's own 404 (`revoked: true`) says that a session is over;
/// a proxy's or a missing route's is an error, as any other bad answer.
#[tokio::test]
async fn a_404_without_revoked_is_an_error() {
    for r in foreign_404s() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(r)
            .mount(&server)
            .await;
        let c = client(&server);
        for e in [
            c.lookup(id()).await.map(drop),
            c.lookup_plugin(id()).await.map(drop),
        ] {
            assert!(
                matches!(e, Err(LookupError::UnexpectedStatus(StatusCode::NOT_FOUND))),
                "{e:?}"
            );
        }
    }
}

#[tokio::test]
async fn rate_limited_with_retry_after() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(429).insert_header("Retry-After", "17"))
        .mount(&server)
        .await;
    match client(&server).lookup(id()).await {
        Err(LookupError::RateLimited { retry_after }) => {
            assert_eq!(retry_after, Some(Duration::from_secs(17)));
        }
        other => panic!("expected RateLimited, got {other:?}"),
    }
}

#[tokio::test]
async fn unauthorized_and_other_statuses() {
    let server = serve(401, Some(json!({ "error": "nope" }))).await;
    assert!(matches!(
        client(&server).lookup(id()).await,
        Err(LookupError::Unauthorized(StatusCode::UNAUTHORIZED))
    ));
    let server = serve(500, None).await;
    assert!(matches!(
        client(&server).lookup(id()).await,
        Err(LookupError::UnexpectedStatus(
            StatusCode::INTERNAL_SERVER_ERROR
        ))
    ));
}

#[tokio::test]
async fn bad_secrets_are_rejected_without_echo() {
    let short = URL_SAFE_NO_PAD.encode([7u8; 31]);
    let long = URL_SAFE_NO_PAD.encode([7u8; 33]);
    let padded = base64::engine::general_purpose::URL_SAFE.encode(secret_bytes());
    let std_alphabet = "+/".repeat(21) + "A"; // 43 chars, not URL-safe
    let cases = [
        (short.as_str(), SecretFormatError::WrongLength),
        (long.as_str(), SecretFormatError::WrongLength),
        (padded.as_str(), SecretFormatError::WrongLength),
        (std_alphabet.as_str(), SecretFormatError::InvalidBase64),
        (
            "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!",
            SecretFormatError::InvalidBase64,
        ),
    ];
    for (secret, want) in cases {
        let server = serve(200, Some(body(secret, ID, "2999-01-01T00:00:00Z"))).await;
        let err = client(&server).lookup(id()).await.unwrap_err();
        match &err {
            LookupError::InvalidSecret(got) => assert_eq!(*got, want, "secret {secret:?}"),
            other => panic!("expected InvalidSecret, got {other:?}"),
        }
        assert!(!err.to_string().contains(secret));
        assert!(!format!("{err:?}").contains(secret));
    }
}

#[tokio::test]
async fn non_string_secret_is_invalid_body() {
    let mut b = valid_body();
    b["session_secret"] = json!(12345);
    let server = serve(200, Some(b)).await;
    assert!(matches!(
        client(&server).lookup(id()).await,
        Err(LookupError::InvalidBody(_))
    ));
}

#[tokio::test]
async fn mismatched_session_id_is_rejected() {
    let server = serve(
        200,
        Some(body(
            &secret_b64(),
            "0123456789abcdef",
            "2999-01-01T00:00:00Z",
        )),
    )
    .await;
    assert!(matches!(
        client(&server).lookup(id()).await,
        Err(LookupError::SessionIdMismatch)
    ));
    let server = serve(
        200,
        Some(body(&secret_b64(), "not-hex", "2999-01-01T00:00:00Z")),
    )
    .await;
    assert!(matches!(
        client(&server).lookup(id()).await,
        Err(LookupError::InvalidSessionId)
    ));
}

#[tokio::test]
async fn expired_and_bad_expiry_are_errors() {
    let server = serve(
        200,
        Some(body(&secret_b64(), ID, "2000-01-01T00:00:00.000Z")),
    )
    .await;
    assert!(matches!(
        client(&server).lookup(id()).await,
        Err(LookupError::Expired)
    ));
    let server = serve(200, Some(body(&secret_b64(), ID, "tomorrow"))).await;
    assert!(matches!(
        client(&server).lookup(id()).await,
        Err(LookupError::InvalidExpiry)
    ));
}

#[test]
fn created_at_missing_null_or_invalid() {
    let parse = |b: &serde_json::Value| {
        parse_session(
            &serde_json::to_vec(b).unwrap(),
            id(),
            OffsetDateTime::now_utc(),
        )
    };
    // An older rest-api: no field. Parsed as None; the key ring refuses.
    let mut b = valid_body();
    b.as_object_mut().unwrap().remove("created_at");
    assert_eq!(parse(&b).unwrap().created_at, None);
    b["created_at"] = json!(null);
    assert_eq!(parse(&b).unwrap().created_at, None);
    // Postgres text with microseconds and an offset.
    b["created_at"] = json!("2026-11-20T09:59:58.123456+00:00");
    assert_eq!(
        parse(&b).unwrap().created_at.unwrap().unix_timestamp(),
        OffsetDateTime::parse("2026-11-20T09:59:58Z", &Rfc3339)
            .unwrap()
            .unix_timestamp()
    );
    for bad in [json!("yesterday"), json!(12345)] {
        b["created_at"] = bad;
        assert!(matches!(
            parse(&b),
            Err(LookupError::InvalidCreatedAt | LookupError::InvalidBody(_))
        ));
    }
}

#[test]
fn latency_ms_missing_null_or_invalid() {
    let parse = |b: &serde_json::Value| {
        parse_session(
            &serde_json::to_vec(b).unwrap(),
            id(),
            OffsetDateTime::now_utc(),
        )
    };
    // An older rest-api: no field. The server falls back to
    // SWL_LATENCY_MS.
    let mut b = valid_body();
    b.as_object_mut().unwrap().remove("latency_ms");
    assert_eq!(parse(&b).unwrap().latency_ms, None);
    b["latency_ms"] = json!(null);
    assert_eq!(parse(&b).unwrap().latency_ms, None);
    // Out of range parses; the server refuses the session.
    b["latency_ms"] = json!(9000);
    assert_eq!(parse(&b).unwrap().latency_ms, Some(9000));
    for bad in [json!("2000"), json!(-1), json!(2000.5)] {
        b["latency_ms"] = bad;
        assert!(matches!(parse(&b), Err(LookupError::InvalidBody(_))));
    }
}

/// SWIRL-375: absent (fixed delay) or a whole number; the server checks
/// the range.
#[test]
fn latency_max_ms_missing_or_present() {
    let parse = |b: &serde_json::Value| {
        parse_session(
            &serde_json::to_vec(b).unwrap(),
            id(),
            OffsetDateTime::now_utc(),
        )
    };
    let mut b = valid_body();
    assert_eq!(parse(&b).unwrap().latency_max_ms, None);
    b["latency_max_ms"] = json!(10_000);
    assert_eq!(parse(&b).unwrap().latency_max_ms, Some(10_000));
    b["latency_max_ms"] = json!("10000");
    assert!(matches!(parse(&b), Err(LookupError::InvalidBody(_))));
}

#[test]
fn max_bitrate_kbps_missing_null_or_invalid() {
    let parse = |b: &serde_json::Value| {
        parse_session(
            &serde_json::to_vec(b).unwrap(),
            id(),
            OffsetDateTime::now_utc(),
        )
        .unwrap()
        .max_bitrate_kbps
    };
    // rest-api does not send it yet.
    let mut b = valid_body();
    assert_eq!(parse(&b), MaxBitrate::Absent);
    b["max_bitrate_kbps"] = json!(null);
    assert_eq!(parse(&b), MaxBitrate::Absent);
    b["max_bitrate_kbps"] = json!(8000);
    assert_eq!(parse(&b), MaxBitrate::Kbps(8000));
    // Out of range parses; the server falls back to the env default.
    b["max_bitrate_kbps"] = json!(0);
    assert_eq!(parse(&b), MaxBitrate::Kbps(0));
    // A bad value never fails the lookup.
    for bad in [
        json!("8000"),
        json!(-1),
        json!(2000.5),
        json!(5_000_000_000u64),
        json!({}),
    ] {
        b["max_bitrate_kbps"] = bad;
        assert_eq!(parse(&b), MaxBitrate::Invalid);
    }
}

#[test]
fn outage_thresholds_from_the_lookup() {
    use crate::outage::OutageThresholds;
    let parse = |b: &serde_json::Value| {
        parse_session(
            &serde_json::to_vec(b).unwrap(),
            id(),
            OffsetDateTime::now_utc(),
        )
        .unwrap()
        .outage
    };
    let ms = Duration::from_millis;
    let mut b = valid_body();
    assert_eq!(parse(&b), OutageThresholds::default(), "absent");
    b["outage_degraded_ms"] = json!(800);
    b["outage_down_ms"] = json!(5000);
    b["outage_back_ms"] = json!(0);
    assert_eq!(
        parse(&b),
        OutageThresholds {
            degraded_after: ms(800),
            down_after: ms(5000),
            back_after: Duration::ZERO,
        }
    );
    b["outage_back_ms"] = json!(null);
    assert_eq!(parse(&b).back_after, ms(2000), "null is absent");
    // Out of range or not a whole number: all three default, the lookup
    // still succeeds.
    for (field, bad) in [
        ("outage_degraded_ms", json!(50)),
        ("outage_down_ms", json!(700)),
        ("outage_down_ms", json!(60_001)),
        ("outage_back_ms", json!(-1)),
        ("outage_back_ms", json!("2000")),
        ("outage_degraded_ms", json!(1.5)),
    ] {
        let mut b = b.clone();
        b[field] = bad.clone();
        assert_eq!(parse(&b), OutageThresholds::default(), "{field} {bad}");
    }
}

#[test]
fn expiry_more_than_a_day_ahead_is_clamped() {
    let now = OffsetDateTime::parse("2026-11-23T12:00:00Z", &Rfc3339).unwrap();
    let at = |t: OffsetDateTime| {
        let b = body(&secret_b64(), ID, &t.format(&Rfc3339).unwrap());
        parse_session(&serde_json::to_vec(&b).unwrap(), id(), now)
            .unwrap()
            .expires_at
    };
    let day = now + MAX_SESSION_LIFETIME;
    let clamped = |t: OffsetDateTime| {
        let b = body(&secret_b64(), ID, &t.format(&Rfc3339).unwrap());
        parse_session(&serde_json::to_vec(&b).unwrap(), id(), now)
            .unwrap()
            .expires_at_clamped
    };
    // Within 24 h, and exactly 24 h: unchanged.
    assert_eq!(
        at(now + Duration::from_secs(3600)),
        now + Duration::from_secs(3600)
    );
    assert!(!clamped(now + Duration::from_secs(3600)));
    assert!(!clamped(day));
    assert!(clamped(day + Duration::from_secs(1)));
    assert_eq!(at(day), day);
    // Further: clamped to now + 24 h.
    assert_eq!(at(day + Duration::from_secs(1)), day);
    assert_eq!(at(now + Duration::from_secs(400 * 86_400)), day);
}

#[test]
fn expiry_boundary() {
    let b = serde_json::to_vec(&body(&secret_b64(), ID, "2026-11-21T11:00:00Z")).unwrap();
    let at = OffsetDateTime::parse("2026-11-21T11:00:00Z", &Rfc3339).unwrap();
    assert!(matches!(
        parse_session(&b, id(), at),
        Err(LookupError::Expired)
    ));
    assert!(parse_session(&b, id(), at - Duration::from_secs(1)).is_ok());
}

#[tokio::test]
async fn oversized_body_is_rejected() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![b' '; MAX_BODY_BYTES + 1]))
        .mount(&server)
        .await;
    assert!(matches!(
        client(&server).lookup(id()).await,
        Err(LookupError::BodyTooLarge)
    ));
}

#[test]
fn debug_redacts_secret_and_output_keys() {
    let b = serde_json::to_vec(&valid_body()).unwrap();
    let session = parse_session(&b, id(), OffsetDateTime::now_utc()).unwrap();
    let dbg = format!("{session:?}");
    let alt = format!("{session:#?}");
    for s in [&dbg, &alt] {
        assert!(s.contains("REDACTED"));
        assert!(!s.contains(&secret_b64()));
        assert!(!s.contains("1, 2, 3"));
        assert!(!s.contains("0x"));
        assert!(!s.contains("out-1"));
        assert!(s.contains(ID));
    }
}

#[test]
fn client_debug_hides_key() {
    let c = SessionClient::from_lookup(vars(Some("http://localhost:8080"), Some(KEY))).unwrap();
    let dbg = format!("{c:?}");
    assert!(!dbg.contains(KEY));
    assert!(dbg.contains("REDACTED"));
}

#[test]
fn config_errors_name_the_variable_not_the_value() {
    let url_value = "http://secret-host-value.example:8080";
    let key_value = "super secret key";

    let err = SessionClient::from_lookup(vars(Some(url_value), None)).unwrap_err();
    assert!(matches!(
        err,
        ConfigError::Missing {
            var: ENV_NODE_API_KEY
        }
    ));
    assert!(err.to_string().contains(ENV_NODE_API_KEY));
    assert!(!err.to_string().contains(url_value));

    let err = SessionClient::from_lookup(vars(None, Some(KEY))).unwrap_err();
    assert!(err.to_string().contains(ENV_REST_API_URL));
    assert!(!err.to_string().contains(KEY));

    let err = SessionClient::from_lookup(vars(Some(url_value), Some(key_value))).unwrap_err();
    let msg = format!("{err} {err:?}");
    assert!(msg.contains(ENV_NODE_API_KEY));
    assert!(!msg.contains(key_value));
    assert!(!msg.contains(url_value));

    let err = SessionClient::from_lookup(vars(Some(url_value), Some("  \n"))).unwrap_err();
    assert!(err.to_string().contains(ENV_NODE_API_KEY));

    for bad_url in [
        "localhost:8080",
        "ftp://secret-host-value.example",
        "http://user:pw-secret@secret-host-value.example",
        "http://secret-host-value.example/?token=abc",
        "not a url at all",
    ] {
        let err = SessionClient::from_lookup(vars(Some(bad_url), Some(KEY))).unwrap_err();
        let msg = format!("{err} {err:?}");
        assert!(msg.contains(ENV_REST_API_URL), "{bad_url}: {msg}");
        assert!(!msg.contains("secret-host-value"), "{bad_url}: {msg}");
        assert!(!msg.contains("pw-secret"), "{bad_url}: {msg}");
        assert!(!msg.contains(KEY));
    }

    let err =
        SessionClient::from_lookup(|_| Err(VarError::NotUnicode("x-secret".into()))).unwrap_err();
    let msg = format!("{err} {err:?}");
    assert!(msg.contains("UTF-8"));
    assert!(!msg.contains("x-secret"));
}

/// SWIRL-266: the phone lookup of an answer whose `output_keys` has the
/// wrong type (a string holding a key, not a list). serde_json's own
/// message quotes that string; the error keeps only the place, so no
/// text built from it carries the key.
#[tokio::test]
async fn lookup_keeps_a_wrongly_typed_output_key_out_of_every_text() {
    const FAKE_KEY: &str = "fake-out-key-do-not-log-3d9c";
    let mut b = valid_body();
    b["output_keys"] = json!(FAKE_KEY);
    // What must stay out: serde_json quotes the value.
    let quoted = serde_json::from_value::<Vec<String>>(b["output_keys"].clone())
        .unwrap_err()
        .to_string();
    assert!(quoted.contains(FAKE_KEY), "{quoted}");
    let server = serve(200, Some(b)).await;
    let e = client(&server).lookup(id()).await.unwrap_err();
    assert!(matches!(e, LookupError::InvalidBody(_)), "{e}");
    assert!(std::error::Error::source(&e).is_none());
    let log = e.log_text();
    assert!(
        log.starts_with("session response is not valid JSON for the contract (line 1, column "),
        "{log}"
    );
    for t in [
        log,
        e.to_string(),
        crate::error_chain(&e),
        format!("{e:?}"),
        format!("{e:#?}"),
    ] {
        assert!(!t.contains(FAKE_KEY), "{t}");
        assert!(!t.contains("invalid type"), "{t}");
    }
}
