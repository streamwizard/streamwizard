//! The open of a session whose sender got in on a remembered approval
//! ([`approvals`](super::approvals)): asked again until rest-api answers.
//! Until then the stream runs without an `ingest_sessions` row, so nothing
//! is reported about it.

use tokio::sync::oneshot;
use tracing::Instrument;

use super::*;
use crate::control::Authorization;
use crate::stats_bridge::{RETRY_FIRST, RETRY_MAX};

type Answer = Result<Authorization, ControlError>;

pub(super) struct LateOpen(oneshot::Receiver<Answer>);

impl LateOpen {
    pub(super) fn start(shared: &Shared, req: AuthorizeRequest) -> Self {
        let (tx, rx) = oneshot::channel();
        let ask = run(shared.control.clone(), req, tx);
        shared
            .runtime
            .spawn(ask.instrument(tracing::Span::current()));
        Self(rx)
    }

    /// rest-api's answer, once.
    pub(super) fn poll(&mut self) -> Option<Answer> {
        self.0.try_recv().ok()
    }

    /// Stops asking. A session that was opened and not polled yet: it needs
    /// its end.
    pub(super) fn stop(mut self) -> Option<Authorization> {
        self.0.close();
        self.poll()?.ok()
    }
}

async fn run(control: Arc<StatsBridge>, req: AuthorizeRequest, mut tx: oneshot::Sender<Answer>) {
    let mut wait = RETRY_FIRST;
    let answer = loop {
        tokio::select! {
            () = tx.closed() => return,
            () = tokio::time::sleep(wait) => wait = (wait * 2).min(RETRY_MAX),
        }
        // Never cancelled half-way: it may open the session.
        match control.client().open_ingest_session(&req).await {
            Err(e) if e.is_unanswered() => {}
            answer => break answer,
        }
    };
    // The sender went meanwhile.
    if let Err(Ok(auth)) = tx.send(answer) {
        control.authorized(auth, req.protocol).end(None, None);
    }
}
