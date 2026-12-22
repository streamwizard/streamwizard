// SPDX-License-Identifier: MIT
//! The OBS plugin's native API of the protocol (C ABI, [`c_api`] and
//! [`auth`], declared in `include/swirl_core.h`): versions, the log
//! callback, the plugin client (`swirl_client_*`, on `crates/feed-client`)
//! and the plugin session exchange (`swirl_auth_*`, on
//! `crates/plugin-auth`), for the OBS plugin (`plugins/obs`) and iOS
//! later.
//!
//! This crate is linked into the plugin, so it holds only what the plugin
//! needs (SWIRL-153): the phone side (`crates/sender` and the Android JNI
//! bridge) is `crates/phone-ffi`.
//!
//! Nothing here logs, stores or returns the session secret or the plugin
//! token; neither ever crosses into C.

pub mod auth;
pub mod c_api;
mod dev_connection;
mod log;
mod used_credentials;

pub use auth::{
    swirl_auth_get_status, swirl_auth_request, swirl_auth_start, swirl_auth_stop,
    swirl_client_start_from_session, swirl_feeds_get_status, swirl_feeds_list, swirl_feeds_request,
};
pub use c_api::{
    swirl_client_get_stats, swirl_client_set_subscriptions, swirl_client_start,
    swirl_client_start_from_file, swirl_client_stop, swirl_core_version,
    swirl_dev_connection_check, swirl_protocol_version, swirl_set_log_callback,
};
