//! The decision log (§17.12): failed, skipped and dry-run switches.

use serde_json::Value;

use crate::bounded;
use crate::common::*;

/// The decisions posted; each must pass the strict schema check of the
/// fake (a 400 there is a lost decision in production).
fn decisions(s: &Stack, u: &str) -> Vec<Value> {
    let all = s.rest.posts(u, "/decisions");
    for d in &all {
        let m = d.as_object().unwrap();
        assert!(m.values().all(|v| !v.is_null() && v != ""), "{d}");
    }
    all
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_normal_stream_logs_no_decision() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        s.go_live().await;
        s.feed(1, 2_000, good).await;
        assert!(decisions(&s, &user(1)).is_empty());
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_switch_is_failed() {
    bounded(async {
        let s = stack(1, false).await;
        s.rest.lock().missing = vec![uuid_of("Live")];
        s.ready().await;
        let u = user(1);
        // Live does not exist: the switch fails, Live2 is taken instead.
        wait_for_feed(&s, "Live2").await;
        wait_for("the failure", 2_000, || !decisions(&s, &u).is_empty()).await;
        let d = &decisions(&s, &u)[0];
        assert_eq!(
            (
                &d["outcome"],
                &d["to_scene"],
                &d["from_scene"],
                &d["error"],
                &d["reason"]
            ),
            (
                &"failed".into(),
                &"Live".into(),
                &"BRB".into(),
                &"scene_missing".into(),
                &"auto_recover".into()
            ),
            "{d}"
        );
        assert_eq!(d["session_id"], "s1");
        assert_eq!(decisions(&s, &u).len(), 1);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_guard_refusal_and_a_manual_pause_are_skipped_once() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        let u = user(1);
        // The user picks Low between the engine's read and its set.
        s.rest.lock().move_before_set = Some(uuid_of("Low"));
        s.feed(1, 3_000, good).await;
        wait_for("the skip", 2_000, || !decisions(&s, &u).is_empty()).await;
        // Health keeps asking for Live for 2 s more: no repeat.
        s.feed(1, 2_000, good).await;
        let all = decisions(&s, &u);
        assert_eq!(all.len(), 1, "{all:?}");
        let d = &all[0];
        assert_eq!(
            (&d["outcome"], &d["to_scene"]),
            (&"skipped".into(), &"Live".into())
        );
        // The guard's answer names Low first: the manual pause is logged,
        // the guard refusal right after it is the same skip (rate limit).
        let detail = d["detail"].as_str().unwrap();
        assert!(detail.starts_with("manual; auto_recover"), "{detail}");
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dry_run_logs_what_it_would_do() {
    bounded(async {
        let s = stack(1, true).await;
        s.ready().await;
        let u = user(1);
        s.feed(1, 3_000, good).await;
        wait_for("dry run", 2_000, || !decisions(&s, &u).is_empty()).await;
        let d = &decisions(&s, &u)[0];
        assert_eq!(
            (&d["outcome"], &d["to_scene"], &d["reason"]),
            (&"dry_run".into(), &"Live".into(), &"auto_recover".into()),
            "{d}"
        );
        // The user moves OBS to a scene it does not manage: a real service
        // would log a skip, a dry-run one logs nothing but `dry_run`.
        s.rest.lock().scene.insert(u.clone(), uuid_of("Other"));
        s.ws.push(scene_changed(&u, "Other", now_ms()));
        s.feed(1, 1_500, good).await;
        s.feed(1, 1_500, down).await;
        let all = decisions(&s, &u);
        assert!(all.iter().all(|d| d["outcome"] == "dry_run"), "{all:?}");
    })
    .await;
}

/// A skip whose cause changes within the 10 s limit is not lost: it is
/// logged once the limit lets it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cause_change_within_the_limit_is_logged_later() {
    bounded(async {
        let s = stack(1, false).await;
        s.ready().await;
        s.go_live().await;
        let u = user(1);
        s.rest.lock().scene.insert(u.clone(), uuid_of("Other"));
        s.ws.push(scene_changed(&u, "Other", now_ms()));
        s.feed(1, 1_000, good).await;
        // OBS stops: health still asks for Live, now for another reason.
        s.ws.push(frame(
            &u,
            "obs_instance_lifecycle",
            serde_json::json!({"instanceId": "i", "action": "stopped",
                "at": time::OffsetDateTime::now_utc()
                    .format(&time::format_description::well_known::Rfc3339).unwrap()}),
        ));
        s.feed(1, 1_000, good).await;
        assert_eq!(decisions(&s, &u).len(), 1, "held back by the 10 s limit");
        s.feed(1, 9_500, good).await;
        let all = decisions(&s, &u);
        let why: Vec<&str> = all
            .iter()
            .map(|d| d["detail"].as_str().unwrap().split(';').next().unwrap())
            .collect();
        assert_eq!(why, ["unmanaged_scene", "obs_unavailable"], "{all:?}");
        let gap = all[1]["at"].as_i64().unwrap() - all[0]["at"].as_i64().unwrap();
        assert!(gap >= 10_000, "{gap}");
    })
    .await;
}

async fn wait_for_feed(s: &Stack, scene: &str) {
    for _ in 0..24 {
        s.ws.push(good(&user(1)));
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        if s.on_air(&user(1)) == scene {
            return;
        }
    }
    panic!("never on {scene}");
}
