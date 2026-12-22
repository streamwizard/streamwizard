use super::*;

fn frame(kind: &str, payload: &str) -> String {
    format!(
        r#"{{"userId":"7f1c0a4e-0000-4000-8000-000000000001","type":"{kind}","payload":{payload}}}"#
    )
}

#[test]
fn stats_get_t_ms_and_now_but_no_user() {
    let s = line(
        &frame(
            "streamwizard.ingest_stats",
            r#"{"kbps":4736,"session_id":"s1"}"#,
        ),
        5,
    )
    .unwrap();
    let v: Value = serde_json::from_str(&s).unwrap();
    assert_eq!(v, json!({"t_ms": 5, "kbps": 4736, "session_id": "s1"}));
    let n = line(&frame("streamwizard.ingest_stats_now", r#"{"kbps":1}"#), 6).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&n).unwrap()["now"], true);
}

#[test]
fn session_end_uses_the_replay_shape() {
    let s = line(
        &frame(
            "streamwizard.ingest_session_ended",
            r#"{"session_id":"s1","reason":"idle"}"#,
        ),
        9,
    )
    .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&s).unwrap(),
        json!({"t_ms": 9, "end": "idle", "session_id": "s1"})
    );
}

#[test]
fn other_and_broken_frames_are_skipped() {
    assert!(line(&frame("streamwizard.obs_scene_changed", "{}"), 1).is_none());
    assert!(line("not json", 1).is_none());
    assert!(line(&frame("streamwizard.ingest_session_ended", "{}"), 1).is_none());
}
