//! The service starts again in the middle of an outage (SW-830).

use std::time::Duration;

use serde_json::{Value, json};

use crate::bounded;
use crate::common::*;

/// One user with auto stop after a minute, live, then without video.
async fn gone(setup: impl FnOnce(&mut State)) -> Stack {
    let give_up = Duration::from_secs(600);
    let s = stack_setup(1, false, give_up, |st| {
        st.configs.get_mut(&user(1)).unwrap()["auto_stop_minutes"] = json!(1);
        setup(st);
    })
    .await;
    s.ready().await;
    s.go_live().await;
    s.feed(1, 1_500, down).await;
    assert_eq!(s.on_air(&user(1)), "BRB");
    s
}

fn outage(s: &Stack) -> Value {
    s.rest.lock().configs[&user(1)]["outage"].clone()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_next_run_stops_the_stream_when_the_outage_is_long_enough() {
    bounded(async {
        let u = user(1);
        let s = gone(|_| {}).await;
        wait_for("the outage stored", 3_000, || !outage(&s).is_null()).await;
        let o = outage(&s);
        assert_eq!(o["camera"], "cam");
        let since = o["since"].as_i64().unwrap();
        assert!((0..5_000).contains(&(now_ms() - since)), "{o}");

        // A minute passes while the service is away.
        s.rest.lock().configs.get_mut(&u).unwrap()["outage"]["since"] = json!(since - 60_000);
        let sets = s.rest.sets(&u).len();
        let s = s.restart().await;
        s.feed(1, 1_500, down).await;
        wait_for("the stream stopped", 8_000, || {
            !s.rest.commands(&u, "StopStream").is_empty()
        })
        .await;
        assert_eq!(s.rest.sets(&u).len(), sets, "no scene change");
        let status = s.last_status(&u);
        let shown = status["payload"]["offline_since"].as_i64().unwrap();
        assert!((shown - (since - 60_000)).abs() < 1_000, "{status}");
        wait_for("the outage over", 3_000, || outage(&s).is_null()).await;
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rest_api_without_the_route_changes_nothing() {
    bounded(async {
        let u = user(1);
        let s = gone(|st| st.outage_status = Some(404)).await;
        s.feed(1, 4_000, good).await;
        assert_eq!(s.on_air(&u), "Live");
        wait_for("both reports", 3_000, || {
            s.rest.posts(&u, "/transitions").len() >= 3
        })
        .await;
        let puts = |s: &Stack| {
            let st = s.rest.lock();
            st.log.iter().filter(|(m, ..)| m == "PUT").count()
        };
        assert_eq!(puts(&s), 2, "told once each, not again");
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_dry_run_stores_no_outage() {
    bounded(async {
        let u = user(1);
        let s = stack(1, true).await;
        s.ready().await;
        s.feed(1, 3_000, good).await;
        s.feed(1, 1_500, down).await;
        wait_for("the offline status", 3_000, || {
            s.last_status(&u)["payload"]["state"] == "offline"
        })
        .await;
        assert!(s.rest.lock().log.iter().all(|(m, ..)| m != "PUT"));
    })
    .await;
}
