use std::time::Duration;

use serde_json::json;

use crate::bounded;
use crate::common::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_guard_refusal_is_a_manual_change() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        let u = user(1);
        // The user picks Low between the engine's read and its set.
        s.rest.lock().move_before_set = Some(uuid_of("Low"));
        s.feed(1, 3_000, good).await;
        assert_eq!(s.on_air(&u), "Low");
        wait_for("paused", 2_000, || {
            s.last_status(&u)["payload"]["pause_reason"] == "manual_change"
        })
        .await;
        s.feed(1, 1_000, good).await;
        assert_eq!(s.rest.sets(&u).len(), 1, "left alone");
        assert!(s.rest.posts(&u, "/transitions").is_empty());
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_manual_change_to_another_scene_pauses() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        s.go_live().await;
        let u = user(1);
        s.rest.lock().scene.insert(u.clone(), uuid_of("Other"));
        s.ws.push(scene_changed(&u, "Other", now_ms()));
        wait_for("paused", 2_000, || {
            s.last_status(&u)["payload"]["pause_reason"] == "unmanaged_scene"
        })
        .await;
        s.feed(1, 2_000, down).await;
        assert_eq!(s.on_air(&u), "Other", "never switched away from it");
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn late_double_and_out_of_order_scene_events_are_not_manual() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        let before = now_ms() - 5_000;
        s.go_live().await;
        let u = user(1);
        let live_at = now_ms();
        // The echo of our switch, twice.
        s.ws.push(scene_changed(&u, "Live", live_at));
        s.ws.push(scene_changed(&u, "Live", live_at));
        // An event from before our switch arrives late.
        s.ws.push(scene_changed(&u, "BRB", before));
        // Out of order: the newer Live first, then an older Low.
        s.ws.push(scene_changed(&u, "Live", live_at + 10));
        s.ws.push(scene_changed(&u, "Low", live_at + 5));
        s.feed(1, 1_500, good).await;
        let st = &s.last_status(&u)["payload"];
        assert_eq!(
            (st["mode"].as_str(), st["actual_scene"]["name"].as_str()),
            (Some("auto"), Some("Live")),
            "{st}"
        );
        assert_eq!(s.rest.sets(&u).len(), 1);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_hold_with_expiry_is_set_then_cleared_and_released() {
    bounded(async {
        let expires = time::OffsetDateTime::now_utc() + time::Duration::seconds(3);
        let expires = expires
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap();
        let s = stack_setup(1, false, Duration::from_secs(600), |st| {
            st.configs.get_mut(&user(1)).unwrap()["hold"] =
                json!({"scene_uuid": uuid_of("Low"), "scene_name": "Low", "expires_at": expires});
        })
        .await;
        s.ready().await;
        let u = user(1);
        s.feed(1, 1_000, good).await;
        assert_eq!(s.on_air(&u), "Low", "the hold scene");
        assert_eq!(
            s.last_status(&u)["payload"]["override"]["scene_name"],
            "Low"
        );
        s.feed(1, 3_000, good).await;
        wait_for("hold cleared", 2_000, || {
            !s.rest.posts(&u, "/hold/clear").is_empty()
        })
        .await;
        wait_for("released to live", 3_000, || s.on_air(&u) == "Live").await;
        let reasons: Vec<_> = s
            .rest
            .posts(&u, "/transitions")
            .iter()
            .map(|t| t["reason"].clone())
            .collect();
        assert_eq!(reasons, vec![json!("override"), json!("auto_recover")]);
    })
    .await;
}
