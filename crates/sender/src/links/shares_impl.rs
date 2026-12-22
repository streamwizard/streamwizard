use super::*;

impl Shares {
    /// From `(link_id, share)` pairs. A share above [`MAX_SHARE`] counts as
    /// [`MAX_SHARE`]; a later pair for the same id replaces an earlier one.
    pub fn new(shares: &[(u8, u8)]) -> Self {
        let mut s = [0u8; 256];
        for &(id, share) in shares {
            s[usize::from(id)] = share.min(MAX_SHARE);
        }
        Self {
            shares: s,
            credit: [0; MAX_LINKS],
            eligible: [None; MAX_LINKS],
            failover: Failover::default(),
        }
    }

    /// The share set for `link_id` (0: none).
    pub fn share(&self, link_id: u8) -> u8 {
        self.shares[usize::from(link_id)]
    }

    /// The links that may carry video, per slot.
    pub(super) fn eligible(&self, links: &[LinkView]) -> [Option<(u8, u8)>; MAX_LINKS] {
        let mut e = [None; MAX_LINKS];
        for v in links {
            let share = self.share(v.link_id);
            if v.alive
                && share > 0
                && let Some(slot) = e.get_mut(usize::from(v.slot))
            {
                *slot = Some((v.link_id, share));
            }
        }
        e
    }

    /// One video packet: the slot with the most credit. `e` has at least
    /// one eligible link.
    pub(super) fn next_video(&mut self, e: [Option<(u8, u8)>; MAX_LINKS]) -> Option<u8> {
        if e != self.eligible {
            self.eligible = e;
            self.credit = [0; MAX_LINKS];
        }
        let mut total = 0i64;
        let mut pick: Option<usize> = None;
        for (slot, entry) in e.iter().enumerate() {
            let Some((_, share)) = *entry else { continue };
            total += i64::from(share);
            self.credit[slot] += i64::from(share);
            if pick.is_none_or(|p| self.credit[slot] > self.credit[p]) {
                pick = Some(slot);
            }
        }
        let p = pick?;
        self.credit[p] -= total;
        Some(p as u8)
    }
}

impl Scheduler for Shares {
    fn route(&mut self, class: PacketClass, links: &[LinkView], now_us: u64) -> LinkSet {
        if let PacketClass::Original(FrameType::VideoKey | FrameType::VideoDelta) = class {
            match self.next_video(self.eligible(links)) {
                Some(slot) => return LinkSet::one(slot),
                // No eligible link: the failover rule; the credits start
                // again when a link is eligible.
                None => self.eligible = [None; MAX_LINKS],
            }
        }
        self.failover.route(class, links, now_us)
    }

    fn primary(&mut self, links: &[LinkView], now_us: u64) -> Option<u8> {
        let e = self.eligible(links);
        let Some(top) = e.iter().flatten().map(|&(_, s)| s).max() else {
            return self.failover.primary(links, now_us);
        };
        let mut best = [links[0]; MAX_LINKS];
        let mut n = 0;
        for v in links {
            if e.get(usize::from(v.slot))
                .copied()
                .flatten()
                .is_some_and(|(_, s)| s == top)
                && n < MAX_LINKS
            {
                best[n] = *v;
                n += 1;
            }
        }
        self.failover.primary(&best[..n], now_us)
    }
}
