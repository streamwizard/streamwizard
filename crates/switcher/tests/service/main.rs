//! The service on a fake ws-server and a fake rest-api (SWIRL-487).
//! Every test is bounded by [`bounded`].

#[path = "../common/mod.rs"]
mod common;

mod basics;
mod decisions;
mod failures;
mod restarts;
mod review;
mod scenes;

use std::time::Duration;

/// Runs a test body with an upper limit.
pub async fn bounded(f: impl Future<Output = ()>) {
    tokio::time::timeout(Duration::from_secs(25), f)
        .await
        .expect("test ran over 25 s");
}
