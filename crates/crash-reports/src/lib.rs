//! Sends the panics and the logged errors of our Rust services to Sentry,
//! as `@repo/sentry` does for the TypeScript ones (SWIRL-518).
//!
//! [`start`] does nothing without a DSN. With one it reports every panic,
//! and [`layer`] reports every `tracing::error!`. Warnings, traces and
//! breadcrumbs stay on this machine.
//!
//! - **No secrets.** Every text of an event goes through [`secrets::mask`]:
//!   stream keys, tokens, passphrases and IP addresses become `[secret]`
//!   and `[ip]`.
//! - **No floods.** The same error goes through 20 times a day and all
//!   errors together 200 times ([`limit`]), per process.
//! - **Not for a start that fails.** Such a process is restarted at once and
//!   counts from zero every time, so a wrong setting would use up the month.
//!   Log it with the [`LOG_ONLY`] target.
//!
//! A crash inside a C library such as libsrt is not a panic and is not
//! reported.
//!
//! The OBS plugin and the phone app must not link this crate: it brings
//! tokio and an HTTP client. Android has its own Sentry SDK.

mod clean;
mod limit;
mod log;
mod secrets;

use std::borrow::Cow;
use std::panic;
use std::sync::{Arc, Mutex, Once};
use std::time::{Duration, Instant};

use sentry::integrations::backtrace::ProcessStacktraceIntegration;
use sentry::integrations::panic::PanicIntegration;
use sentry::{ClientInitGuard, ClientOptions};

pub use crate::log::{LOG_ONLY, layer};

use crate::limit::Limiter;

/// How long [`Reports`] waits at the end for what is still being sent.
const FLUSH: Duration = Duration::from_secs(2);

/// What `@repo/sentry` accepts as an environment.
const ENVIRONMENTS: [&str; 3] = ["production", "staging", "development"];

#[derive(Debug, Clone, Default)]
pub struct Config {
    /// The project's address at Sentry; empty turns reports off.
    pub dsn: String,
    /// `production`, `staging` or `development`.
    pub environment: String,
    /// The commit this was built from; empty when it isn't known.
    pub release: String,
    /// The app's name, a tag on every event.
    pub service: &'static str,
}

impl Config {
    /// `SENTRY_DSN`, `NODE_ENV` and `SENTRY_RELEASE`, as the other apps.
    pub fn from_env(service: &'static str) -> Self {
        let var = |name: &str| std::env::var(name).unwrap_or_default();
        Self {
            dsn: var("SENTRY_DSN"),
            environment: var("NODE_ENV"),
            release: var("SENTRY_RELEASE"),
            service,
        }
    }
}

/// Keep it until the program ends: dropping it sends what is waiting, for at
/// most two seconds.
#[must_use = "dropping it stops the reports"]
pub struct Reports {
    _client: Option<ClientInitGuard>,
}

impl Reports {
    pub fn on(&self) -> bool {
        self._client.is_some()
    }
}

/// Starts the reports. Call it on the main thread before any other thread
/// starts: they take over its client. `Err` says which setting is wrong,
/// without its value.
pub fn start(config: &Config) -> Result<Reports, &'static str> {
    if config.dsn.is_empty() {
        return Ok(Reports { _client: None });
    }
    if config.dsn.parse::<sentry::types::Dsn>().is_err() {
        return Err("SENTRY_DSN is not a Sentry address");
    }
    if !ENVIRONMENTS.contains(&config.environment.as_str()) {
        return Err("NODE_ENV must be production, staging or development");
    }
    let client = sentry::init(options(config).dsn(&config.dsn));
    let service = config.service;
    sentry::configure_scope(|scope| scope.set_tag("service", service));
    report_panics();
    Ok(Reports {
        _client: Some(client),
    })
}

fn options(config: &Config) -> ClientOptions {
    let limiter = Mutex::new(Limiter::new(Instant::now()));
    let release = Some(config.release.clone()).filter(|r| !r.is_empty());
    ClientOptions::new()
        // Without the SDK's own panic hook: it holds the thread that
        // panicked until the report is sent.
        .default_integrations(false)
        .add_integration(ProcessStacktraceIntegration)
        .environment(Cow::Owned(config.environment.clone()))
        .maybe_release(release.map(Cow::Owned))
        .max_breadcrumbs(0)
        .send_default_pii(false)
        .shutdown_timeout(FLUSH)
        .before_send(move |mut event| {
            clean::event(&mut event);
            let mut limiter = limiter
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            limiter.allow(&event, Instant::now()).then_some(event)
        })
}

fn report_panics() {
    static HOOK: Once = Once::new();
    HOOK.call_once(|| {
        let next = panic::take_hook();
        let integration = Arc::new(PanicIntegration::new());
        panic::set_hook(Box::new(move |info| {
            sentry::capture_event(integration.event_from_panic_info(info));
            next(info);
        }));
    });
}

#[cfg(test)]
mod tests;
