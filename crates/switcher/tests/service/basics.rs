use std::time::Duration;

use serde_json::json;

use crate::bounded;
use crate::common::*;

/// The `/health` answer, as the Docker healthcheck reads it.
fn health(s: &Stack) -> serde_json::Value {
    let body = switcher::health::probe(s.health, Duration::from_secs(1)).unwrap();
    serde_json::from_str(&body).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn goes_live_with_a_guarded_switch_a_report_and_a_status() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        s.go_live().await;
        let u = user(1);
        let sets = s.rest.sets(&u);
        assert_eq!(sets.len(), 1, "{sets:?}");
        assert_eq!(
            sets[0]["only_if_scene_in"],
            json!([uuid_of("BRB")]),
            "the guard"
        );
        wait_for("the report", 3_000, || {
            !s.rest.posts(&u, "/transitions").is_empty()
        })
        .await;
        let t = &s.rest.posts(&u, "/transitions")[0];
        assert_eq!(
            (t["reason"].as_str(), t["to_scene"].as_str()),
            (Some("auto_recover"), Some("Live"))
        );
        assert!(uuid::Uuid::parse_str(t["transition_id"].as_str().unwrap()).is_ok());
        wait_for("a live status", 3_000, || {
            s.last_status(&u)["payload"]["state"] == "live"
        })
        .await;
        let st = s.last_status(&u);
        assert_eq!(st["type"], "streamwizard.auto_switcher_status");
        assert_eq!(st["payload"]["last_switch"]["to_scene"], "Live");
        assert!(st["payload"]["thresholds"]["bitrate_min_kbps"].is_number());
        assert_eq!(st["payload"]["selected_session"]["session_id"], "s1");
        // Tokens per dial: one consumer and one bot socket.
        let dials = s.ws.dials.lock().unwrap().clone();
        assert!(
            dials.iter().any(|d| d.contains("role=consumer"))
                && dials.iter().any(|d| d == "role=bot")
        );
        assert!(!dials.iter().any(|d| d.contains("dry_run")), "{dials:?}");
        let h = health(&s);
        assert_eq!(
            (h["feed"].as_str(), h["users"].as_u64()),
            (Some("up"), Some(1))
        );
        assert_eq!((&h["status"], &h["dry_run"]), (&json!("ok"), &json!(false)));
        assert!(
            h["command_delay_ms"]["last"].as_u64().unwrap() < 1_000,
            "{h}"
        );
        assert!(h["last_sample_age_ms"].as_u64().unwrap() < 2_000);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_outage_goes_offline_once() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        s.go_live().await;
        s.feed(1, 2_000, down).await;
        let u = user(1);
        assert_eq!(s.on_air(&u), "BRB");
        let sets: Vec<_> = s
            .rest
            .sets(&u)
            .iter()
            .map(|c| c["params"]["sceneUuid"].clone())
            .collect();
        assert_eq!(
            sets,
            vec![json!(uuid_of("Live")), json!(uuid_of("BRB"))],
            "one switch, no low scene first"
        );
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dry_run_decides_but_sends_nothing_that_changes() {
    bounded(async {
        let s = stack(1, true).await;
        s.ready().await;
        // Test mode shows in /health and at ws-server.
        let h = health(&s);
        assert_eq!(
            (&h["status"], &h["dry_run"]),
            (&json!("dry_run"), &json!(true))
        );
        let dials = s.ws.dials.lock().unwrap().clone();
        let mut feeds = dials.iter().filter(|d| d.contains("role=consumer"));
        assert!(feeds.all(|d| d.contains("dry_run=1")), "{dials:?}");
        let u = user(1);
        s.feed(1, 3_000, good).await;
        s.feed(1, 2_000, down).await;
        // OBS never moved, nothing was reported, and only reads (and the
        // decision log) went out.
        assert_eq!(s.on_air(&u), "BRB");
        for (method, path, body) in s.rest.lock().log.iter() {
            let read = method == "GET"
                || path.ends_with("/decisions")
                || body["commands"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|c| c["request"] == "GetCurrentProgramScene");
            assert!(read, "{method} {path} {body}");
        }
        let st = s.ws.statuses(&u);
        assert!(
            st.iter()
                .all(|f| f["type"] == "streamwizard.auto_switcher_status_dry_run")
        );
        // It did decide: live, then offline, in its own idea of the scene.
        let names: Vec<_> = st
            .iter()
            .filter_map(|f| f["payload"]["last_switch"]["to_scene"].as_str())
            .collect();
        assert!(
            names.contains(&"Live") && names.last() == Some(&"BRB"),
            "{names:?}"
        );
        assert!(
            s.svc
                .health
                .switches
                .load(std::sync::atomic::Ordering::Relaxed)
                >= 2
        );
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_config_push_reloads_that_user() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        let u = user(1);
        s.rest.lock().configs.get_mut(&u).unwrap()["settings"]["low_bitrate_kbps"] = json!(900);
        s.ws.push(frame(&u, "auto_switcher_config", json!({"user_id": u})));
        s.feed(1, 750, good).await;
        wait_for("the new settings in the status", 3_000, || {
            s.last_status(&u)["payload"]["settings"]["low_bitrate_kbps"].as_f64() == Some(900.0)
        })
        .await;
        let one = s
            .rest
            .lock()
            .log
            .iter()
            .filter(|(_, p, _)| p.ends_with(&format!("configs/{u}")))
            .count();
        assert_eq!(one, 1);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_hundred_users_at_once() {
    bounded(async {
        let s = stack(200, false).await;
        s.ready().await;
        s.feed(200, 4_000, good).await;
        wait_for("200 users live", 6_000, || {
            (1..=200).all(|n| s.on_air(&user(n)) == "Live")
        })
        .await;
        for n in 1..=200 {
            assert_eq!(s.rest.sets(&user(n)).len(), 1);
        }
        assert_eq!(
            s.svc
                .health
                .users
                .load(std::sync::atomic::Ordering::Relaxed),
            200
        );
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn health_is_503_until_configs_load_and_bad_frames_are_counted() {
    bounded(async {
        let s = stack_setup(1, false, Duration::from_secs(600), |st| {
            st.configs_status = Some(500)
        })
        .await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        let e = switcher::health::probe(s.health, Duration::from_secs(1)).unwrap_err();
        assert!(e.contains("503") && e.contains("configs_not_loaded"), "{e}");
        // Not loaded: no engine, no switching.
        s.feed(1, 1_500, good).await;
        assert!(s.rest.sets(&user(1)).is_empty());
        s.rest.lock().configs_status = None;
        s.ready().await;
        assert!(switcher::health::probe(s.health, Duration::from_secs(1)).is_ok());
        s.ws.push("not json".into());
        s.ws.push(frame(&user(1), "ingest_stats", json!({"kbps": 1})));
        wait_for("bad frames", 2_000, || {
            s.svc
                .health
                .bad_frames
                .load(std::sync::atomic::Ordering::Relaxed)
                == 2
        })
        .await;
        s.go_live().await;
    })
    .await;
}
