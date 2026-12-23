//! Link and group timeouts and removal (wire notes B5; design §4.3).

use std::time::Instant;

use super::{GroupEnd, GroupNum, Registry, Removed};

impl Registry {
    /// Removes silent links and dead groups. Call about once a second.
    pub fn poll(&mut self, now: Instant) -> Vec<Removed> {
        let mut out = Vec::new();
        let c = &self.config;
        let mut dead = Vec::new();
        for (&num, g) in &mut self.groups {
            g.links.retain(|l| {
                let keep = now.saturating_duration_since(l.last_seen) < c.link_timeout;
                if !keep {
                    self.addrs.remove(&l.addr);
                    out.push(Removed::Link {
                        group: num,
                        link: l.clone(),
                    });
                }
                keep
            });
            let since = |t| now.saturating_duration_since(t);
            let pending_over = match g.first_srt {
                // The pending clock runs from the first SRT packet (B9).
                Some(t) => since(t) >= c.pending_timeout,
                // Before it, the links' keepalives keep the group.
                None => {
                    since(g.last_seen) >= c.pending_timeout || since(g.created_at) >= c.pending_max
                }
            };
            if !g.authorized && pending_over {
                dead.push((num, GroupEnd::PendingTimeout));
            } else if now.saturating_duration_since(g.last_seen) >= c.idle_timeout {
                dead.push((num, GroupEnd::Idle));
            }
        }
        for (num, reason) in dead {
            self.remove(num, reason, &mut out);
        }
        self.create_full_at.retain(|_, full_at| *full_at > now);
        out
    }

    /// Removes a group and its links, for example after a refused
    /// authorize (design §4.3). Empty if the group is gone.
    pub fn remove_group(&mut self, group: GroupNum) -> Vec<Removed> {
        let mut out = Vec::new();
        self.remove(group, GroupEnd::Closed, &mut out);
        out
    }

    pub(super) fn remove(&mut self, num: GroupNum, reason: GroupEnd, out: &mut Vec<Removed>) {
        let Some(g) = self.groups.remove(&num) else {
            return;
        };
        self.ids.remove(&g.id);
        for link in g.links {
            self.addrs.remove(&link.addr);
            out.push(Removed::Link { group: num, link });
        }
        out.push(Removed::Group { group: num, reason });
    }
}
