// SPDX-License-Identifier: MIT
//! Plugin side of a StreamWizard Live plugin connection (architecture
//! §5.3, §11): the OBS plugin's end, what `crates/ffi` exposes as the C API
//! (`swirl_client_*`).
//!
//! - [`downlink`]: the sans-IO core: heartbeat, subscription set resent
//!   until echoed, feed state and released frames as [`Event`]s, keyframe
//!   requests after a lost video frame or on request, and each frame's
//!   timing from the ingest's `CLOCK_MAP` ([`clock_map`], SWIRL-101).
//! - [`Client`]: a blocking driver around it: one client thread that owns
//!   the state and the socket, plus a receive thread. Callbacks run on the
//!   client thread.
//!
//! No tokio, HTTP client or libsrt, so it links into the OBS plugin on
//! Linux and Windows.

pub mod clock_map;
pub mod downlink;
mod driver;

pub use downlink::{
    Connection, Downlink, DownlinkConfig, DownlinkError, DownlinkStats, Event, FrameClock,
};
pub use driver::{
    Callbacks, Client, ClientConfig, ClientStats, FrameTiming, NoCallbacks, RunState, StartError,
    Stopped, SubscribeError, resolve,
};
pub use protocol::{
    CAP_PTS_OFFSET, Frame, FrameType, Invalid, OutputKey, ReliabilityConfig, SESSION_SECRET_LEN,
    SlotState, Subscription,
};
