use std::sync::Arc;

use super::*;
use wiremock::matchers::{body_json, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const KEY: &str = "test-node-key-swirl413";
const SESSION: &str = "0d3f8a2e-0000-4000-8000-000000000413";
const USER: &str = "4b1d7c2e-0000-4000-8000-000000000413";

fn session_client(uri: &str) -> Arc<SessionClient> {
    Arc::new(SessionClient::new(uri, KEY).unwrap())
}

/// The node's client, as the SRT input and the stats bridge use it.
fn client(mock: &MockServer) -> Arc<SessionClient> {
    session_client(&mock.uri())
}

fn auth() -> Authorization {
    Authorization {
        session_id: SESSION.into(),
        user_id: USER.into(),
        output_keys: vec!["out-1".into()].into(),
        srt_passphrase: None,
    }
}

fn req(key: &str) -> AuthorizeRequest {
    AuthorizeRequest {
        protocol: Protocol::Srtla,
        credential: Credential::StreamKey(SecretString::from(key)),
        remote_ip: Some("192.0.2.7".parse().unwrap()),
    }
}

fn bearer() -> String {
    format!("Bearer {KEY}")
}

#[tokio::test]
async fn open_session_201_with_bearer_and_extra_fields() {
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/ingest-nodes/sessions"))
        .and(header("authorization", bearer().as_str()))
        .and(body_json(serde_json::json!({
            "protocol": "srtla",
            "stream_key": "live_abc",
            "remote_ip": "192.0.2.7",
        })))
        .respond_with(ResponseTemplate::new(201).set_body_json(serde_json::json!({
            "session_id": SESSION,
            "user_id": USER,
            "stream_key_id": "9a9a9a9a-0000-4000-8000-000000000001",
            "label": null,
            "output_keys": ["out-1"],
        })))
        .expect(1)
        .mount(&mock)
        .await;
    let a = client(&mock)
        .open_ingest_session(&req("live_abc"))
        .await
        .unwrap();
    assert_eq!(a, auth());
}

/// SWIRL-502: the open's `srt_passphrase`: a string, `null` (none), or
/// left out by an older rest-api (told apart from `null`); never shown by
/// `Debug`.
#[tokio::test]
async fn open_session_reads_the_srt_passphrase() {
    for (field, want) in [
        (
            Some(serde_json::json!("correct-horse-battery")),
            Some(Some("correct-horse-battery")),
        ),
        (Some(serde_json::Value::Null), Some(None)),
        (None, None),
    ] {
        let mock = MockServer::start().await;
        let mut body = serde_json::json!({ "session_id": SESSION, "user_id": USER });
        if let Some(f) = field {
            body["srt_passphrase"] = f;
        }
        Mock::given(method("POST"))
            .and(path("/api/ingest-nodes/sessions"))
            .respond_with(ResponseTemplate::new(201).set_body_json(body))
            .mount(&mock)
            .await;
        let a = client(&mock).open_ingest_session(&req("k")).await.unwrap();
        let got = a
            .srt_passphrase
            .as_ref()
            .map(|p| p.as_ref().map(|p| p.expose_secret()));
        assert_eq!(got, want);
        assert!(!format!("{a:?}").contains("horse"));
    }
}

/// SWIRL-502: `POST /srt-passphrase` sends the key and reads the answer;
/// 403 is a refused key, 429 rest-api's miss limit, 5xx transient, a 200
/// without the field not the contract.
#[tokio::test]
async fn srt_passphrase_answer_and_errors() {
    let mock = MockServer::start().await;
    let at = "/api/ingest-nodes/srt-passphrase";
    for answer in [
        serde_json::json!({ "srt_passphrase": "correct-horse-battery" }),
        serde_json::json!({ "srt_passphrase": null }),
    ] {
        Mock::given(method("POST"))
            .and(path(at))
            .and(header("authorization", bearer().as_str()))
            .and(body_json(serde_json::json!({ "stream_key": "live_abc" })))
            .respond_with(ResponseTemplate::new(200).set_body_json(answer.clone()))
            .up_to_n_times(1)
            .mount(&mock)
            .await;
        let got = client(&mock)
            .srt_passphrase(&SecretString::from("live_abc"))
            .await
            .unwrap();
        assert_eq!(
            got.as_ref().map(|p| p.expose_secret()),
            answer["srt_passphrase"].as_str()
        );
    }
    for (status, check) in [
        (
            403,
            (|e: &ControlError| matches!(e, ControlError::Refused)) as fn(&ControlError) -> bool,
        ),
        (429, |e| matches!(e, ControlError::RateLimited)),
        (503, |e| e.is_transient()),
        (200, |e| matches!(e, ControlError::InvalidBody)),
    ] {
        Mock::given(method("POST"))
            .and(path(at))
            .respond_with(ResponseTemplate::new(status).set_body_json(serde_json::json!({})))
            .up_to_n_times(1)
            .mount(&mock)
            .await;
        let e = client(&mock)
            .srt_passphrase(&SecretString::from("live_abc"))
            .await
            .unwrap_err();
        assert!(check(&e), "{status}: {e:?}");
    }
}

#[tokio::test]
async fn open_session_statuses() {
    for (status, check) in [
        (
            403,
            (|e: &ControlError| matches!(e, ControlError::Refused)) as fn(&_) -> bool,
        ),
        (429, |e| matches!(e, ControlError::RateLimited)),
        (400, |e| matches!(e, ControlError::BadRequest)),
        (401, |e| matches!(e, ControlError::Unauthorized)),
        (500, |e| matches!(e, ControlError::UnexpectedStatus(_))),
        // A 200 is not rest-api's answer to an open.
        (200, |e| matches!(e, ControlError::UnexpectedStatus(_))),
    ] {
        let mock = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(
                ResponseTemplate::new(status)
                    .set_body_json(serde_json::json!({"error": "live_secret"})),
            )
            .mount(&mock)
            .await;
        let e = client(&mock)
            .open_ingest_session(&req("live_secret"))
            .await
            .unwrap_err();
        assert!(check(&e), "{status}: {e:?}");
        // 429 closes the sender, like a refusal: not retried.
        assert_eq!(e.is_transient(), status == 500, "{status}");
        let text = crate::error_chain(&e);
        assert!(
            !text.contains("live_secret") && !text.contains(KEY),
            "{text}"
        );
    }
    // Bad answers.
    for body in [
        serde_json::json!({"user_id": USER}),
        serde_json::json!({"user_id": "a b", "session_id": SESSION}),
    ] {
        let mock = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(201).set_body_json(body))
            .mount(&mock)
            .await;
        let e = client(&mock)
            .open_ingest_session(&req("k"))
            .await
            .unwrap_err();
        assert!(matches!(e, ControlError::InvalidBody), "{e:?}");
    }
    // Unreachable: transient (the SRT input fails closed).
    let c = session_client("http://127.0.0.1:9");
    assert!(
        c.open_ingest_session(&req("k"))
            .await
            .unwrap_err()
            .is_transient()
    );
}

/// A phone session opens with its wire id (rest-api's `wireIdSchema`: 16
/// lowercase hex digits), protocol `swl` (SWIRL-421).
#[tokio::test]
async fn open_live_session_by_wire_id() {
    let mock = MockServer::start().await;
    let id = SessionId::new(0x00ab_cdef_0123_4567).unwrap();
    Mock::given(method("POST"))
        .and(path("/api/ingest-nodes/sessions"))
        .and(header("authorization", bearer().as_str()))
        .and(body_json(serde_json::json!({
            "protocol": "swl",
            "live_session_id": "00abcdef01234567",
            "remote_ip": "192.0.2.8",
        })))
        .respond_with(ResponseTemplate::new(201).set_body_json(serde_json::json!({
            "session_id": SESSION,
            "user_id": USER,
            "stream_key_id": "9a9a9a9a-0000-4000-8000-000000000001",
            "label": "Phone",
            "output_keys": ["out-1"],
        })))
        .expect(1)
        .mount(&mock)
        .await;
    let r = AuthorizeRequest {
        protocol: Protocol::Swl,
        credential: Credential::LiveSession(id),
        remote_ip: Some("192.0.2.8".parse().unwrap()),
    };
    assert_eq!(client(&mock).open_ingest_session(&r).await.unwrap(), auth());
    // Unknown address: the field is left out.
    let body: serde_json::Value = serde_json::to_value(OpenBody {
        protocol: Protocol::Swl,
        stream_key: None,
        live_session_id: Some(id.to_string()),
        remote_ip: None,
    })
    .unwrap();
    assert_eq!(
        body,
        serde_json::json!({"protocol": "swl", "live_session_id": "00abcdef01234567"})
    );
}

#[tokio::test]
async fn ws_token_answer_and_errors() {
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/ingest-nodes/me/ws-token"))
        .and(header("authorization", bearer().as_str()))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "token": "ws-token-secret-421",
            "ws_server_url": "wss://ws.example",
        })))
        .expect(1)
        .mount(&mock)
        .await;
    let t = client(&mock).ws_token().await.unwrap();
    assert_eq!(t.token.expose_secret(), "ws-token-secret-421");
    assert_eq!(t.ws_server_url, "wss://ws.example");
    let dbg = format!("{t:?}");
    assert!(!dbg.contains("ws-token-secret-421"), "{dbg}");
    // No ws-server in this environment, or the node is gone: 404.
    for (status, body) in [
        (
            404,
            serde_json::json!({"error": "No ws-server in this environment"}),
        ),
        (
            200,
            serde_json::json!({"ws_server_url": "wss://ws.example"}),
        ),
    ] {
        let mock = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(status).set_body_json(body))
            .mount(&mock)
            .await;
        assert!(client(&mock).ws_token().await.is_err(), "{status}");
    }
}

#[tokio::test]
async fn end_and_stats_shapes() {
    let mock = MockServer::start().await;
    let end = format!("/api/ingest-nodes/sessions/{SESSION}/end");
    for (bitrate, json, reason) in [
        (Some(2500), serde_json::json!(2500), None),
        (None, serde_json::Value::Null, None),
        (
            Some(1),
            serde_json::json!(1),
            Some(SessionEndReason::Stopped),
        ),
    ] {
        // SWIRL-485: the reason only when there is one.
        let mut want = serde_json::json!({ "last_bitrate_kbps": json });
        if reason.is_some() {
            want["reason"] = serde_json::json!("stopped");
        }
        Mock::given(method("POST"))
            .and(path(end.as_str()))
            .and(header("authorization", bearer().as_str()))
            .and(body_json(want))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({"ok": true})))
            .expect(1)
            .mount(&mock)
            .await;
        client(&mock)
            .end_ingest_session(&auth(), bitrate, reason)
            .await
            .unwrap();
    }
    Mock::given(method("POST"))
        .and(path("/api/ingest-nodes/session-stats"))
        .and(header("authorization", bearer().as_str()))
        .respond_with(ResponseTemplate::new(202).set_body_json(serde_json::json!({"ok": true})))
        .expect(1)
        .mount(&mock)
        .await;
    let report = StatsReport {
        kbps: Some(2400.0),
        rtt_ms: Some(12.5),
        pkt_recv_loss: Some(3),
        byte_recv_total: Some(9000),
        pkt_recv: Some(250),
        ..StatsReport::default()
    };
    let at = OffsetDateTime::from_unix_timestamp(1_800_000_000).unwrap();
    let row = StatsRow::new(&auth(), Protocol::Srt, &report, at);
    client(&mock).post_session_stats(&[row]).await.unwrap();
    let got = mock.received_requests().await.unwrap();
    let body: serde_json::Value = serde_json::from_slice(&got.last().unwrap().body).unwrap();
    assert_eq!(
        body,
        serde_json::json!({"rows": [{
            "session_id": SESSION,
            "protocol": "srt",
            "recorded_at": "2027-01-15T08:00:00Z",
            "kbps": 2400.0,
            "mbps_recv_rate": null,
            "mbps_bandwidth": null,
            "rtt_ms": 12.5,
            "pkt_recv_loss": 3,
            "pkt_recv_drop": null,
            "pkt_recv_retrans": null,
            "pkt_recv_loss_total": null,
            "byte_recv_total": 9000,
        }]}),
        "rest-api's row columns only"
    );

    // Unknown session on end: an error, not transient.
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&mock)
        .await;
    let e = client(&mock)
        .end_ingest_session(&auth(), None, None)
        .await
        .unwrap_err();
    assert!(!e.is_transient(), "{e:?}");
}

#[tokio::test]
async fn end_429_stays_transient() {
    // Only the open's 429 is rest-api's miss limit (not retried); an end
    // that meets a 429 is retried.
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(429))
        .mount(&mock)
        .await;
    let e = client(&mock)
        .end_ingest_session(&auth(), None, None)
        .await
        .unwrap_err();
    assert!(e.is_transient(), "{e:?}");
}

#[tokio::test]
async fn end_open_sessions_answer_and_404() {
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/ingest-nodes/me/sessions/end-open"))
        .and(header("authorization", bearer().as_str()))
        .and(body_json(serde_json::json!({})))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({"ended": 2})))
        .expect(1)
        .mount(&mock)
        .await;
    assert_eq!(client(&mock).end_open_sessions().await.unwrap(), 2);

    // Unknown route or node gone: one try, no retry.
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(404))
        .expect(1)
        .mount(&mock)
        .await;
    let e = client(&mock).end_open_sessions().await.unwrap_err();
    assert!(!e.is_transient(), "{e:?}");
}

#[tokio::test]
async fn end_open_sessions_gives_up_after_three_500s() {
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(500))
        .expect(3)
        .mount(&mock)
        .await;
    let e = client(&mock).end_open_sessions().await.unwrap_err();
    assert!(e.is_transient(), "{e:?}");
}

#[tokio::test]
async fn end_open_sessions_retries_a_500_then_succeeds() {
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(500))
        .up_to_n_times(1)
        .expect(1)
        .mount(&mock)
        .await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({"ended": 1})))
        .expect(1)
        .mount(&mock)
        .await;
    assert_eq!(client(&mock).end_open_sessions().await.unwrap(), 1);
}

#[tokio::test]
async fn report_version_patches_me() {
    let mock = MockServer::start().await;
    Mock::given(method("PATCH"))
        .and(path("/api/ingest-nodes/me"))
        .and(header("authorization", bearer().as_str()))
        .and(body_json(
            serde_json::json!({"ingest_version": "sha-abc123"}),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({"id": "n1"})))
        .expect(1)
        .mount(&mock)
        .await;
    client(&mock).report_version("sha-abc123").await.unwrap();
}

#[tokio::test]
async fn report_version_400_and_404_are_not_retried() {
    for status in [400, 404] {
        let mock = MockServer::start().await;
        Mock::given(method("PATCH"))
            .respond_with(ResponseTemplate::new(status))
            .expect(1)
            .mount(&mock)
            .await;
        let e = client(&mock)
            .report_version("bad version")
            .await
            .unwrap_err();
        assert!(!e.is_transient(), "{status}: {e:?}");
    }
}

#[tokio::test]
async fn lookup_ingest_session_200_404_and_errors() {
    let mock = MockServer::start().await;
    let at = format!("/api/ingest-nodes/sessions/{SESSION}");
    Mock::given(method("GET"))
        .and(path(at.as_str()))
        .and(header("authorization", bearer().as_str()))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "output_keys": ["out-1", "out-2"],
            "extra": true,
        })))
        .up_to_n_times(1)
        .mount(&mock)
        .await;
    let c = client(&mock);
    let l = c.lookup_ingest_session(SESSION).await.unwrap().unwrap();
    assert_eq!(*l.output_keys, vec!["out-1".to_owned(), "out-2".to_owned()]);
    assert!(l.srt_passphrase.is_none(), "an older rest-api: missing");
    // SWIRL-502: with the session's passphrase, and `null` (none).
    for (field, want) in [
        (
            serde_json::json!("correct-horse-battery"),
            Some("correct-horse-battery"),
        ),
        (serde_json::Value::Null, None),
    ] {
        Mock::given(method("GET"))
            .and(path(at.as_str()))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "output_keys": [],
                "srt_passphrase": field,
            })))
            .up_to_n_times(1)
            .mount(&mock)
            .await;
        let l = c.lookup_ingest_session(SESSION).await.unwrap().unwrap();
        let got = l.srt_passphrase.expect("present");
        assert_eq!(got.as_ref().map(|p| p.expose_secret()), want);
    }
    Mock::given(method("GET"))
        .and(path(at.as_str()))
        .respond_with(ResponseTemplate::new(404).set_body_json(serde_json::json!({
            "error": "Session not found",
            "revoked": true,
        })))
        .up_to_n_times(1)
        .mount(&mock)
        .await;
    assert!(c.lookup_ingest_session(SESSION).await.unwrap().is_none());
    // A 404 that is not rest-api's revocation (no route, a proxy) fails
    // open: plain text, empty, JSON without `revoked: true`.
    for r in [
        ResponseTemplate::new(404).set_body_string("404 Not Found"),
        ResponseTemplate::new(404),
        ResponseTemplate::new(404).set_body_json(serde_json::json!({"error": "Not Found"})),
        ResponseTemplate::new(404).set_body_json(serde_json::json!({"revoked": false})),
    ] {
        Mock::given(method("GET"))
            .and(path(at.as_str()))
            .respond_with(r)
            .up_to_n_times(1)
            .mount(&mock)
            .await;
        assert!(matches!(
            c.lookup_ingest_session(SESSION).await,
            Err(LookupError::UnexpectedStatus(StatusCode::NOT_FOUND))
        ));
    }
    Mock::given(method("GET"))
        .and(path(at.as_str()))
        .respond_with(ResponseTemplate::new(503))
        .up_to_n_times(1)
        .mount(&mock)
        .await;
    assert!(matches!(
        c.lookup_ingest_session(SESSION).await,
        Err(LookupError::UnexpectedStatus(
            StatusCode::SERVICE_UNAVAILABLE
        ))
    ));
    Mock::given(method("GET"))
        .and(path(at.as_str()))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(serde_json::json!({"output_keys": [1]})),
        )
        .mount(&mock)
        .await;
    assert!(matches!(
        c.lookup_ingest_session(SESSION).await,
        Err(LookupError::InvalidBody(_))
    ));
}

/// SWIRL-441: the scene as lower-case 8-4-4-4-12; a slow rest-api (its OBS
/// deadline is 7 s) still answers within this call's own timeout.
#[tokio::test]
async fn privacy_scene_posts_the_uuid_and_waits_past_the_default_timeout() {
    let mock = MockServer::start().await;
    let scene = [
        0xAB, 0xCD, 0xEF, 0x01, 0x23, 0x45, 0x67, 0x89, 0x0a, 0xbc, 0xde, 0xf0, 0x12, 0x34, 0x56,
        0x78,
    ];
    Mock::given(method("POST"))
        .and(path(format!(
            "/api/ingest-nodes/sessions/{SESSION}/privacy-scene"
        )))
        .and(header("authorization", bearer().as_str()))
        .and(body_json(
            serde_json::json!({"scene_uuid": "abcdef01-2345-6789-0abc-def012345678"}),
        ))
        .respond_with(
            ResponseTemplate::new(200).set_delay(REQUEST_TIMEOUT + Duration::from_millis(500)),
        )
        .expect(1)
        .mount(&mock)
        .await;
    client(&mock)
        .post_privacy_scene(SESSION, &scene)
        .await
        .unwrap();

    // A 4xx is final, a 5xx transient.
    for (status, transient) in [(404, false), (409, false), (503, true)] {
        let mock = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(status))
            .mount(&mock)
            .await;
        let e = client(&mock)
            .post_privacy_scene(SESSION, &scene)
            .await
            .unwrap_err();
        assert_eq!(e.is_transient(), transient, "{status}: {e:?}");
    }
}
