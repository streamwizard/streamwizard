//! `switcher`: the auto scene switcher service (crate docs).
//!
//! Env: `WS_SERVER_URL`, `REST_API_URL`, `WS_SERVICE_SIGNING_JWK` (secret:
//! read, never printed), `NODE_ENV` (`staging` or `production` goes into each
//! token), `SWITCHER_DRY_RUN` (default on),
//! `SWITCHER_HEALTH_LISTEN` (default `127.0.0.1:8097`, `off` disables),
//! `RUST_LOG`. `switcher health` probes `/health` (Docker's healthcheck).

use std::net::SocketAddr;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use reqwest::Url;
use switcher::token::Signer;
use switcher::{Service, Timing, health, ws};
use tracing::{error, info, warn};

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
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    match rt.block_on(serve()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            error!("{e}");
            ExitCode::FAILURE
        }
    }
}

async fn serve() -> Result<(), String> {
    let jwk = std::env::var("WS_SERVICE_SIGNING_JWK")
        .map_err(|_| "WS_SERVICE_SIGNING_JWK is not set".to_owned())?;
    let environment = std::env::var("NODE_ENV").unwrap_or_default();
    let signer = Signer::from_jwk(&jwk)
        .map_err(|e| e.to_string())?
        .for_environment(&environment);
    let signer = Arc::new(signer);
    drop(jwk);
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
            return Err(format!("the {task} task ended; exiting so the container restarts"));
        }
    }
    info!("switcher stopping");
    Ok(())
}
