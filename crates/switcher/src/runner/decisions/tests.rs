use super::*;
use switcher_core::SceneRef;

fn t(reason: Reason) -> Transition {
    Transition {
        at_ms: 5,
        from: Some(SceneRef {
            uuid: "a".into(),
            name: "Live".into(),
        }),
        to: Some(SceneRef {
            uuid: "b".into(),
            name: "x".repeat(300),
        }),
        reason,
        chat: None,
        stream_key_id: Some("key-id".into()),
        session_id: Some("s1".into()),
        label: Some("cam".into()),
        kbps: Some(800.0),
        rtt_ms: Some(60.0),
        drop_pct: Some(2.0),
    }
}

#[test]
fn one_per_user_outcome_and_reason_per_10_s() {
    let mut l = Limit::default();
    assert!(l.allow(Outcome::Failed, Reason::AutoFallback, 1_000));
    assert!(!l.allow(Outcome::Failed, Reason::AutoFallback, 10_999));
    // Another reason or outcome has its own budget.
    assert!(l.allow(Outcome::Failed, Reason::AutoOffline, 2_000));
    assert!(l.allow(Outcome::Skipped, Reason::AutoFallback, 2_000));
    assert!(l.allow(Outcome::Failed, Reason::AutoFallback, 11_000));
    assert!(!l.allow(Outcome::Failed, Reason::AutoFallback, 12_000));
}

#[test]
fn the_body_is_the_contract_and_every_string_is_cut() {
    let b = body(
        Outcome::Skipped,
        &t(Reason::AutoFallback),
        1_766_000_000_000,
        Some("hold"),
        None,
    );
    assert_eq!(b["outcome"], "skipped");
    assert_eq!(b["reason"], "auto_fallback");
    assert_eq!(b["from_scene"], "Live");
    assert_eq!(b["to_scene"].as_str().unwrap().len(), 200);
    assert_eq!(b["at"], 1_766_000_000_000_i64);
    assert_eq!(b["session_id"], "s1");
    assert!(
        !b.as_object().unwrap().contains_key("error"),
        "absent, not null"
    );
    let d = b["detail"].as_str().unwrap();
    assert!(d.starts_with("hold; auto_fallback: 800 kbps"), "{d}");
    // Only the contract's fields: no stream key id, no label.
    let keys: Vec<&str> = b.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(keys.len(), 7, "{keys:?}");
    let f = body(
        Outcome::Failed,
        &t(Reason::AutoOffline),
        1,
        None,
        Some(cmd_error(CmdError::Unknown)),
    );
    assert_eq!(f["outcome"], "failed");
    assert_eq!(f["error"], "no_answer");
}

#[tokio::test]
async fn a_full_queue_drops_instead_of_waiting() {
    // A rest-api that answers after 5 s: the worker holds one, the queue
    // fills, the rest are dropped at once.
    let mock = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::any())
        .respond_with(
            wiremock::ResponseTemplate::new(204).set_delay(std::time::Duration::from_secs(5)),
        )
        .mount(&mock)
        .await;
    let jwk = r#"{"kty":"OKP","crv":"Ed25519","d":"nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A","x":"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo","kid":"k","svc":"obs-auto-switcher"}"#;
    let signer = std::sync::Arc::new(crate::token::Signer::from_jwk(jwk).unwrap());
    let rest = Rest::new(
        mock.uri().parse().unwrap(),
        signer,
        false,
        crate::rest::TIMEOUT,
    );
    let d = Decisions::start(rest, 4);
    let started = std::time::Instant::now();
    let sent = (0..50).filter(|_| d.post("u", json!({}))).count();
    assert!(started.elapsed() < std::time::Duration::from_millis(200));
    // 4 queued, at most 1 more already taken by the worker.
    assert!((4..=5).contains(&sent), "{sent}");
}

#[test]
fn absent_and_empty_strings_are_left_out() {
    let mut x = t(Reason::AutoStop);
    x.from = None;
    x.to = Some(SceneRef::default());
    x.session_id = Some(String::new());
    let b = body(Outcome::DryRun, &x, 1, None, None);
    let mut keys: Vec<&str> = b.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["at", "detail", "outcome", "reason"]);
}
