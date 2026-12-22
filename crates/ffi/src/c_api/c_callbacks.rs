// SPDX-License-Identifier: MIT

use super::*;

/// The C callbacks with their `user` pointer. Runs on the client thread;
/// the caller promised that `user` may be used there.
pub(super) struct CCallbacks {
    pub(super) on_feed_state: Option<FeedStateCallback>,
    pub(super) on_frame: Option<FrameCallback>,
    pub(super) on_connection: Option<ConnectionCallback>,
    pub(super) on_failure: Option<FailureCallback>,
    pub(super) user: *mut c_void,
    /// For a client from an exchanged session: the worker learns
    /// connected / lost / failed of this client first (a non-blocking
    /// channel send), then the shim's callback runs unchanged.
    pub(super) reporter: Option<Reporter>,
}

// SAFETY: `user` is only passed back to the caller's callbacks, on the
// client thread, as `swirl_core.h` documents; the core never dereferences
// it. `Reporter` is `Send`.
unsafe impl Send for CCallbacks {}

impl Callbacks for CCallbacks {
    fn on_connection(&mut self, connection: Connection) {
        if let Some(r) = &self.reporter {
            match connection {
                Connection::Connected => r.connected(),
                Connection::Lost => r.not_connected(),
                Connection::Connecting => {}
            }
        }
        if let Some(cb) = self.on_connection {
            cb(self.user, connection as c_int);
        }
    }

    fn on_feed_state(&mut self, slot: u8, state: SlotState) {
        if let Some(cb) = self.on_feed_state {
            cb(self.user, slot, state as c_int);
        }
    }

    fn on_frame(&mut self, frame: &Frame, timing: &FrameTiming) {
        if let Some(cb) = self.on_frame {
            let timing = swirl_frame_timing {
                pts_offset_us: frame.pts_offset,
                ..swirl_frame_timing::from(timing)
            };
            cb(
                self.user,
                frame.feed_id,
                frame.frame_type as c_int,
                frame.capture_ts,
                frame.data.as_ptr(),
                frame.data.len(),
                &timing,
            );
        }
    }

    fn on_failed(&mut self) {
        log::warn(
            "plugin client failed (transmit counter exhausted or an internal error); \
             it sends nothing more, and a new client needs a new session",
        );
        if let Some(r) = &self.reporter {
            r.not_connected();
        }
        if let Some(cb) = self.on_failure {
            cb(self.user);
        }
    }
}
