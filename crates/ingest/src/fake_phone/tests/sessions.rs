use super::*;

#[test]
fn issued_session_debug_redacts_secret() {
    let s = IssuedSession {
        id: SessionId::new(1).unwrap(),
        secret: SecretBox::new(Box::new([0x5a; 32])),
        protocol_version: 1,
        ingest: vec![("127.0.0.1".into(), 7000)],
        expires_at: OffsetDateTime::UNIX_EPOCH,
        expires_in: Duration::ZERO,
        answered: Instant::now(),
        latency_ms: Some(4000),
        latency_max_ms: None,
    };
    let dbg = format!("{s:?}");
    assert!(dbg.contains("REDACTED"));
    assert!(!dbg.contains("90, 90")); // 0x5a bytes
}

#[test]
fn issued_latency_from_the_response_or_the_fallback() {
    let body = |latency: Option<serde_json::Value>| {
        let mut v = serde_json::json!({
            "session_id": "9f3c2a71e04b5d18",
            "session_secret": "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
            "protocol_version": 1,
            "ingest": [{"host": "127.0.0.1", "port": 7000}],
            "expires_at": "2999-01-01T00:00:00Z",
        });
        if let Some(l) = latency {
            v["latency_ms"] = l;
        }
        serde_json::to_vec(&v).unwrap()
    };
    let parse_issued = |b: &[u8]| parse_issued(b, Instant::now(), OffsetDateTime::now_utc());
    let s = parse_issued(&body(Some(serde_json::json!(4000)))).unwrap();
    assert_eq!((s.latency_ms, s.latency_us()), (Some(4000), 4_000_000));
    let c = FakePhoneConfig::for_session("127.0.0.1:7000".parse().unwrap(), s, Vec::new());
    assert_eq!(c.reliability.latency_us, 4_000_000);
    // An older rest-api: the fallback.
    let s = parse_issued(&body(None)).unwrap();
    assert_eq!((s.latency_ms, s.latency_us()), (None, 2_000_000));
    let s = parse_issued(&body(Some(serde_json::Value::Null))).unwrap();
    assert_eq!(s.latency_us(), 2_000_000);
    // Out of range: refused, not clamped.
    for ms in [799, 10001] {
        assert!(matches!(
            parse_issued(&body(Some(serde_json::json!(ms)))),
            Err(CreateError::InvalidLatency(v)) if v == ms
        ));
    }
    assert!(matches!(
        parse_issued(&body(Some(serde_json::json!("4000")))),
        Err(CreateError::InvalidBody(_))
    ));
}

/// SWIRL-375: with `latency_max_ms` the sender runs at the max.
#[test]
fn issued_latency_max_sets_the_sender_budget() {
    let body = |max: u32| {
        serde_json::to_vec(&serde_json::json!({
            "session_id": "9f3c2a71e04b5d18",
            "session_secret": "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
            "protocol_version": 1,
            "ingest": [{"host": "127.0.0.1", "port": 7000}],
            "expires_at": "2999-01-01T00:00:00Z",
            "latency_ms": 2000,
            "latency_max_ms": max,
        }))
        .unwrap()
    };
    let parse = |b: &[u8]| parse_issued(b, Instant::now(), OffsetDateTime::now_utc());
    let s = parse(&body(10_000)).unwrap();
    assert_eq!((s.latency_ms, s.latency_max_ms), (Some(2000), Some(10_000)));
    let c = FakePhoneConfig::for_session("127.0.0.1:7000".parse().unwrap(), s, Vec::new());
    assert_eq!(c.reliability.latency_us, 10_000_000);
    for bad in [1999, 10_001] {
        assert!(matches!(parse(&body(bad)), Err(CreateError::InvalidLatency(v)) if v == bad));
    }
}

/// SWIRL-266: a create or renew answer with a wrongly typed field.
/// serde_json's message quotes the value; the errors keep only the
/// place, so nothing of the body reaches a log line or `Debug`.
#[test]
fn invalid_body_errors_keep_the_body_out() {
    const FAKE: &str = "fake-token-do-not-log-8c2d";
    let created = serde_json::to_vec(&serde_json::json!({
        "session_id": "9f3c2a71e04b5d18",
        "session_secret": "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
        "protocol_version": 1,
        "ingest": FAKE,
        "expires_at": "2999-01-01T00:00:00Z",
    }))
    .unwrap();
    // What must stay out: serde_json quotes the value.
    let quoted = serde_json::from_slice::<WireIssued>(&created)
        .err()
        .unwrap()
        .to_string();
    assert!(quoted.contains(FAKE), "{quoted}");
    let e = parse_issued(&created, Instant::now(), OffsetDateTime::now_utc()).unwrap_err();
    assert!(matches!(e, CreateError::InvalidBody(_)), "{e}");
    let mut texts = vec![e.to_string(), crate::error_chain(&e), format!("{e:?}")];
    assert!(texts[1].contains("(line 1, column "), "{}", texts[1]);

    let renewed = serde_json::to_vec(&serde_json::json!({
        "session_id": "9f3c2a71e04b5d18",
        "expires_at": "2999-01-01T00:00:00Z",
        "expires_in": FAKE,
    }))
    .unwrap();
    let id: SessionId = "9f3c2a71e04b5d18".parse().unwrap();
    let e = parse_renewed(&renewed, id, Instant::now(), OffsetDateTime::now_utc()).unwrap_err();
    assert!(matches!(e, RenewError::InvalidBody(_)), "{e}");
    texts.extend([e.to_string(), crate::error_chain(&e), format!("{e:?}")]);
    assert!(texts[4].contains("(line 1, column "), "{}", texts[4]);
    for t in &texts {
        assert!(!t.contains(FAKE), "{t}");
        assert!(!t.contains("invalid type"), "{t}");
    }
}

fn at(s: &str) -> OffsetDateTime {
    OffsetDateTime::parse(s, &Rfc3339).unwrap()
}

#[test]
fn issued_expires_in_from_the_response_or_expires_at() {
    let now = at("2026-11-23T12:00:00Z");
    let answered = Instant::now();
    let body = |expires_in: Option<u64>, expires_at: &str| {
        let mut v = serde_json::json!({
            "session_id": "9f3c2a71e04b5d18",
            "session_secret": "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
            "protocol_version": 1,
            "ingest": [{"host": "127.0.0.1", "port": 7000}],
            "expires_at": expires_at,
        });
        if let Some(e) = expires_in {
            v["expires_in"] = e.into();
        }
        serde_json::to_vec(&v).unwrap()
    };
    // expires_in wins over the wall clock (the phone's may be off).
    let s = parse_issued(&body(Some(86_400), "2026-11-23T13:00:00Z"), answered, now).unwrap();
    assert_eq!(s.expires_in, Duration::from_secs(86_400));
    assert_eq!(s.answered, answered);
    assert_eq!(
        s.expiry(),
        SessionExpiry {
            answered,
            expires_in: Duration::from_secs(86_400)
        }
    );
    // Without it: expires_at - now, at least 0.
    let s = parse_issued(&body(None, "2026-11-23T12:00:20.500Z"), answered, now).unwrap();
    assert_eq!(s.expires_in, Duration::from_millis(20_500));
    let s = parse_issued(&body(None, "2026-11-23T11:00:00Z"), answered, now).unwrap();
    assert_eq!(s.expires_in, Duration::ZERO);
    let c = FakePhoneConfig::for_session("127.0.0.1:7000".parse().unwrap(), s, Vec::new());
    assert_eq!(c.session_expiry.map(|e| e.answered), Some(answered));
    assert!(c.renew, "renewal on by default");
}

#[test]
fn renew_response_parsing() {
    let now = at("2026-11-23T12:00:00Z");
    let answered = Instant::now();
    let id: SessionId = "9f3c2a71e04b5d18".parse().unwrap();
    let body = |v: serde_json::Value| serde_json::to_vec(&v).unwrap();
    let r = parse_renewed(
        &body(serde_json::json!({
            "session_id": "9f3c2a71e04b5d18",
            "expires_at": "2026-11-24T12:00:00Z",
            "expires_in": 86_400,
        })),
        id,
        answered,
        now,
    )
    .unwrap();
    assert_eq!(r.id, id);
    assert_eq!(r.expires_at, at("2026-11-24T12:00:00Z"));
    assert_eq!(r.expires_in, Duration::from_secs(86_400));
    // No expires_in: from expires_at.
    let r = parse_renewed(
        &body(serde_json::json!({
            "session_id": "9f3c2a71e04b5d18",
            "expires_at": "2026-11-23T12:00:20Z",
        })),
        id,
        answered,
        now,
    )
    .unwrap();
    assert_eq!(r.expires_in, Duration::from_secs(20));
    // Another session, a bad time, a bad body.
    assert!(matches!(
        parse_renewed(
            &body(serde_json::json!({
                "session_id": "1111111111111111",
                "expires_at": "2026-11-23T12:00:20Z",
            })),
            id,
            answered,
            now
        ),
        Err(RenewError::WrongSession)
    ));
    assert!(matches!(
        parse_renewed(
            &body(serde_json::json!({
                "session_id": "9f3c2a71e04b5d18",
                "expires_at": "tomorrow",
            })),
            id,
            answered,
            now
        ),
        Err(RenewError::InvalidField)
    ));
    assert!(matches!(
        parse_renewed(b"{}", id, answered, now),
        Err(RenewError::InvalidBody(_))
    ));
}

#[tokio::test]
async fn renew_session_request_and_errors_keep_the_token_out() {
    use wiremock::matchers::{body_json, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    const TOKEN: &str = "renew-token-do-not-log-7f3a";
    let mock = MockServer::start().await;
    let id: SessionId = "9f3c2a71e04b5d18".parse().unwrap();
    Mock::given(method("POST"))
        .and(path("/api/live/sessions/9f3c2a71e04b5d18/renew"))
        .and(header("Authorization", format!("Bearer {TOKEN}").as_str()))
        .and(body_json(serde_json::json!({})))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "session_id": "9f3c2a71e04b5d18",
            "expires_at": "2999-01-01T00:00:00Z",
            "expires_in": 20,
        })))
        .mount(&mock)
        .await;
    let other: SessionId = "1111111111111111".parse().unwrap();
    Mock::given(method("POST"))
        .and(path("/api/live/sessions/1111111111111111/renew"))
        .respond_with(ResponseTemplate::new(429).insert_header("Retry-After", "7"))
        .mount(&mock)
        .await;
    let token = SecretString::from(TOKEN);
    let r = renew_session(&mock.uri(), &token, id).await.unwrap();
    assert_eq!(r.expires_in, Duration::from_secs(20));
    assert!(matches!(
        renew_session(&mock.uri(), &token, other).await,
        Err(RenewError::RateLimited {
            retry_after: Some(d)
        }) if d == Duration::from_secs(7)
    ));
    // Unknown session: 404 (wiremock's default); the error and its
    // Debug never show the token.
    let unknown: SessionId = "2222222222222222".parse().unwrap();
    let e = renew_session(&mock.uri(), &token, unknown)
        .await
        .unwrap_err();
    assert!(
        matches!(e, RenewError::Status(StatusCode::NOT_FOUND)),
        "{e:?}"
    );
    // A network error.
    let e = renew_session("http://127.0.0.1:1", &token, id)
        .await
        .unwrap_err();
    for text in [crate::error_chain(&e), format!("{e:?}")] {
        assert!(!text.contains(TOKEN), "{text}");
    }
    assert!(matches!(
        renew_session("not a url", &token, id).await,
        Err(RenewError::BadUrl)
    ));
}

#[test]
fn create_body_carries_the_wanted_latency() {
    let key = SecretString::from("k");
    let b = session_api::create_body(&key, None, None);
    assert_eq!(b, serde_json::json!({ "stream_key": "k" }));
    let b = session_api::create_body(&key, Some(7500), None);
    assert_eq!(
        b,
        serde_json::json!({ "stream_key": "k", "latency_ms": 7500 })
    );
}

#[test]
fn create_body_carries_the_stream() {
    let key = SecretString::from("k");
    let b = session_api::create_body(&key, None, None);
    assert!(b.get("stream_id").is_none() && b.get("recovering").is_none());
    let claim = StreamClaim {
        stream_id: "s-1",
        recovering: true,
    };
    let b = session_api::create_body(&key, None, Some(claim));
    assert_eq!(b["stream_id"], "s-1");
    assert_eq!(b["recovering"], true);
}

#[test]
fn only_the_live_elsewhere_code_means_another_phone() {
    let says = session_api::says_live_elsewhere;
    assert!(says(br#"{"error":"no","code":"live_elsewhere"}"#));
    for other in [
        &br#"{"error":"Conflict"}"#[..],
        br#"{"code":"other"}"#,
        b"[]",
        b"<html>",
        b"",
    ] {
        assert!(!says(other), "{other:?}");
    }
}

#[test]
fn random_stream_ids_are_v4_uuids() {
    let a = random_stream_id().unwrap();
    let parts: Vec<usize> = a.split('-').map(str::len).collect();
    assert_eq!(parts, [8, 4, 4, 4, 12], "{a}");
    assert_eq!(&a[14..15], "4");
    assert!("89ab".contains(&a[19..20]), "{a}");
    assert_ne!(a, random_stream_id().unwrap());
}
