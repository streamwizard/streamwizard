//! The end of a session at rest-api. Until it arrives the session looks
//! live there and nothing tells the auto switcher that it is over, so it is
//! retried through a rest-api outage ([`ControlConfig::end_retry_for`]). A
//! shutdown ([`StatsBridge::drain`]) cannot wait for that: it cuts the wait
//! before the next try short and leaves [`END_ATTEMPTS`] tries.

use super::*;

pub(super) async fn post_end(ctx: &Ctx, auth: &Authorization, (last_bitrate_kbps, reason): End) {
    let give_up = Instant::now() + ctx.end_retry_for;
    let mut draining = ctx.draining.subscribe();
    let mut tries_draining = 0;
    let mut wait = RETRY_FIRST;
    loop {
        let shutdown = *draining.borrow_and_update();
        tries_draining += u32::from(shutdown);
        match ctx
            .client
            .end_ingest_session(auth, last_bitrate_kbps, reason)
            .await
        {
            Ok(()) => {
                inc(&ctx.stats.sessions_ended);
                ctx.health.ok(&ctx.stats);
                return;
            }
            Err(e)
                if e.is_transient()
                    && Instant::now() < give_up
                    && tries_draining < END_ATTEMPTS =>
            {
                ctx.health.trouble("session end", Some(&e));
            }
            Err(e) => {
                inc(&ctx.stats.end_failed);
                warn!(
                    ingest_session = %auth.session_id,
                    error = %error_chain(&e),
                    "session end not delivered to rest-api; the session stays open there"
                );
                return;
            }
        }
        tokio::select! {
            () = tokio::time::sleep(wait) => wait = (wait * 2).min(RETRY_MAX),
            _ = draining.changed(), if !shutdown => wait = RETRY_FIRST,
        }
    }
}
