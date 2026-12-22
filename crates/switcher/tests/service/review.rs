//! The review's points (SWIRL-487): each test fails without its fix.

use std::sync::atomic::Ordering;
use std::time::Duration;

use serde_json::json;
use switcher::runner::TestHook;

use crate::bounded;
use crate::common::*;

fn config_loads(s: &Stack) -> usize {
    let st = s.rest.lock();
    st.log
        .iter()
        .filter(|(_, p, _)| p.ends_with("/configs"))
        .count()
}

fn consumer_dials(s: &Stack) -> usize {
    s.ws.dials
        .lock()
        .unwrap()
        .iter()
        .filter(|d| d.contains("consumer"))
        .count()
}

async fn reconnect(s: &Stack) {
    let n = consumer_dials(s);
    s.ws.stop();
    tokio::time::sleep(Duration::from_millis(150)).await;
    s.ws.start_again();
    wait_for("a new feed socket", 3_000, || consumer_dials(s) > n).await;
}

/// 1: a push lost while the feed was down is caught by the reload after
/// the reconnect, not 5 minutes later.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_push_lost_while_the_feed_was_down_is_caught_on_reconnect() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        let u = user(1);
        s.ws.stop();
        s.rest.lock().configs.get_mut(&u).unwrap()["settings"]["low_bitrate_kbps"] = json!(900);
        s.ws.push(frame(&u, "auto_switcher_config", json!({"user_id": u}))); // lost
        tokio::time::sleep(Duration::from_millis(300)).await;
        s.ws.start_again();
        s.feed(1, 1_500, good).await;
        wait_for("the new settings", 4_000, || {
            s.last_status(&u)["payload"]["settings"]["low_bitrate_kbps"].as_f64() == Some(900.0)
        })
        .await;
    })
    .await;
}

/// 1: quick reconnects cost at most one full load per gap (2 s here).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quick_reconnects_do_not_storm_config_loads() {
    bounded(async {
        let o = Opts {
            min_gap: Duration::from_secs(2),
            ..Opts::default()
        };
        let s = stack_opts(o, |_| {}).await;
        s.ready().await;
        tokio::time::sleep(Duration::from_millis(2_500)).await;
        let before = config_loads(&s);
        for _ in 0..6 {
            reconnect(&s).await;
        }
        tokio::time::sleep(Duration::from_millis(2_500)).await;
        let loads = config_loads(&s) - before;
        assert!(
            (1..=3).contains(&loads),
            "{loads} full loads for 6 reconnects"
        );
    })
    .await;
}

/// 2: no clock is compared with ours: a manual change whose node clock is
/// an hour behind is still seen (by a read).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_manual_change_from_a_node_clock_an_hour_behind_is_seen() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        s.go_live().await;
        let u = user(1);
        s.rest.lock().scene.insert(u.clone(), uuid_of("Other"));
        s.ws.push(scene_changed(&u, "Other", now_ms() - 3_600_000));
        wait_for("paused", 3_000, || {
            s.last_status(&u)["payload"]["pause_reason"] == "unmanaged_scene"
        })
        .await;
        // And a later one from the same clock goes on by its own order.
        s.rest.lock().scene.insert(u.clone(), uuid_of("Live"));
        s.ws.push(scene_changed(&u, "Live", now_ms() - 3_599_000));
        wait_for("auto again", 3_000, || {
            s.last_status(&u)["payload"]["mode"] == "auto"
        })
        .await;
    })
    .await;
}

/// 3: the warning's lookup took most of the budget: no late "show".
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_slow_warning_lookup_sends_no_late_show() {
    bounded(async {
        let s = stack_setup(1, false, Duration::from_secs(600), |st| {
            let c = st.configs.get_mut(&user(1)).unwrap();
            c["warning_source"] = json!({"uuid": null, "name": "Warn"});
            c["settings"]["fallback_after_s"] = json!(20);
            st.items_delay = Some(Duration::from_millis(900));
        })
        .await;
        s.ready().await;
        s.go_live().await;
        let u = user(1);
        let squeeze = |u: &str| {
            frame(
                u,
                "ingest_stats",
                json!({
                    "session_id": "s1", "stream_key_id": "cam", "kbps": 300, "drop_pct": 0,
                    "latency_ms": 200, "ms_rcv_buf": 200, "feed_state": "live", "fps": 5,
                }),
            )
        };
        s.feed(1, 4_500, squeeze).await;
        assert!(
            !s.rest.commands(&u, "GetSceneItemList").is_empty(),
            "looked up"
        );
        assert!(
            s.rest.commands(&u, "SetSceneItemEnabled").is_empty(),
            "no late show"
        );
        s.rest.lock().items_delay = None;
        s.feed(1, 4_000, squeeze).await;
        let shows = s.rest.commands(&u, "SetSceneItemEnabled");
        assert_eq!(
            shows
                .first()
                .map(|c| c["params"]["sceneItemEnabled"].clone()),
            Some(json!(true))
        );
    })
    .await;
}

/// 4: reports and the status name the watched session and its label.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reports_and_status_name_the_watched_session() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        let u = user(1);
        let cam = |n: u32| {
            move |u: &str| {
                frame(u, "ingest_stats", json!({
                    "session_id": format!("s{n}"), "stream_key_id": format!("cam{n}"),
                    "label": format!("Camera {n}"), "kbps": 2500, "drop_pct": 0, "latency_ms": 200,
                    "ms_rcv_buf": 200, "feed_state": "live", "fps": 30,
                }))
            }
        };
        s.feed(1, 3_000, cam(1)).await;
        wait_for("the report", 3_000, || !s.rest.posts(&u, "/transitions").is_empty()).await;
        let t = &s.rest.posts(&u, "/transitions")[0];
        assert_eq!((t["session_id"].as_str(), t["label"].as_str()), (Some("s1"), Some("Camera 1")));
        // A second camera starts later: it is the one watched (newest), and
        // camera 1's samples do not flip the status back.
        for _ in 0..8 {
            s.ws.push(cam(1)(&u));
            s.ws.push(cam(2)(&u));
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        let p = &s.last_status(&u)["payload"];
        assert_eq!(p["selected_session"], json!({"session_id": "s2", "label": "Camera 2"}), "{p}");
    })
    .await;
}

/// 7: one user's engine panics; the others go on, the service stays up.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_engine_panic_leaves_the_others_running() {
    bounded(async {
        let o = Opts {
            users: 2,
            hook: TestHook::PanicEngine(user(1)),
            ..Opts::default()
        };
        let mut s = stack_opts(o, |_| {}).await;
        s.ready().await;
        wait_for("one user left", 2_000, || {
            s.svc.health.users.load(Ordering::Relaxed) == 1
        })
        .await;
        s.feed(2, 3_000, good).await;
        assert_eq!(s.on_air(&user(2)), "Live");
        assert_eq!(s.on_air(&user(1)), "BRB");
        assert!(
            tokio::time::timeout(Duration::from_millis(300), s.svc.ended())
                .await
                .is_err()
        );
    })
    .await;
}

/// 7: a panic outside an engine ends the service (the process exits).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_service_ends_when_the_runner_panics() {
    bounded(async {
        let o = Opts {
            hook: TestHook::PanicRunner,
            ..Opts::default()
        };
        let mut s = stack_opts(o, |_| {}).await;
        let ended = tokio::time::timeout(Duration::from_secs(5), s.svc.ended()).await;
        assert_eq!(ended, Ok("runner"));
    })
    .await;
}

/// 8: a transition rest-api refuses for good does not hold the next one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_transition_refused_for_good_does_not_block_the_next() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        s.rest.lock().transitions_status = Some(400);
        s.go_live().await;
        s.feed(1, 2_000, down).await;
        let u = user(1);
        wait_for("two reports", 3_000, || {
            s.rest.posts(&u, "/transitions").len() >= 2
        })
        .await;
        let reasons: Vec<_> = s
            .rest
            .posts(&u, "/transitions")
            .iter()
            .map(|t| t["reason"].clone())
            .collect();
        assert_eq!(
            reasons,
            vec![json!("auto_recover"), json!("auto_offline")],
            "each sent once"
        );
    })
    .await;
}

/// 12: a half-open feed (open, but silent) becomes FeedDown and is redialed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_half_open_feed_goes_down_and_is_redialed() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        let n = consumer_dials(&s);
        s.ws.freeze();
        wait_for("feed down", 5_000, || {
            !s.svc.health.feed_up.load(Ordering::Relaxed)
        })
        .await;
        wait_for("redialed and up", 5_000, || {
            consumer_dials(&s) > n && s.svc.health.feed_up.load(Ordering::Relaxed)
        })
        .await;
        s.go_live().await;
    })
    .await;
}

/// 12: two users with different answers at the same time keep them apart.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_users_with_different_answers_at_once() {
    bounded(async {
        let s = stack_setup(2, false, Duration::from_secs(600), |st| {
            st.fail_user.insert(user(2), vec![409]);
        })
        .await;
        s.ready().await;
        s.feed(2, 3_000, good).await;
        assert_eq!(
            (s.on_air(&user(1)).as_str(), s.on_air(&user(2)).as_str()),
            ("Live", "BRB")
        );
        assert_eq!(s.last_status(&user(1))["payload"]["mode"], "auto");
        assert_eq!(
            s.last_status(&user(2))["payload"]["mode"],
            "obs_unavailable"
        );
    })
    .await;
}
