//! A session's claim, authorize and release of its group (§4.3).

use super::*;

impl State {
    /// `(group, REG1 creator, claim)`; lifts the pending rate cap and
    /// gives a pending group a full pending window for the authorize.
    pub(in crate::srtla_front) fn claim(
        &mut self,
        now: Instant,
        peer: SocketAddr,
    ) -> Option<(GroupNum, Option<SocketAddr>, u64)> {
        let (group, addr) = self.lookup(peer)?;
        self.next_claim += 1;
        let g = self.groups.get_mut(&group)?;
        // Overlapping claims must not keep extending a never-authorized group.
        if g.claim == 0 {
            self.registry.restart_pending(group, now);
        }
        g.claim = self.next_claim;
        Some((group, addr, g.claim))
    }

    /// False if the group is gone (timed out during the authorize).
    pub(in crate::srtla_front) fn authorize(&mut self, group: GroupNum) -> bool {
        let Some(g) = self.groups.get_mut(&group) else {
            return false;
        };
        self.registry.authorize(group);
        g.authorized_sessions += 1;
        if let (Some(r), Some(l)) = (g.reorder.as_mut(), self.reorder) {
            r.set_config(ReorderConfig::new(l));
        }
        self.gauges();
        true
    }

    /// A session of the group ended. While another authorized session of
    /// the group is left, nothing changes but the claim. Else: authorized,
    /// the group is pending again, for the sender's SRT to reconnect
    /// through (§4.3); never authorized (refused, failed, no key), it goes,
    /// unless a newer session claimed it since.
    pub(in crate::srtla_front) fn release(
        &mut self,
        now: Instant,
        group: GroupNum,
        claim: u64,
        authorized: bool,
    ) {
        let Some(g) = self.groups.get_mut(&group) else {
            return;
        };
        if authorized {
            g.authorized_sessions = g.authorized_sessions.saturating_sub(1);
        } else if g.claim != claim {
            return;
        }
        if g.claim == claim {
            g.claim = 0;
        }
        if g.authorized_sessions > 0 {
            return;
        }
        if authorized {
            self.registry.deauthorize(group, now);
            g.window = (now, 0);
            if let (Some(r), Some(l)) = (g.reorder.as_mut(), self.reorder) {
                r.set_config(ReorderConfig::pending(l));
            }
            info!(
                group = group.0,
                "SRTLA: session of the group ended; group pending for a reconnect"
            );
        } else {
            let removed = self.registry.remove_group(group);
            self.removed(removed);
        }
        self.gauges();
    }
}
