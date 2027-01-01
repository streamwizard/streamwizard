use std::process::ExitCode;

use std::net::SocketAddr;
use std::time::Duration;

use ingest::error_chain;
use ingest::health;
use ingest::session::{SessionClient, SessionId};
use ingest::{Server, ServerConfig};
use time::format_description::well_known::Rfc3339;
use tracing_subscriber::prelude::*;

const USAGE: &str = "usage: ingest                         print the version banner
       ingest serve                   run the UDP receiver, the SRT output and
                                      the plugin socket for OBS until Ctrl-C
                                      env: SWL_REST_API_URL, SWL_NODE_API_KEY,
                                      SWL_LISTEN (0.0.0.0:7000),
                                      SWL_OUTPUT_DIR (./recordings),
                                      SWL_TRACE_DIR (off), SWL_LATENCY_MS (2000),
                                      SWL_RECORD (0), SWL_RECORD_MAX_SESSION_MIB (4096),
                                      SWL_RECORD_MAX_TOTAL_MIB (20480),
                                      SWL_SRT_OUTPUT (127.0.0.1:9000, off),
                                      SWL_SRT_EGRESS_LATENCY_MS (300),
                                      SWL_STATS_INTERVAL_MS (10000, 0 = off),
                                      SWL_PLUGIN_LISTEN (127.0.0.1:7001, off),
                                      SWL_PLUGIN_DEV_SESSIONS (unset; local dev only),
                                      SWL_PLUGIN_LATENCY_MS (300),
                                      SWL_BITRATE_CONTROL (1),
                                      SWL_BITRATE_MAX_KBPS (6000),
                                      SWL_BITRATE_MIN_KBPS (500),
                                      SWL_BITRATE_START_KBPS (2500),
                                      SWL_BITRATE_DISPERSION_RAMP (1),
                                      SWL_BITRATE_FIXED_KBPS (unset = off;
                                        floor..=ceiling: send this target, the
                                        controller only logs its cuts),
                                      SWL_BITRATE_TRACE_DIR (off; bitrate control
                                        input recording for the replay tool),
                                      SWL_SRT_INPUT (off; SRT senders),
                                      SWL_SRTLA_INPUT (off; behind srtla_rec),
                                      SWL_SRTLA_LISTEN (off; built-in SRTLA
                                        front, public UDP address),
                                      SWL_SRTLA_REORDER (1; 0 = arrival order),
                                      SWL_SRT_INGRESS_LATENCY_MS (4000),
                                      SWL_SRT_LOSSMAXTTL (0), SWL_SRTLA_LOSSMAXTTL (40),
                                      SWL_SRT_INPUT_MAX_SESSIONS (64),
                                      SWL_SRT_INPUT_MAX_PENDING (16),
                                      SWL_SRT_INPUT_MAX_PENDING_PER_SOURCE (4),
                                      SWL_SRT_INPUT_MAX_PER_ACCOUNT (2),
                                      SWL_SRT_KEYFRAME_GATE (1),
                                      SWL_HEALTH_LISTEN (127.0.0.1:8091, off;
                                        GET /health, plain HTTP: keep private),
                                      RUST_LOG (info),
                                      SENTRY_DSN (off; crash reports), then
                                        NODE_ENV (production, staging or
                                        development)
       ingest health [--json]         GET /health of SWL_HEALTH_LISTEN (Docker
                                      healthcheck): exit 0 healthy, 1 hung or
                                      unreachable, 2 usage; --json prints the
                                      body when healthy (sessions_running:
                                      sessions running now)
       ingest check-session <id>      look up a session on rest-api (dev)
                                      <id>: 16 lowercase hex characters
                                      env: SWL_REST_API_URL, SWL_NODE_API_KEY
                                      exit: 0 valid, 1 not found or error, 2 usage";

fn banner(name: &str, version: &str, protocol_version: u8) -> String {
    format!("{name} {version} (protocol v{protocol_version})")
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [] => {
            println!(
                "{}",
                banner(
                    env!("CARGO_PKG_NAME"),
                    ingest::VERSION,
                    protocol::PROTOCOL_VERSION
                )
            );
            ExitCode::SUCCESS
        }
        [cmd] if cmd == "serve" => serve(),
        [cmd] if cmd == "health" => health_check(false),
        [cmd, flag] if cmd == "health" && flag == "--json" => health_check(true),
        [cmd, id] if cmd == "check-session" => check_session(id),
        _ => {
            eprintln!("{USAGE}");
            ExitCode::from(2)
        }
    }
}

/// Keep the result until the process ends: dropping it sends what is waiting.
fn init_logging() -> Option<crash_reports::Reports> {
    let reports = crash_reports::start(&crash_reports::Config {
        release: ingest::VERSION.to_owned(),
        ..crash_reports::Config::from_env("ingest")
    });
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stderr)
        .finish()
        .with(crash_reports::layer())
        .init();
    reports
        .inspect(|r| tracing::info!(on = r.on(), "crash reports"))
        .inspect_err(|e| tracing::warn!("no crash reports: {e}"))
        .ok()
}

/// Runs the receiver until Ctrl-C, then flushes every session.
fn serve() -> ExitCode {
    let _reports = init_logging();
    tracing::info!(version = ingest::VERSION, "ingest starting");
    // Before any listener: a libsrt that is not 1.5.x is refused (the
    // bindings' struct layouts are for 1.5). The version alone does not show
    // a distribution's security fixes; the image build checks the package
    // version (infra/docker/ingest/Dockerfile, SWIRL-203).
    match srt::check_version() {
        Ok((major, minor, patch)) => {
            tracing::info!(libsrt = %format_args!("{major}.{minor}.{patch}"), "libsrt version");
        }
        Err(e) => {
            eprintln!("error: {e}");
            return ExitCode::FAILURE;
        }
    }
    let config = match ServerConfig::from_env() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("error: {}", error_chain(&e));
            return ExitCode::from(2);
        }
    };
    let client = match SessionClient::from_env() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("error: {}", error_chain(&e));
            return ExitCode::from(2);
        }
    };
    let health_listen = match health::listen_from_lookup(|v| std::env::var(v).ok()) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("error: {}", error_chain(&e));
            return ExitCode::from(2);
        }
    };
    tracing::info!("{}", settings_line(&config, &client, health_listen));
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("error: failed to start the async runtime: {e}");
            return ExitCode::FAILURE;
        }
    };
    runtime.block_on(async {
        // Before bind, so no session of this run exists yet (SWIRL-428).
        // The version report (once per start: the version is fixed per
        // build, SWIRL-425) runs alongside, so it adds no start-up delay.
        let (ended, reported) = tokio::join!(
            client.end_open_sessions(),
            client.report_version(ingest::VERSION)
        );
        match ended {
            Ok(n) => tracing::info!(
                ended = n,
                "closed this node's sessions left open by an earlier run"
            ),
            Err(e) => tracing::warn!(
                error = %error_chain(&e),
                "could not close sessions left open by an earlier run; starting anyway"
            ),
        }
        match reported {
            Ok(()) => tracing::info!(version = ingest::VERSION, "reported this build's version"),
            Err(e) => tracing::warn!(
                error = %error_chain(&e),
                "could not report this build's version; starting anyway"
            ),
        }
        let server = match Server::bind(config, client).await {
            Ok(s) => s,
            Err(e) => {
                eprintln!("error: {}", error_chain(&e));
                return ExitCode::FAILURE;
            }
        };
        if let Some(addr) = health_listen {
            let listener = match tokio::net::TcpListener::bind(addr).await {
                Ok(l) => l,
                Err(e) => {
                    eprintln!("error: health endpoint {addr}: {e}");
                    return ExitCode::FAILURE;
                }
            };
            let bound = listener.local_addr().unwrap_or(addr);
            tracing::info!(addr = %bound, "health endpoint listening (GET /health)");
            tokio::spawn(health::serve(
                listener,
                server.stats(),
                server.control_stats(),
            ));
        }
        let shutdown = shutdown_signal();
        match server.run(shutdown).await {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                tracing::error!(error = %error_chain(&e), "the ingest stopped");
                ExitCode::FAILURE
            }
        }
    })
}

/// The start-up line: version and every effective setting. The configs'
/// `Debug` redacts the node API key, and the URL cannot carry credentials
/// (refused when parsed).
fn settings_line(
    config: &ServerConfig,
    client: &SessionClient,
    health: Option<SocketAddr>,
) -> String {
    let health = health.map_or_else(|| "off".to_owned(), |a| a.to_string());
    format!(
        "{} starting; health {health}; {client:?}; {config:?}",
        banner(
            env!("CARGO_PKG_NAME"),
            env!("CARGO_PKG_VERSION"),
            protocol::PROTOCOL_VERSION
        )
    )
}

/// `ingest health [--json]`: one `GET /health` against `SWL_HEALTH_LISTEN`;
/// `json` prints the body of a healthy answer.
fn health_check(json: bool) -> ExitCode {
    let addr = match health::listen_from_lookup(|v| std::env::var(v).ok()) {
        Ok(Some(a)) => health::local(a),
        Ok(None) => {
            eprintln!(
                "error: the health endpoint is off ({})",
                health::ENV_HEALTH_LISTEN
            );
            return ExitCode::from(2);
        }
        Err(e) => {
            eprintln!("error: {}", error_chain(&e));
            return ExitCode::from(2);
        }
    };
    match health::probe(addr, Duration::from_secs(3)) {
        Ok(body) => {
            if json {
                println!("{body}");
            }
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("unhealthy: {e}");
            ExitCode::FAILURE
        }
    }
}

/// Resolves on SIGINT (Ctrl-C) or SIGTERM (`docker stop`, systemd, k8s):
/// both end every session and flush recordings and traces. A signal whose
/// handler cannot be installed is ignored; with neither, this never
/// resolves and the process runs until killed.
async fn shutdown_signal() {
    let ctrl_c = async {
        if tokio::signal::ctrl_c().await.is_err() {
            std::future::pending::<()>().await;
        }
    };
    #[cfg(unix)]
    let terminate = async {
        use tokio::signal::unix::{SignalKind, signal};
        match signal(SignalKind::terminate()) {
            Ok(mut sigterm) => {
                sigterm.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = ctrl_c => tracing::info!("SIGINT received, shutting down"),
        () = terminate => tracing::info!("SIGTERM received, shutting down"),
    }
}

/// Dev check: looks a session up and prints only its validity, protocol
/// version, times and latency budget. Never prints the secret, the node
/// key or user ids.
fn check_session(raw_id: &str) -> ExitCode {
    let Ok(id) = raw_id.parse::<SessionId>() else {
        eprintln!("invalid session id: expected 16 lowercase hex characters, not all zero");
        return ExitCode::from(2);
    };

    let client = match SessionClient::from_env() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("session {id}: error: {}", error_chain(&e));
            return ExitCode::FAILURE;
        }
    };

    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("session {id}: error: failed to start the async runtime: {e}");
            return ExitCode::FAILURE;
        }
    };

    match runtime.block_on(client.lookup(id)) {
        Ok(Some(session)) => {
            let expires = session
                .expires_at
                .format(&Rfc3339)
                .unwrap_or_else(|_| "<unformattable>".to_owned());
            let created = session.created_at.map_or_else(
                || "<missing>".to_owned(),
                |c| {
                    c.format(&Rfc3339)
                        .unwrap_or_else(|_| "<unformattable>".to_owned())
                },
            );
            let latency = session
                .latency_ms
                .map_or_else(|| "<missing>".to_owned(), |ms| format!("{ms} ms"));
            println!(
                "session {id}: valid, protocol v{}, created {created}, expires {expires}, \
                 latency {latency}",
                session.protocol_version
            );
            ExitCode::SUCCESS
        }
        Ok(None) => {
            println!("session {id}: not found");
            ExitCode::FAILURE
        }
        Err(e) => {
            eprintln!("session {id}: error: {}", error_chain(&e));
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn banner_formats_fields() {
        assert_eq!(banner("ingest", "0.1.0", 1), "ingest 0.1.0 (protocol v1)");
    }

    /// The start-up line from an environment full of secrets shows the
    /// settings and none of the secrets.
    #[test]
    fn settings_line_has_no_secrets() {
        let node_key = "node-key-6f1c9e2a";
        let env = |v: &str| {
            let value = match v {
                "SWL_LATENCY_MS" => "2500",
                _ => return None,
            };
            Some(value.to_owned())
        };
        let config = ServerConfig::from_lookup(env).unwrap();
        let client = SessionClient::new("https://rest-api.example", node_key).unwrap();
        let line = settings_line(&config, &client, "127.0.0.1:8091".parse().ok());
        assert!(!line.contains(node_key), "{line}");
        for shown in [
            concat!("ingest ", env!("CARGO_PKG_VERSION"), " (protocol v"),
            "health 127.0.0.1:8091",
            "https://rest-api.example",
            "latency_us: 2500000",
            "srt_latency: 300ms",
            "[REDACTED]",
        ] {
            assert!(line.contains(shown), "{shown} missing: {line}");
        }
    }
}
