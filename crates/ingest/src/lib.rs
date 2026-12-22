//! StreamWizard Live ingest server.
//!
//! - [`bitrate`]: server-driven bitrate control: estimator, controller
//!   and `FEEDBACK` timing per session (SWIRL-38, §4.7);
//!   [`bitrate_trace`]: its input recording and [`bitrate_replay`]: running
//!   a recording through it again offline (SWIRL-159).
//! - [`server`]: UDP receiver for the custom protocol (dispatcher, session
//!   table, caches, rate limiting) and [`live`] (one task per session);
//!   [`ratelimit`]: the invalid-packet budget, [`lookup_budget`]: the
//!   lookup budget of new session ids (SWIRL-179); [`udp_socket`]: the
//!   phone socket's receive buffer and kernel drop count, [`loop_stall`]:
//!   stalls of the event loops (SWIRL-268).
//! - [`keyring`]: phone session keys for the life of the process: derived
//!   once per session id, parked over an idle end (SWIRL-128).
//! - [`session`]: session lookup against rest-api (SWIRL-46).
//! - [`control`]: the node's control plane, rest-api and ws-server
//!   (SWIRL-421); [`stats_bridge`]: session open, 1 s stats and session
//!   end of every session through it, never blocking a session
//!   (SWIRL-139); [`ws_report`]: the ws-server socket for the 1 s stats.
//! - [`output`], [`media`]: recordings as raw Annex B and ADTS files;
//!   [`recorder`]: their writer thread per session and the size caps
//!   (SWIRL-134).
//! - [`ts`], [`srt_out`]: MPEG-TS muxing and the SRT output OBS pulls
//!   (SWIRL-20); [`frame_grid`]: the video frame grid a new source is
//!   aligned to at a hand-over of that output (SWIRL-185).
//! - [`srt_in`]: the SRT and SRTLA inputs for existing SRT senders,
//!   authorized at rest-api by stream key and relayed unchanged to the SRT output
//!   (SWIRL-87); [`ts_gate`]: the keyframe join point for their OBS
//!   callers.
//! - [`plugin`]: OBS plugin connections: subscriptions, feed state and
//!   media fan-out (SWIRL-26).
//! - [`features`]: what goes only to a phone or plugin whose build has it
//!   (SWIRL-327).
//! - [`silence`]: silent AAC frames for audio gaps in both outputs
//!   (SWIRL-97); [`skip_frame`]: H.264/HEVC skip frames for the SRT
//!   output's video outage filler (SWIRL-185).
//! - [`continuity`]: decides whether a lost frame of unknown type was
//!   video (SWIRL-97).
//! - [`trace`]: per-session packet traces.
//! - [`fake_phone`]: the phone side, for tests and local runs without the
//!   app, on the app's own sender (`crates/sender`).

pub mod bitrate;
pub mod bitrate_replay;
pub mod bitrate_trace;
pub mod config;
pub mod continuity;
pub mod control;
pub mod fake_phone;
pub mod features;
pub mod frame_grid;
pub mod health;
pub mod keyframe_policy;
pub mod keyring;
pub mod live;
pub mod lookup_budget;
pub mod loop_stall;
pub mod media;
pub mod outage;
pub mod output;
pub(crate) mod path_check;
pub mod plugin;
pub mod ratelimit;
pub mod recorder;
pub mod server;
pub mod session;
pub mod silence;
pub mod skip_frame;
pub(crate) mod srt_feed;
pub mod srt_in;
pub mod srt_out;
pub mod srtla_front;
pub mod stats_bridge;
pub mod trace;
pub mod ts;
pub mod ts_demux;
pub mod ts_gate;
pub mod udp_socket;
pub mod video_meter;
pub mod ws_report;

pub use config::ServerConfig;
pub use server::{Server, ServerError, ServerStats, StatsSnapshot};

/// This build's version, logged at the start (SWIRL-150): the image
/// build sets `SWL_INGEST_VERSION` to its tag (`sha-<commit>`); any other
/// build is `<crate version>-dev`.
pub const VERSION: &str = match option_env!("SWL_INGEST_VERSION") {
    Some(v) if !v.is_empty() => v,
    _ => concat!(env!("CARGO_PKG_VERSION"), "-dev"),
};

/// `err: source: source...`. None of this crate's errors or their sources
/// carry a secret, key or token.
pub fn error_chain(err: &dyn std::error::Error) -> String {
    let mut out = err.to_string();
    let mut source = err.source();
    while let Some(s) = source {
        out.push_str(": ");
        out.push_str(&s.to_string());
        source = s.source();
    }
    out
}
