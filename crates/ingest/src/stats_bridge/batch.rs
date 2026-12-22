//! The stats rows go to rest-api in one batch per node every
//! [`ControlConfig::batch_interval`] (30 s) and once more on
//! [`StatsBridge::drain`] (SWIRL-413). A failed batch is dropped (counted
//! in `stats_failed`), not retried. Each sample also goes to ws-server as
//! it comes ([`Ctx::record`], SWIRL-421).

use std::collections::VecDeque;

use time::OffsetDateTime;

use super::*;
use crate::session::{MAX_ROWS_PER_CALL, StatsRow};

/// The node's rows waiting for the next post. Past the cap the oldest go
/// (counted in `stats_dropped`).
///
/// shortcut: the cap is rest-api's rows per call, so a flush is one call;
/// 64 SRT sessions (the default maximum) fill 1920 rows in 30 s. Chunk the
/// post if a node ever runs more than ~160 SRT sessions.
pub(super) struct Batch {
    rows: Mutex<VecDeque<StatsRow>>,
    cap: usize,
}

impl Batch {
    pub(super) fn new() -> Self {
        Self::with_cap(MAX_ROWS_PER_CALL)
    }

    pub(super) fn with_cap(cap: usize) -> Self {
        Self {
            rows: Mutex::default(),
            cap,
        }
    }

    pub(super) fn push(&self, row: StatsRow, stats: &ControlStats) {
        let mut rows = lock(&self.rows);
        if rows.len() >= self.cap {
            rows.pop_front();
            inc(&stats.stats_dropped);
        }
        rows.push_back(row);
    }

    pub(super) fn take(&self) -> Vec<StatsRow> {
        lock(&self.rows).drain(..).collect()
    }
}

impl Ctx {
    /// The sample becomes a row of the next batch and a frame to
    /// ws-server; dropped (counted) when older than the max age.
    pub(super) fn record(&self, auth: &Authorization, protocol: Protocol, sample: &Sample) {
        if sample.at.elapsed() > self.max_age {
            inc(&self.stats.stats_dropped);
            return;
        }
        let at = OffsetDateTime::now_utc() - sample.at.elapsed();
        self.ws
            .push(auth, protocol, &sample.report, at, sample.at_once);
        if sample.at_once {
            return;
        }
        self.batch.push(
            StatsRow::new(auth, protocol, &sample.report, at),
            &self.stats,
        );
    }

    /// Posts what the batch holds, in one call.
    pub(super) async fn flush(&self) {
        let rows = self.batch.take();
        if rows.is_empty() {
            return;
        }
        let n = rows.len() as u64;
        match self.client.post_session_stats(&rows).await {
            Ok(()) => {
                self.stats.stats_sent.fetch_add(n, Ordering::Relaxed);
                self.health.ok(&self.stats);
            }
            Err(e) => {
                self.stats.stats_failed.fetch_add(n, Ordering::Relaxed);
                self.health.trouble("session-stats", Some(&e));
            }
        }
    }
}

impl StatsBridge {
    /// Stops the batch task (it posts the last batch), waiting up to
    /// `deadline`. `true` when already stopped.
    pub(super) async fn stop_flusher(&self, deadline: Duration) -> bool {
        // The guard must not live across the await (Send).
        let flusher = lock(&self.flusher).take();
        let Some((stop, task)) = flusher else {
            return true;
        };
        let _ = stop.send(());
        tokio::time::timeout(deadline, task).await.is_ok()
    }
}

/// The batch task's stop signal and handle.
pub(super) type Flusher = (oneshot::Sender<()>, tokio::task::JoinHandle<()>);

pub(super) fn spawn(ctx: &Arc<Ctx>, every: Duration) -> Flusher {
    let (stop, stopped) = oneshot::channel();
    (stop, tokio::spawn(run(ctx.clone(), every, stopped)))
}

/// Flushes every `every` until `stop` fires (or its sender is dropped),
/// then once more.
async fn run(ctx: Arc<Ctx>, every: Duration, mut stop: oneshot::Receiver<()>) {
    let mut tick = tokio::time::interval_at(tokio::time::Instant::now() + every, every);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = &mut stop => break,
            _ = tick.tick() => ctx.flush().await,
        }
    }
    ctx.flush().await;
}

#[cfg(test)]
mod tests;
