// SPDX-License-Identifier: MIT
//! The OBS plugin's exchange client (architecture §11.2, SWIRL-223; plan
//! research note `swirl-146-plugin-authorization` §4.1 and §7): trades the
//! plugin token for a plugin session over HTTPS, renews and ends it.
//!
//! Blocking only: the [`Worker`] (part 2) runs it on one thread,
//! `swl-auth`, and decides when a request may go out, renews the session
//! and ends it at stop. The rules, each one tested:
//!
//! - HTTPS only; plain `http://` only to a literal loopback IP or with
//!   `SWL_PLUGIN_ALLOW_HTTP=1` (then a warning goes to the config's hook).
//!   Decided when the [`Client`] is built, before any connection.
//! - No redirects, no proxy from the environment, 3 s to connect and 10 s
//!   in all, answers at most 64 KiB.
//! - Token, answer body and session secret live in zeroizing buffers.
//! - Errors carry a status code or a fixed text only, never any part of a
//!   body, URL, token or secret; no `Debug` or `Display` prints one.
//!
//! The crate has no logger: the [`Client`]'s one warning goes through
//! [`Config::with_warn_hook`], the [`Worker`]'s lines through its
//! [`LogSink`].

#![forbid(unsafe_code)]

mod answer;
mod client;
mod config;
mod error;
mod token;
mod worker;

pub use answer::{Account, Feed, IngestEndpoint, Instance, MAX_FEEDS, Renewal, Session};
pub use client::Client;
pub use config::{
    Config, DEFAULT_CONNECT_TIMEOUT, DEFAULT_TOTAL_TIMEOUT, ENV_ALLOW_HTTP, ENV_API_URL,
    ENV_TOKEN_FILE, WarnHook,
};
pub use error::{
    Error, MAX_ANSWER_BYTES, MAX_RETRY_AFTER, MAX_TOKEN_FILE_BYTES, TokenError, TransportKind,
};
pub use token::{FileTokenSource, Token, TokenSource};
pub use worker::{
    CHURN_GAP_FIRST, CHURN_GAP_MAX, END_CONNECT_TIMEOUT, END_TOTAL_TIMEOUT, ERROR_WAIT_FIRST,
    ERROR_WAIT_MAX, FORBIDDEN_WAIT, Failure, FeedList, FeedsState, HEALTHY_AFTER, LogLevel,
    LogSink, RATE_LIMITED_WAIT, RENEW_MARGIN_MAX_S, RENEW_RETRY_FIRST, RENEW_RETRY_MAX, Reporter,
    STOP_WAIT, StartError, State, Status, StatusCell, TOKEN_RECHECK_WAIT, Timing, Worker,
};
