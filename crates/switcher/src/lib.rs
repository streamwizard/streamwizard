//! The auto scene switcher service (architecture §17.2, SWIRL-487): the
//! I/O around [`switcher_core`]. One `role=consumer` socket brings the
//! feed ([`feed`], [`ws`]); rest-api's internal routes bring configs and
//! run OBS commands and reports ([`rest`], [`obs`], [`configs`]); one
//! runner task owns every engine ([`runner`]); the status goes out on a
//! `role=bot` socket ([`status`]); `/health` reports ([`health`]).
//!
//! **Dry run** (`SWITCHER_DRY_RUN`, on unless set to `0`/`false`/`off`/
//! `no`): decides and logs, keeps its own idea of the scene, publishes
//! `streamwizard.auto_switcher_status_dry_run`, and never sends a changing
//! OBS command, a transition or a hold clear: [`rest::Rest::call`] refuses
//! everything but reads.

pub mod clock;
pub mod configs;
pub mod feed;
pub mod health;
pub mod kms;
pub mod obs;
pub mod rest;
pub mod runner;
pub mod status;
pub mod token;
pub mod ws;

use std::sync::Arc;
use std::time::Duration;

use reqwest::Url;
use rustls::ClientConfig;
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::clock::Clock;
use crate::configs::LoaderTiming;
use crate::health::Health;
use crate::rest::Rest;
use crate::runner::{CtxParts, Runner};
use crate::status::Outbox;
use crate::token::Signer;

/// Inputs waiting for the runner; a full channel holds the feed back.
const RUNNER_QUEUE: usize = 4096;
/// Config pushes waiting for the loader; more are dropped (the 5-minute
/// reload catches them).
const RELOAD_QUEUE: usize = 1024;

#[derive(Debug, Clone, Copy)]
pub struct Timing {
    pub ws: ws::Timing,
    pub loader: LoaderTiming,
    pub rest_timeout: Duration,
    /// A transition is given up this long after its first send.
    pub give_up: Duration,
    pub warning: obs::WarningBudget,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            ws: ws::Timing::default(),
            loader: LoaderTiming::default(),
            rest_timeout: rest::TIMEOUT,
            give_up: Duration::from_secs(600),
            warning: obs::WarningBudget::default(),
        }
    }
}

#[derive(Debug)]
pub struct Service {
    pub ws_server_url: Url,
    pub rest_api_url: Url,
    pub signer: Arc<Signer>,
    pub dry_run: bool,
    pub tls: Arc<ClientConfig>,
    pub health_listener: Option<TcpListener>,
    pub timing: Timing,
    #[doc(hidden)]
    pub hook: runner::TestHook,
}

/// The running service; dropping it stops every task.
pub struct Running {
    pub health: Arc<Health>,
    pub out: Arc<Outbox>,
    tasks: Vec<(&'static str, JoinHandle<()>)>,
}

impl Running {
    /// Returns the name of the first task that ended (runner, configs,
    /// feed, status, health), by a panic or otherwise. None of them ends
    /// while the service works: the caller must exit non-zero, so the
    /// container is restarted.
    pub async fn ended(&mut self) -> &'static str {
        let handles = self.tasks.iter_mut().map(|(_, h)| h);
        let (_, i, _) = futures_util::future::select_all(handles).await;
        self.tasks[i].0
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        for (_, t) in &self.tasks {
            t.abort();
        }
    }
}

/// Starts every task. Needs a tokio runtime.
pub fn start(s: Service) -> Running {
    let clock = Clock::default();
    let health = Arc::new(Health::new(s.dry_run));
    let out = Arc::new(Outbox::default());
    let mut base = s.rest_api_url;
    if !base.path().ends_with('/') {
        base.set_path(&format!("{}/", base.path()));
    }
    let rest = Rest::new(base, s.signer.clone(), s.dry_run, s.timing.rest_timeout);
    let (tx, rx) = mpsc::channel(RUNNER_QUEUE);
    let (reload_tx, reload_rx) = mpsc::channel(RELOAD_QUEUE);
    let runner = Runner::new(
        CtxParts {
            clock,
            rest: rest.clone(),
            out: out.clone(),
            health: health.clone(),
            dry_run: s.dry_run,
            give_up: s.timing.give_up,
            warning: s.timing.warning,
            hook: s.hook,
        },
        &tx,
        rx,
    );
    let dialer = ws::Dialer {
        base: s.ws_server_url,
        signer: s.signer,
        tls: s.tls,
        timing: s.timing.ws,
    };
    let reload_all = Arc::new(configs::ReloadAll::new(clock));
    let mut tasks = vec![
        ("runner", tokio::spawn(runner.run())),
        (
            "configs",
            tokio::spawn(configs::run(
                rest,
                tx.clone(),
                reload_rx,
                reload_all.clone(),
                s.timing.loader,
            )),
        ),
        (
            "feed",
            tokio::spawn(ws::run(
                dialer.clone(),
                ws::Side::Feed {
                    tx,
                    reload: reload_tx,
                    reload_all,
                    health: health.clone(),
                },
            )),
        ),
        (
            "status",
            tokio::spawn(ws::run(dialer, ws::Side::Status(out.clone()))),
        ),
    ];
    if let Some(l) = s.health_listener {
        tasks.push((
            "health",
            tokio::spawn(health::serve(l, health.clone(), clock)),
        ));
    }
    Running { health, out, tasks }
}
