use std::time::Duration;

use serde_json::json;

use crate::bounded;
use crate::common::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_ws_server_restart_mid_stream_switches_nothing() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        s.go_live().await;
        s.feed(1, 1_000, good).await;
        s.ws.stop();
        tokio::time::sleep(Duration::from_millis(2_500)).await;
        let u = user(1);
        // The status socket is down too: the feed's state shows in /health.
        assert!(
            !s.svc
                .health
                .feed_up
                .load(std::sync::atomic::Ordering::Relaxed)
        );
        s.ws.start_again();
        wait_for("feed back", 3_000, || s.ws.consumers() > 0).await;
        s.feed(1, 2_000, good).await;
        assert_eq!(s.rest.sets(&u).len(), 1, "only the go-live switch");
        assert_eq!(s.on_air(&u), "Live");
        let dials =
            s.ws.dials
                .lock()
                .unwrap()
                .iter()
                .filter(|d| d.contains("consumer"))
                .count();
        assert!(dials >= 2, "dialed again with a new token");
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rest_api_down_during_a_switch_is_retried() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        s.rest.lock().fail = vec![502, 503];
        s.go_live().await;
        let u = user(1);
        assert!(s.rest.commands(&u, "GetCurrentProgramScene").len() + s.rest.sets(&u).len() >= 2);
        wait_for("error cleared", 3_000, || {
            s.last_status(&u)["payload"]["last_error"].is_null()
        })
        .await;
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn obs_not_running_waits_for_the_started_event() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        let u = user(1);
        s.rest.lock().fail = vec![409];
        s.feed(1, 2_500, good).await;
        wait_for("obs_unavailable", 2_000, || {
            s.last_status(&u)["payload"]["mode"] == "obs_unavailable"
        })
        .await;
        let calls = s.rest.lock().log.len();
        s.feed(1, 1_000, good).await;
        assert_eq!(
            s.rest.lock().log.len(),
            calls,
            "no retries while OBS is not running"
        );
        s.ws.push(frame(
            &u,
            "obs_instance_lifecycle",
            json!({"instanceId": "i", "action": "started", "at": "2099-01-01T00:00:00Z"}),
        ));
        s.go_live().await;
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_missing_live_scene_takes_the_other_live_scene() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        let u = user(1);
        s.rest.lock().missing = vec![uuid_of("Live")];
        s.feed(1, 4_000, good).await;
        assert_eq!(s.on_air(&u), "Live2");
        let sets: Vec<_> = s
            .rest
            .sets(&u)
            .iter()
            .map(|c| c["params"]["sceneUuid"].clone())
            .collect();
        assert_eq!(
            sets,
            vec![json!(uuid_of("Live")), json!(uuid_of("Live2"))],
            "600 reported once, not retried"
        );
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_answer_is_not_a_manual_change() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        let u = user(1);
        // The set runs, its answer comes after the client gave up (1 s).
        s.rest.lock().set_delay = Some(Duration::from_millis(1_500));
        s.go_live().await;
        s.rest.lock().set_delay = None;
        s.feed(1, 3_000, good).await;
        assert_eq!(
            s.rest.sets(&u).len(),
            1,
            "not sent twice: OBS was read and it is live"
        );
        let st = &s.last_status(&u)["payload"];
        assert_eq!(st["mode"], "auto", "{st}");
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_node_timeout_is_a_lost_answer_too() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        let u = user(1);
        s.rest.lock().set_ran_then = Some(504);
        s.feed(1, 4_000, good).await;
        wait_for("live", 3_000, || s.on_air(&u) == "Live").await;
        assert_eq!(s.rest.sets(&u).len(), 1, "read, found live: not sent again");
        assert_eq!(s.last_status(&u)["payload"]["mode"], "auto");
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failing_transition_is_given_up_after_its_window() {
    bounded(async {
        let s = stack_with(1, false, Duration::from_secs(4)).await;
        s.ready().await;
        let u = user(1);
        s.rest.lock().transitions_status = Some(500);
        s.go_live().await;
        s.feed(1, 6_000, good).await;
        let tries = s.rest.posts(&u, "/transitions");
        // 1, 2, (4: past the window) s: the same id each time, then no more.
        assert!((2..=4).contains(&tries.len()), "{}", tries.len());
        assert!(
            tries
                .iter()
                .all(|t| t["transition_id"] == tries[0]["transition_id"])
        );
        let n = tries.len();
        s.feed(1, 2_000, good).await;
        assert_eq!(s.rest.posts(&u, "/transitions").len(), n);
    })
    .await;
}

/// Changes user 1's saved bitrate limit; the status shows when it is used.
fn save_limit(s: &Stack, kbps: u32) {
    let u = user(1);
    s.rest.lock().configs.get_mut(&u).unwrap()["settings"]["low_bitrate_kbps"] = json!(kbps);
    s.ws.push(frame(&u, "auto_switcher_config", json!({"user_id": u})));
}

async fn limit_in_use(s: &Stack, kbps: f64) {
    s.feed(1, 750, good).await;
    wait_for("the saved settings in the status", 3_000, || {
        s.last_status(&user(1))["payload"]["settings"]["low_bitrate_kbps"].as_f64() == Some(kbps)
    })
    .await;
}

fn full_loads(s: &Stack) -> usize {
    let st = s.rest.lock();
    let all = st.log.iter().filter(|(_, p, _)| p.ends_with("/configs"));
    all.count()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_config_reload_is_made_up_for_by_a_full_load() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        // Past the full load the first feed connect asks for.
        tokio::time::sleep(Duration::from_millis(1_500)).await;
        let before = full_loads(&s);
        s.rest.lock().fail_config = vec![503];
        save_limit(&s, 900);
        limit_in_use(&s, 900.0).await;
        assert_eq!(full_loads(&s), before + 1, "once, then no more");
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_full_load_after_the_start_is_retried() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        tokio::time::sleep(Duration::from_millis(1_500)).await;
        let before = full_loads(&s);
        {
            let mut st = s.rest.lock();
            st.fail_config = vec![503];
            st.configs_status = Some(503);
        }
        save_limit(&s, 900);
        wait_for("retries", 3_000, || full_loads(&s) >= before + 3).await;
        s.rest.lock().configs_status = None;
        limit_in_use(&s, 900.0).await;
    })
    .await;
}
