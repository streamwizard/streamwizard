//! Decisions of the auto scene switcher (architecture §17), sans-IO: no
//! clock, no I/O, no async, no logging.
//!
//! One [`Engine`] per user: [`Engine::handle`] takes an [`Input`] and
//! returns [`Effect`]s; results of effects come back as inputs.
//! [`Engine::next_deadline`] says when to tick it. The service around it is
//! `crates/switcher` (phase 4). [`sim`] drives an engine against an instant
//! fake OBS, for tests and the replay tool.
//!
//! What the service must guarantee:
//!
//! - **One clock.** `now` is milliseconds on one clock that never runs
//!   backwards (a smaller `now` is taken as the last one). A hold's
//!   `expires_at_ms` is on the same clock: convert the wall time with it.
//! - **One answer per effect where possible**, with the effect's `id`:
//!   [`Input::SceneRead`] for [`Effect::ReadScene`], [`Input::CommandDone`]
//!   for the other OBS commands, [`Input::ReportDone`] for reports. An
//!   effect without an answer after 15 s counts as failed (`Unreachable`)
//!   and is retried; an answer after that is ignored, so it is harmless.
//! - **Transitions in order**, one at a time, as the engine emits them.
//!   The engine's `id` is its own counter; the service maps it to the UUID
//!   `transition_id` that rest-api deduplicates by, and keeps that mapping
//!   for retries of the same `id`.
//! - **`ingest_stats` as [`Input::Sample`], `ingest_stats_now` as
//!   [`Input::SampleNow`]** (they differ in how time counts).
//! - **Every `obs_scene_changed`** of the user's OBS as
//!   [`Input::SceneChanged`], and the feed's state as [`Input::FeedUp`] /
//!   [`Input::FeedDown`] (the engine starts with the feed up).
//! - **Outages outlive the service**: [`Effect::StoreOutage`] is kept
//!   somewhere a restart does not touch, and handed to a new engine as
//!   [`Input::Outage`] right after its first config.
//! - **[`Engine::node_path`] before every [`Engine::handle`]**, from the
//!   samples of all users.

mod engine;
mod health;
mod settings;
mod signals;
pub mod sim;
mod sources;

pub use engine::{
    ActualScene, ChatNotice, CmdError, Effect, EndReason, Engine, Input, Mode, Outage, Reason,
    Session, Signal, SignalStatus, Status, Transition,
};
pub use health::{NodePath, Progress, Toward, Verdict};
pub use settings::{Config, Hold, Kind, MAX_LIVE_SCENES, SceneRef, Settings};
pub use signals::{FeedState, Sample};
