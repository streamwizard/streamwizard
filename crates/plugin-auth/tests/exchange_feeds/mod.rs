// SPDX-License-Identifier: MIT
//! `GET /api/obs-plugin/feeds` (SWIRL-229) against the mock.
use super::*;

fn feeds_with(reply: Vec<u8>) -> Result<Vec<plugin_auth::Feed>, Error> {
    let m = Mock::once(reply);
    client(&m.url()).0.list_feeds()
}

#[test]
fn list_feeds_parses_the_answer() {
    let body = r#"{"feeds":[
        {"id":"0b6c1a8e-2f4d-4c1e-9a7b-3d5e6f708192","name":"Main cam","live":true},
        {"id":"1c7d2b9f-3a5e-4d2f-8b8c-4e6f7a8193a3","name":"Bike Ä"}],"x":1}"#;
    let m = Mock::once(response(
        200,
        &[
            ("Content-Type", "application/json"),
            ("Cache-Control", "no-store"),
        ],
        body.as_bytes(),
    ));
    let (c, tokens) = client(&m.url());
    let feeds = c.list_feeds().unwrap();
    assert_eq!(feeds.len(), 2);
    assert_eq!(feeds[0].id, "0b6c1a8e-2f4d-4c1e-9a7b-3d5e6f708192");
    assert_eq!(feeds[0].name, "Main cam");
    assert_eq!(feeds[1].name, "Bike Ä");
    assert_eq!(tokens.forgot.load(Ordering::SeqCst), 0);
    let r = m.request();
    assert_eq!(r.method, "GET");
    assert_eq!(r.target, "/api/obs-plugin/feeds");
    assert_eq!(r.header("authorization"), Some(&*format!("Bearer {TOKEN}")));
    assert!(!r.target.contains("swlp_"));
    assert!(m.no_more_requests());

    assert_eq!(feeds_with(json(200, r#"{"feeds":[]}"#)).unwrap(), vec![]);
}

#[test]
fn list_feeds_error_statuses() {
    let m = Mock::once(json(401, "{}"));
    let (c, tokens) = client(&m.url());
    assert_eq!(c.list_feeds().unwrap_err(), Error::Unauthorized);
    assert_eq!(tokens.forgot.load(Ordering::SeqCst), 1, "401 forgets");

    assert_eq!(feeds_with(json(403, "{}")).unwrap_err(), Error::Forbidden);
    assert_eq!(
        feeds_with(response(429, &[("Retry-After", "12")], b"{}")).unwrap_err(),
        Error::RateLimited {
            retry_after: Some(Duration::from_secs(12))
        }
    );
    for status in [500, 503, 201, 404] {
        assert_eq!(
            feeds_with(json(status, "{}")).unwrap_err(),
            Error::UnexpectedStatus(status)
        );
    }
}

#[test]
fn list_feeds_refuses_a_malformed_answer() {
    let long_id = format!(r#"{{"feeds":[{{"id":"{}","name":"a"}}]}}"#, "a".repeat(129));
    let too_many = format!(
        r#"{{"feeds":[{}]}}"#,
        vec![r#"{"id":"a","name":"a"}"#; plugin_auth::MAX_FEEDS + 1].join(",")
    );
    for (body, field) in [
        ("not json", "json"),
        ("{}", "feeds"),
        (r#"{"feeds":{}}"#, "json"),
        (r#"{"feeds":[{"name":"a"}]}"#, "feeds.id"),
        (r#"{"feeds":[{"id":"","name":"a"}]}"#, "feeds.id"),
        (r#"{"feeds":[{"id":"a b","name":"a"}]}"#, "feeds.id"),
        (&long_id, "feeds.id"),
        (r#"{"feeds":[{"id":"a"}]}"#, "feeds.name"),
        (r#"{"feeds":[{"id":"a","name":"a\nb"}]}"#, "feeds.name"),
        (&too_many, "feeds"),
    ] {
        assert_eq!(
            feeds_with(json(200, body)).unwrap_err(),
            Error::BadAnswer(field),
            "{body}"
        );
    }
}
