//! `switcher`: the auto scene switcher service (crate docs).
//!
//! Env: `WS_SERVER_URL`, `REST_API_URL`, `WS_SERVICE_SIGNING_JWK` (secret:
//! read, never printed) or in its place `INFISICAL_KMS_URL`, `KMS_KEY_ID`,
//! `KMS_CLIENT_ID` and `KMS_CLIENT_SECRET` (secret), `NODE_ENV` (`staging` or `production` goes into each
//! token), `SWITCHER_DRY_RUN` (default on),
//! `SWITCHER_HEALTH_LISTEN` (default `127.0.0.1:8097`, `off` disables),
//! `RUST_LOG`, `SENTRY_DSN` (empty: no crash reports), `SENTRY_RELEASE`.
//! `switcher health` probes `/health` (Docker's healthcheck).

use std::net::SocketAddr;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use reqwest::Url;
use switcher::kms::Kms;
use switcher::token::Signer;
use switcher::{Service, Timing, health, ws};
use tracing::{error, info, warn};
use tracing_subscriber::prelude::*;
use zeroize::Zeroizing;

const HEALTH_DEFAULT: &str = "127.0.0.1:8097";

fn health_addr() -> Result<Option<SocketAddr>, String> {
    let v = std::env::var("SWITCHER_HEALTH_LISTEN").unwrap_or_else(|_| HEALTH_DEFAULT.into());
    if v == "off" {
        return Ok(None);
    }
    v.parse()
        .map(Some)
        .map_err(|_| format!("SWITCHER_HEALTH_LISTEN {v:?} is not host:port"))
}

fn url(name: &str) -> Result<Url, String> {
    let v = std::env::var(name).map_err(|_| format!("{name} is not set"))?;
    Url::parse(&v).map_err(|_| format!("{name} is not a URL"))
}

fn dry_run() -> bool {
    !matches!(
        std::env::var("SWITCHER_DRY_RUN")
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "0" | "false" | "off" | "no"
    )
}

fn main() -> ExitCode {
    if std::env::args().nth(1).as_deref() == Some("health") {
        let addr = match health_addr() {
            Ok(Some(a)) => a,
            Ok(None) => return ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("{e}");
                return ExitCode::FAILURE;
            }
        };
        return match health::probe(addr, Duration::from_secs(3)) {
            Ok(body) => {
                println!("{body}");
                ExitCode::SUCCESS
            }
            Err(e) => {
                eprintln!("{e}");
                ExitCode::FAILURE
            }
        };
    }
    // Dropped last, after the runtime: it sends what is waiting.
    let reports = crash_reports::start(&crash_reports::Config::from_env("obs-auto-switcher"));
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .finish()
        .with(crash_reports::layer())
        .init();
    match &reports {
        Ok(r) => info!(on = r.on(), "crash reports"),
        Err(e) => warn!("no crash reports: {e}"),
    }
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    match rt.block_on(serve()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            error!(target: crash_reports::LOG_ONLY, "{e}");
            ExitCode::FAILURE
        }
    }
}

/// `WS_SERVICE_SIGNING_JWK`, else the key in Infisical KMS: as in
/// `@repo/service-token`, deleting the first is the change to the second.
async fn signer() -> Result<Signer, String> {
    let var = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    if let Some(jwk) = var("WS_SERVICE_SIGNING_JWK").map(Zeroizing::new) {
        return Signer::from_jwk(&jwk).map_err(|e| e.to_string());
    }
    let key = var("KMS_KEY_ID")
        .ok_or("WS_SERVICE_SIGNING_JWK is not set, and KMS_KEY_ID isn't either")?;
    let kms = Kms::new(
        &var("INFISICAL_KMS_URL").ok_or("INFISICAL_KMS_URL is not set")?,
        &key,
        var("KMS_CLIENT_ID").unwrap_or_default(),
        var("KMS_CLIENT_SECRET")
            .map(Zeroizing::new)
            .unwrap_or_default(),
    )
    .map_err(|e| e.to_string())?;
    Signer::from_kms(kms).await.map_err(|e| e.to_string())
}

async fn serve() -> Result<(), String> {
    let environment = std::env::var("NODE_ENV").unwrap_or_default();
    let signer = Arc::new(signer().await?.for_environment(&environment));
    let dry_run = dry_run();
    let health_listener = match health_addr()? {
        Some(a) => Some(
            tokio::net::TcpListener::bind(a)
                .await
                .map_err(|e| format!("SWITCHER_HEALTH_LISTEN {a}: {e}"))?,
        ),
        None => None,
    };
    let tls = tokio::task::spawn_blocking(ws::native_tls)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let service = Service {
        ws_server_url: url("WS_SERVER_URL")?,
        rest_api_url: url("REST_API_URL")?,
        signer: signer.clone(),
        dry_run,
        tls,
        health_listener,
        timing: Timing::default(),
        hook: Default::default(),
    };
    if dry_run {
        warn!("DRY RUN: decides and logs, never switches (SWITCHER_DRY_RUN=0 switches for real)");
    }
    info!(service = signer.service(), dry_run, "switcher starting");
    let mut running = switcher::start(service);
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .map_err(|e| e.to_string())?;
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = term.recv() => {}
        task = running.ended() => {
            error!(task, "a task of the switcher ended");
            return Err(format!("the {task} task ended; exiting so the container restarts"));
        }
    }
    info!("switcher stopping");
    Ok(())
}
