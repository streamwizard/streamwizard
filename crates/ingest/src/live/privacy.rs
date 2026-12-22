//! The phone's privacy button (SWIRL-441): `CMD_PRIVACY` to the session's
//! [`PrivacyPoster`], which asks rest-api to switch the cloud OBS. Copies
//! (and late ones) carry a `change` no higher than the last one seen and
//! are dropped here, so a new report after a gap never posts again.

use super::*;

impl Live {
    pub(super) fn on_privacy(&mut self, payload: &[u8]) {
        let Some(cmd) = PrivacyCmd::from_payload(payload) else {
            debug!(session = %self.id, "phone privacy: malformed, ignored");
            return;
        };
        if cmd.change <= self.privacy_change {
            return;
        }
        self.privacy_change = cmd.change;
        let on = cmd.scene.is_some();
        // Debug: each new change would be a line; the poster logs its posts.
        debug!(session = %self.id, on, change = cmd.change, "privacy from the phone");
        // `start_report` made the poster before this packet was handled.
        if let Some(p) = &self.privacy {
            p.set(cmd.scene);
        }
    }
}
