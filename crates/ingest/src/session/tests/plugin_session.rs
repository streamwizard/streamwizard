use super::*;

// ----- plugin sessions (SWIRL-222) -----

const PLUGIN_KEY_A: &str = "plugin-out-key-a7f3";
const PLUGIN_KEY_B: &str = "plugin-out-key-b9e1";
const FEED_A: &str = "9a1f0c3e-0000-4000-8000-0000000000f1";

fn plugin_body(expires_at: &str, latency_ms: u32) -> serde_json::Value {
    json!({
        "session_id": ID,
        "session_secret": secret_b64(),
        "protocol_version": 1,
        "user_id": "4b1d7c2e-0000-4000-8000-000000000001",
        "instance_id": "4b1d7c2e-0000-4000-8000-0000000000aa",
        "output_keys": [PLUGIN_KEY_A, PLUGIN_KEY_B],
        "feeds": [{ "id": FEED_A, "output_key": PLUGIN_KEY_A }],
        "created_at": "2026-11-26T09:59:58.123Z",
        "expires_at": expires_at,
        "latency_ms": latency_ms,
    })
}

async fn serve_plugin(status: u16, body: Option<serde_json::Value>) -> MockServer {
    let server = MockServer::start().await;
    let mut resp = ResponseTemplate::new(status);
    if let Some(b) = body {
        resp = resp.set_body_json(b);
    }
    Mock::given(method("GET"))
        .and(path(format!("/api/ingest-nodes/plugin-sessions/{ID}")))
        .and(header("Authorization", format!("Bearer {KEY}").as_str()))
        .respond_with(resp)
        .mount(&server)
        .await;
    server
}

fn in_an_hour() -> String {
    (OffsetDateTime::now_utc() + Duration::from_secs(3600))
        .format(&Rfc3339)
        .unwrap()
}

#[tokio::test]
async fn plugin_session_is_parsed() {
    let expires = in_an_hour();
    let server = serve_plugin(200, Some(plugin_body(&expires, 300))).await;
    let s = client(&server)
        .lookup_plugin(id())
        .await
        .unwrap()
        .expect("plugin session");
    assert_eq!(s.id, id());
    assert_eq!(s.secret.expose_secret(), &secret_bytes());
    assert_eq!(s.protocol_version, 1);
    assert_eq!(s.user_id, "4b1d7c2e-0000-4000-8000-000000000001");
    assert_eq!(s.instance_id, "4b1d7c2e-0000-4000-8000-0000000000aa");
    assert_eq!(*s.output_keys, [PLUGIN_KEY_A, PLUGIN_KEY_B]);
    assert!(
        s.feeds
            == [FeedRef {
                id: FEED_A.into(),
                output_key: PLUGIN_KEY_A.into(),
            }]
    );
    assert_eq!(
        s.created_at,
        OffsetDateTime::parse("2026-11-26T09:59:58.123Z", &Rfc3339).unwrap()
    );
    assert_eq!(
        s.expires_at,
        OffsetDateTime::parse(&expires, &Rfc3339).unwrap()
    );
    assert!(!s.expires_at_clamped);
    assert_eq!(s.latency_ms, 300);
    let requests = server.received_requests().await.unwrap();
    assert_eq!(requests.len(), 1);
    assert!(!requests[0].url.as_str().contains(KEY));
    // Not the phone route.
    assert!(
        client(&server).lookup(id()).await.unwrap().is_none(),
        "the live-sessions route is not mounted"
    );
}

#[tokio::test]
async fn plugin_session_statuses() {
    let server = serve_plugin(404, Some(json!({ "error": "not found" }))).await;
    assert!(client(&server).lookup_plugin(id()).await.unwrap().is_none());

    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(429).insert_header("Retry-After", "30"))
        .mount(&server)
        .await;
    match client(&server).lookup_plugin(id()).await {
        Err(LookupError::RateLimited { retry_after }) => {
            assert_eq!(retry_after, Some(Duration::from_secs(30)));
        }
        other => panic!("expected RateLimited, got {other:?}"),
    }
    let server = serve_plugin(403, None).await;
    assert!(matches!(
        client(&server).lookup_plugin(id()).await,
        Err(LookupError::Unauthorized(StatusCode::FORBIDDEN))
    ));
    let server = serve_plugin(503, None).await;
    assert!(matches!(
        client(&server).lookup_plugin(id()).await,
        Err(LookupError::UnexpectedStatus(
            StatusCode::SERVICE_UNAVAILABLE
        ))
    ));
}

#[test]
fn plugin_session_rules() {
    let now = OffsetDateTime::parse("2026-11-26T12:00:00Z", &Rfc3339).unwrap();
    let parse =
        |b: &serde_json::Value| parse_plugin_session(&serde_json::to_vec(b).unwrap(), id(), now);
    let later = "2026-11-26T13:00:00Z";
    // Id mismatch and a bad id.
    let mut b = plugin_body(later, 300);
    b["session_id"] = json!("0123456789abcdef");
    assert!(matches!(parse(&b), Err(LookupError::SessionIdMismatch)));
    b["session_id"] = json!("nope");
    assert!(matches!(parse(&b), Err(LookupError::InvalidSessionId)));
    // latency_ms: 100 and 2000 accepted, 99 and 2001 refused.
    for ms in [100, 2000] {
        assert_eq!(parse(&plugin_body(later, ms)).unwrap().latency_ms, ms);
    }
    for ms in [0, 99, 2001, 5000] {
        let err = parse(&plugin_body(later, ms)).unwrap_err();
        assert!(
            matches!(err, LookupError::BadLatency(got) if got == ms),
            "{err:?}"
        );
        assert!(err.to_string().contains("100..=2000"), "{err}");
    }
    // Every field is required.
    for field in [
        "session_id",
        "session_secret",
        "protocol_version",
        "user_id",
        "instance_id",
        "output_keys",
        "created_at",
        "expires_at",
        "latency_ms",
    ] {
        let mut b = plugin_body(later, 300);
        b.as_object_mut().unwrap().remove(field);
        assert!(
            matches!(parse(&b), Err(LookupError::InvalidBody(_))),
            "{field} missing"
        );
    }
    // `feeds` is optional (rest-api before SWIRL-227); a bad one is refused.
    let mut b = plugin_body(later, 300);
    b.as_object_mut().unwrap().remove("feeds");
    assert!(parse(&b).unwrap().feeds.is_empty());
    b["feeds"] = json!([{ "id": FEED_A }]);
    assert!(matches!(parse(&b), Err(LookupError::InvalidBody(_))));
    // Timestamps: past expiry, bad expiry, bad created_at.
    assert!(matches!(
        parse(&plugin_body("2026-11-26T11:59:59Z", 300)),
        Err(LookupError::Expired)
    ));
    assert!(matches!(
        parse(&plugin_body("soon", 300)),
        Err(LookupError::InvalidExpiry)
    ));
    let mut b = plugin_body(later, 300);
    b["created_at"] = json!("yesterday");
    assert!(matches!(parse(&b), Err(LookupError::InvalidCreatedAt)));
    // More than 24 h ahead: clamped to now + 24 h.
    let s = parse(&plugin_body("2027-06-01T00:00:00Z", 300)).unwrap();
    assert_eq!(s.expires_at, now + MAX_SESSION_LIFETIME);
    assert!(s.expires_at_clamped);
    let day = (now + MAX_SESSION_LIFETIME).format(&Rfc3339).unwrap();
    let s = parse(&plugin_body(&day, 300)).unwrap();
    assert!(!s.expires_at_clamped);
}

/// SWIRL-327: `client_build` is optional; missing, null or unreadable is
/// the unknown build (0.0.0) and never fails the lookup.
#[test]
fn plugin_session_client_build() {
    let now = OffsetDateTime::parse("2026-11-26T12:00:00Z", &Rfc3339).unwrap();
    let build = |v: Option<serde_json::Value>| {
        let mut b = plugin_body("2026-11-26T13:00:00Z", 300);
        match v {
            Some(v) => b["client_build"] = v,
            None => {
                b.as_object_mut().unwrap().remove("client_build");
            }
        }
        parse_plugin_session(&serde_json::to_vec(&b).unwrap(), id(), now)
            .unwrap()
            .client_build
    };
    let v = |major, minor, patch| protocol::ClientVersion {
        major,
        minor,
        patch,
    };
    assert_eq!(build(Some(json!("0.1.0"))), v(0, 1, 0));
    assert_eq!(build(Some(json!("2.13.7"))), v(2, 13, 7));
    let unknown = crate::features::UNKNOWN_BUILD;
    assert_eq!(build(None), unknown, "missing");
    assert_eq!(build(Some(json!(null))), unknown, "null");
    for garbage in [
        json!("garbage"),
        json!("1.2"),
        json!("1.2.3-beta"),
        json!(""),
        json!(7),
        json!([0, 1, 0]),
        json!({ "major": 0 }),
    ] {
        assert_eq!(build(Some(garbage.clone())), unknown, "{garbage}");
    }
}

/// Neither `Debug` nor any error string carries the secret or an
/// output key.
#[test]
fn plugin_session_debug_and_errors_redact() {
    let now = OffsetDateTime::now_utc();
    let parse =
        |b: &serde_json::Value| parse_plugin_session(&serde_json::to_vec(b).unwrap(), id(), now);
    let s = parse(&plugin_body(&in_an_hour(), 300)).unwrap();
    let mut texts = vec![format!("{s:?}"), format!("{s:#?}")];
    assert!(texts[0].contains("REDACTED") && texts[0].contains("[2 redacted]"));
    assert!(texts[0].contains("feeds: [1 redacted]"), "{}", texts[0]);
    let mut bad = plugin_body(&in_an_hour(), 300);
    bad["session_secret"] = json!(secret_b64()[1..].to_owned());
    for b in [
        bad,
        plugin_body(&in_an_hour(), 9999),
        plugin_body("2000-01-01T00:00:00Z", 300),
    ] {
        let e = parse(&b).unwrap_err();
        texts.push(crate::error_chain(&e));
        texts.push(e.log_text());
        texts.push(format!("{e:?}"));
    }
    // A wrongly typed output key: serde_json quotes it in its own
    // message, so the error keeps only the place (SWIRL-266).
    let mut wrong_type = plugin_body(&in_an_hour(), 300);
    wrong_type["output_keys"] = json!(PLUGIN_KEY_A);
    let e = parse(&wrong_type).unwrap_err();
    assert!(matches!(e, LookupError::InvalidBody(_)));
    assert!(e.log_text().contains("line 1"), "{}", e.log_text());
    texts.push(e.log_text());
    texts.push(e.to_string());
    texts.push(crate::error_chain(&e));
    texts.push(format!("{e:?}"));
    for t in &texts {
        assert!(!t.contains(&secret_b64()), "{t}");
        assert!(!t.contains(&secret_b64()[1..]), "{t}");
        assert!(!t.contains("1, 2, 3"), "{t}");
        assert!(!t.contains(PLUGIN_KEY_A), "{t}");
        assert!(!t.contains(PLUGIN_KEY_B), "{t}");
    }
}

#[test]
fn key_is_trimmed_and_header_is_sensitive() {
    let c = SessionClient::from_lookup(vars(
        Some("http://localhost:8080"),
        Some(&format!("{KEY}\n")),
    ))
    .unwrap();
    let h = c.auth_header();
    assert!(h.is_sensitive());
    assert_eq!(h.to_str().unwrap(), format!("Bearer {KEY}"));
    assert_eq!(
        c.session_url(id()).as_str(),
        format!("http://localhost:8080/api/ingest-nodes/live-sessions/{ID}")
    );
    assert_eq!(
        c.plugin_session_url(id()).as_str(),
        format!("http://localhost:8080/api/ingest-nodes/plugin-sessions/{ID}")
    );
}
