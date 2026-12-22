use super::*;

impl Default for Failover {
    fn default() -> Self {
        Self {
            current: None,
            switched_us: None,
            margin_permille: 200,
            margin_us: 10_000,
            hold_us: 2_000_000,
        }
    }
}

impl Failover {
    pub(super) fn better(&self, b: &LinkView, c: &LinkView) -> bool {
        match (cost(b), cost(c)) {
            (Some(b), Some(c)) => {
                let margin = (c.saturating_mul(self.margin_permille) / 1000).max(self.margin_us);
                b.saturating_add(margin) < c
            }
            (Some(_), None) => true,
            _ => false,
        }
    }
}

impl Scheduler for Failover {
    fn route(&mut self, class: PacketClass, links: &[LinkView], now_us: u64) -> LinkSet {
        match class {
            PacketClass::Original(FrameType::VideoKey | FrameType::VideoDelta) => self
                .primary(links, now_us)
                .map_or_else(|| candidates(links), LinkSet::one),
            _ => candidates(links),
        }
    }

    fn primary(&mut self, links: &[LinkView], now_us: u64) -> Option<u8> {
        let cands = candidates(links);
        let best = links
            .iter()
            .filter(|v| cands.contains(v.slot))
            .min_by_key(|v| (cost(v).is_none(), cost(v).unwrap_or(0), v.slot))?;
        let cur = self.current.and_then(|(slot, id)| {
            links
                .iter()
                .find(|v| v.slot == slot && v.link_id == id && cands.contains(slot))
        });
        let pick = match cur {
            None => best,
            Some(c)
                if best.slot != c.slot
                    && self.better(best, c)
                    && self
                        .switched_us
                        .is_none_or(|t| now_us.saturating_sub(t) >= self.hold_us) =>
            {
                best
            }
            Some(c) => c,
        };
        if self.current != Some((pick.slot, pick.link_id)) {
            // The hold counts only between measured links: a pick made
            // before any RTT sample is replaced as soon as one exists.
            self.switched_us = cost(pick).map(|_| now_us);
        }
        self.current = Some((pick.slot, pick.link_id));
        Some(pick.slot)
    }
}
