use super::*;

impl RollingMin {
    pub(super) fn push(&mut self, v: u64, now_us: u64) {
        if now_us.saturating_sub(self.bucket_start) >= auto::BASE_BUCKET_US {
            self.prev = self.cur;
            self.cur = None;
            self.bucket_start = now_us;
        }
        self.cur = Some(self.cur.map_or(v, |c| c.min(v)));
    }

    pub(super) fn get(&self) -> Option<u64> {
        match (self.cur, self.prev) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }
}

impl AutoLink {
    pub(super) fn new(id: u8, now_us: u64) -> Self {
        Self {
            id,
            win: auto::WIN_INIT,
            base: RollingMin {
                bucket_start: now_us,
                ..RollingMin::default()
            },
            last_update_us: 0,
            nacked_seen: 0,
            last_cut_us: None,
            last_grow_us: 0,
            last_bad_us: None,
            congested_since: None,
            held_us: None,
            slow: false,
            overflow: 0,
        }
    }

    pub(super) fn congested(&self) -> bool {
        self.congested_since.is_some()
    }

    /// Free room: allowance minus what is in flight.
    pub(super) fn room(&self, v: &LinkView) -> i64 {
        self.win as i64 - v.inflight_bytes as i64
    }

    /// One update from the link's view. `best_base` is the lowest baseline
    /// of the alive links.
    pub(super) fn update(&mut self, v: &LinkView, best_base: Option<u64>, now_us: u64) {
        if self.last_update_us != 0 && now_us.saturating_sub(self.last_update_us) < auto::UPDATE_US
        {
            return;
        }
        self.last_update_us = now_us.max(1);
        if let Some(s) = v.rtt_latest_us {
            self.base.push(s, now_us);
        }
        let new_nacks = v.nacked_alone > self.nacked_seen;
        self.nacked_seen = v.nacked_alone;
        let (Some(rtt), Some(base)) = (v.rtt_now_us.or(v.srtt_us), self.base.get()) else {
            return;
        };
        let queue = rtt.saturating_sub(base);
        let high = auto::QUEUE_HIGH_MIN_US.max(base / 2);
        let slow = best_base.is_some_and(|b| rtt > b + auto::SLOW_MARGIN_US);
        self.slow = slow;
        let overflow = std::mem::take(&mut self.overflow);
        let lossy = new_nacks && v.loss_permille >= auto::LOSS_REACT_PERMILLE;
        let cap = (u64::from(v.delivered_kbps) * 1000 / 8 * auto::WIN_CAP_US / 1_000_000)
            .max(auto::WIN_INIT);
        if queue > high || slow || lossy {
            self.last_bad_us = Some(now_us);
            self.congested_since.get_or_insert(now_us);
            let gap = auto::CUT_MIN_INTERVAL_US.max(base);
            if self
                .last_cut_us
                .is_none_or(|t| now_us.saturating_sub(t) >= gap)
            {
                self.win = (self.win / 2).max(auto::WIN_MIN);
                self.last_cut_us = Some(now_us);
            }
        } else if queue < high / 2 {
            if self
                .last_bad_us
                .is_none_or(|t| now_us.saturating_sub(t) >= auto::CALM_US)
            {
                self.congested_since = None;
            }
            if !self.congested() && overflow > 0 {
                self.win = (self.win + overflow.min(self.win / 2)).min(cap);
            }
            if !self.congested()
                && now_us.saturating_sub(self.last_grow_us) >= auto::GROW_INTERVAL_US
                && (v.inflight_bytes + auto::DATAGRAM) * 4 >= self.win * 3
            {
                self.win = (self.win + (self.win / 8).max(2 * auto::DATAGRAM)).min(cap);
                self.last_grow_us = now_us;
            }
        }
        self.win = self.win.min(cap);
    }
}

impl Default for Auto {
    fn default() -> Self {
        Self::new(
            &[],
            WhenAlone::default(),
            protocol::reliability::DEFAULT_LATENCY_US,
        )
    }
}

impl Auto {
    /// With `(link_id, max %)` limits (above 100 counts as 100; a later
    /// pair for the same id wins; an id not listed has no limit) and the
    /// session's latency budget (gates the keyframe copies).
    pub fn new(limits: &[(u8, u8)], when_alone: WhenAlone, budget_us: u64) -> Self {
        let mut a = Self {
            limits: [100; 256],
            when_alone,
            links: [None; MAX_LINKS],
            failover: Failover::default(),
            lifted: false,
            capped: false,
            budget_us,
            key_copies: false,
            gate_false_since: None,
        };
        a.set_limits(limits, when_alone);
        a
    }

    pub(super) fn set_limits(&mut self, limits: &[(u8, u8)], when_alone: WhenAlone) {
        self.limits = [100; 256];
        for &(id, l) in limits {
            self.limits[usize::from(id)] = l.min(100);
        }
        self.when_alone = when_alone;
    }

    /// The limit of `link_id`, % (100: none).
    pub fn limit(&self, link_id: u8) -> u8 {
        self.limits[usize::from(link_id)]
    }

    pub fn when_alone(&self) -> WhenAlone {
        self.when_alone
    }

    /// The allowance of the link in `slot`, bytes (for tests and stats).
    pub fn allowance(&self, slot: u8) -> Option<u64> {
        self.links.get(usize::from(slot))?.map(|l| l.win)
    }

    /// Whether the link in `slot` is congested now.
    pub fn congested(&self, slot: u8) -> bool {
        self.links
            .get(usize::from(slot))
            .copied()
            .flatten()
            .is_some_and(|l| l.congested())
    }

    pub(super) fn state(&self, slot: u8) -> &AutoLink {
        self.links[usize::from(slot)]
            .as_ref()
            .expect("updated before use")
    }

    /// Whether keyframe copies are on (the NACK-rounds gate).
    pub fn key_copies(&self) -> bool {
        self.key_copies
    }

    /// The NACK-rounds gate (SWIRL-283, §4.6): on while fewer than 4 NACK
    /// rounds fit the budget, off after 5 s without.
    fn update_key_gate(&mut self, links: &[LinkView], now_us: u64) {
        let Some(rtt) = links
            .iter()
            .filter(|v| v.alive)
            .filter_map(|v| v.srtt_us)
            .max()
        else {
            self.key_copies = false;
            self.gate_false_since = None;
            return;
        };
        let (budget, rtt) = (self.budget_us as i64, rtt as i64);
        let reorder = (budget / 8).min(250_000);
        let few_rounds = budget - 2 * reorder - rtt / 2 < 4 * (rtt * 5 / 4 + reorder);
        if few_rounds {
            self.key_copies = true;
            self.gate_false_since = None;
        } else if self.key_copies {
            let since = *self.gate_false_since.get_or_insert(now_us);
            if now_us.saturating_sub(since) >= auto::KEY_GATE_HOLD_US {
                self.key_copies = false;
                self.gate_false_since = None;
            }
        }
    }

    /// Brings every link's state up to date.
    pub(super) fn update(&mut self, links: &[LinkView], now_us: u64) {
        let alive = candidates(links);
        let best_base = links
            .iter()
            .filter(|v| alive.contains(v.slot))
            .filter_map(|v| {
                self.links[usize::from(v.slot)]
                    .filter(|l| l.id == v.link_id)
                    .and_then(|l| l.base.get())
                    .or(v.rtt_latest_us)
            })
            .min();
        let mut present = LinkSet::default();
        for v in links {
            present.insert(v.slot);
            let s = &mut self.links[usize::from(v.slot)];
            if s.is_none_or(|l| l.id != v.link_id) {
                *s = Some(AutoLink::new(v.link_id, now_us));
            }
            if let Some(l) = s {
                l.update(v, best_base, now_us);
            }
        }
        for slot in 0..MAX_LINKS as u8 {
            if !present.contains(slot) {
                self.links[usize::from(slot)] = None;
            }
        }
    }

    /// Effective share limits (0..=100 per slot, of the video bytes) of
    /// the candidate links, and sets `lifted` / `capped`.
    pub(super) fn effective_limits(
        &mut self,
        links: &[LinkView],
        cands: LinkSet,
        now_us: u64,
    ) -> [u8; MAX_LINKS] {
        let mut eff = [0u8; MAX_LINKS];
        let mut sum = 0u32;
        let mut able = 0u32;
        for v in links.iter().filter(|v| cands.contains(v.slot)) {
            let l = u32::from(self.limit(v.link_id));
            sum += l;
            let unable = self
                .state(v.slot)
                .congested_since
                .is_some_and(|t| now_us.saturating_sub(t) >= auto::UNABLE_US);
            if !unable {
                able += l;
            }
            eff[usize::from(v.slot)] = l as u8;
        }
        self.lifted = false;
        self.capped = false;
        match self.when_alone {
            WhenAlone::UseFully if able < 100 => {
                self.lifted = sum < 100 || able < 100;
                for v in links.iter().filter(|v| cands.contains(v.slot)) {
                    eff[usize::from(v.slot)] = 100;
                }
            }
            WhenAlone::KeepLimit if sum < 100 => {
                // The encoder is capped to `sum` % of the maximum; each
                // link keeps its part of that.
                self.capped = true;
                for v in links.iter().filter(|v| cands.contains(v.slot)) {
                    let e = &mut eff[usize::from(v.slot)];
                    // Only 0 links alive (`sum` 0): they carry the floor.
                    *e = (u32::from(*e) * 100)
                        .checked_div(sum)
                        .map_or(100, |v| v as u8);
                }
            }
            _ => {}
        }
        eff
    }

    /// The video share check: one more datagram on `v` keeps it within
    /// `eff` % of the video bytes of the last second.
    pub(super) fn within(v: &LinkView, eff: u8, total: u64) -> bool {
        eff >= 100
            || (eff > 0
                && (v.video_bytes + auto::DATAGRAM) * 100
                    <= u64::from(eff) * (total + auto::DATAGRAM))
    }

    /// The link for one packet among `set`, in this order:
    ///
    /// 1. a calm link with free room: the most room;
    /// 2. a calm link with in flight below twice its allowance (the
    ///    demand is above the calm links' allowances: they grow by what
    ///    they had to take beyond it): the lowest in flight / allowance;
    /// 3. a congested link (not too slow) with free room: the most room;
    /// 4. any link not too slow, then any: the lowest in flight /
    ///    allowance.
    ///
    /// Ties: the lower slot.
    pub(super) fn choose(&mut self, links: &[LinkView], set: LinkSet) -> Option<u8> {
        let key = |v: &LinkView, l: &AutoLink| -> (u8, i128) {
            let room = l.room(v);
            let fill = i128::from(v.inflight_bytes) * 1_000_000 / i128::from(l.win.max(1));
            if !l.congested() && room > 0 {
                (0, -i128::from(room))
            } else if !l.congested() && fill < 2_000_000 {
                (1, fill)
            } else if !l.slow && room > 0 {
                (2, -i128::from(room))
            } else if !l.slow {
                (3, fill)
            } else {
                (4, fill)
            }
        };
        let (pick, tier) = links
            .iter()
            .filter(|v| set.contains(v.slot))
            .map(|v| {
                let (t, k) = key(v, self.state(v.slot));
                (t, k, v.slot)
            })
            .min()
            .map(|(t, _, s)| (s, t))?;
        if tier > 0 {
            for v in links.iter().filter(|v| set.contains(v.slot)) {
                if let Some(l) = self.links[usize::from(v.slot)].as_mut()
                    && !l.congested()
                    && l.room(v) <= 0
                {
                    l.overflow += auto::DATAGRAM;
                }
            }
        }
        Some(pick)
    }

    pub(super) fn best_key(&self, v: &LinkView) -> BestKey {
        (
            self.state(v.slot).congested(),
            cost(v).is_none(),
            cost(v).unwrap_or(0),
            v.slot,
        )
    }

    /// The `n` best links of `set`.
    pub(super) fn best(&self, links: &[LinkView], set: LinkSet, n: usize) -> LinkSet {
        let mut v: Vec<&LinkView> = links.iter().filter(|v| set.contains(v.slot)).collect();
        v.sort_by_key(|v| self.best_key(v));
        let mut out = LinkSet::default();
        for v in v.into_iter().take(n) {
            out.insert(v.slot);
        }
        out
    }

    /// The alive links that may carry DATA now: an effective limit above
    /// 0. A 0 % link gets nothing while its limit holds; when the limits are
    /// lifted ([`WhenAlone`]) or only 0 % links are alive, it is in.
    pub(super) fn data_links(
        &mut self,
        links: &[LinkView],
        alive: LinkSet,
        now_us: u64,
    ) -> LinkSet {
        let eff = self.effective_limits(links, alive, now_us);
        let mut set = LinkSet::default();
        for v in links.iter().filter(|v| alive.contains(v.slot)) {
            if eff[usize::from(v.slot)] > 0 {
                set.insert(v.slot);
            }
        }
        if set.is_empty() { alive } else { set }
    }

    pub(super) fn video(
        &mut self,
        key: bool,
        links: &[LinkView],
        cands: LinkSet,
        now_us: u64,
    ) -> LinkSet {
        let eff = self.effective_limits(links, cands, now_us);
        let total: u64 = links
            .iter()
            .filter(|v| cands.contains(v.slot))
            .map(|v| v.video_bytes)
            .sum();
        let mut may = LinkSet::default();
        let mut some_video = LinkSet::default();
        for v in links.iter().filter(|v| cands.contains(v.slot)) {
            let e = eff[usize::from(v.slot)];
            if e > 0 {
                some_video.insert(v.slot);
            }
            if Self::within(v, e, total) {
                may.insert(v.slot);
            }
        }
        let pick = if may.is_empty() {
            // Every link that may take video is at its limit: the one with
            // the most room of them (cannot happen with limits adding up to
            // 100 % or more, but a link must be chosen).
            self.choose(links, some_video)
        } else {
            self.choose(links, may)
        };
        let Some(pick) = pick else {
            return self
                .failover
                .route(PacketClass::Original(FrameType::VideoKey), links, now_us);
        };
        // Links the limit kept the video off although they had more room.
        let pick_room = links
            .iter()
            .find(|v| v.slot == pick)
            .map_or(0, |v| self.state(pick).room(v));
        for v in links
            .iter()
            .filter(|v| cands.contains(v.slot) && !may.contains(v.slot))
        {
            let slot = usize::from(v.slot);
            let room = self.state(v.slot).room(v);
            if room > pick_room.max(0)
                && let Some(l) = self.links[slot].as_mut()
            {
                l.held_us = Some(now_us);
            }
        }
        let mut set = LinkSet::one(pick);
        if key && self.key_copies {
            // A copy only on a calm link with free room: a congested link
            // would only queue it.
            let mut others = LinkSet(may.0 & !set.0);
            for v in links {
                let l = self.state(v.slot);
                if others.contains(v.slot) && (l.congested() || l.room(v) <= 0) {
                    others.0 &= !LinkSet::one(v.slot).0;
                }
            }
            if let Some(second) = self.best(links, others, 1).iter().next() {
                set.insert(second);
            }
        }
        set
    }
}

impl Scheduler for Auto {
    fn route(&mut self, class: PacketClass, links: &[LinkView], now_us: u64) -> LinkSet {
        if links.len() <= 1 {
            return self.failover.route(class, links, now_us);
        }
        self.update(links, now_us);
        self.update_key_gate(links, now_us);
        let alive = LinkSet(
            links
                .iter()
                .filter(|v| v.alive)
                .fold(0, |m, v| m | LinkSet::one(v.slot).0),
        );
        if alive.is_empty() {
            return self.failover.route(class, links, now_us);
        }
        match class {
            PacketClass::Original(FrameType::VideoKey) => self.video(true, links, alive, now_us),
            PacketClass::Original(FrameType::VideoDelta) => self.video(false, links, alive, now_us),
            PacketClass::Original(_) => {
                let data = self.data_links(links, alive, now_us);
                self.best(links, data, 2)
            }
            PacketClass::Retransmit => {
                let data = self.data_links(links, alive, now_us);
                self.choose(links, data).map_or(data, LinkSet::one)
            }
        }
    }

    fn primary(&mut self, links: &[LinkView], now_us: u64) -> Option<u8> {
        let filtered: Vec<LinkView> = links
            .iter()
            .filter(|v| self.limit(v.link_id) > 0)
            .copied()
            .collect();
        if filtered.iter().any(|v| v.alive) {
            self.failover.primary(&filtered, now_us)
        } else {
            self.failover.primary(links, now_us)
        }
    }

    fn rate_cap_permille(&mut self, links: &[LinkView], now_us: u64) -> Option<u32> {
        if self.when_alone != WhenAlone::KeepLimit || links.is_empty() {
            self.capped = false;
            return None;
        }
        let _ = now_us;
        let cands = candidates(links);
        let sum: u32 = links
            .iter()
            .filter(|v| cands.contains(v.slot))
            .map(|v| u32::from(self.limit(v.link_id)))
            .sum();
        self.capped = sum < 100;
        self.capped.then_some(sum * 10)
    }

    fn limit_state(&self, link_id: u8, now_us: u64) -> LimitState {
        if self.limit(link_id) >= 100 {
            return LimitState::Free;
        }
        if self.capped {
            return LimitState::Capped;
        }
        if self.lifted {
            return LimitState::Over;
        }
        let held = self.links.iter().flatten().any(|l| {
            l.id == link_id
                && l.held_us
                    .is_some_and(|t| now_us.saturating_sub(t) < auto::HELD_SHOW_US)
        });
        if held {
            LimitState::Held
        } else {
            LimitState::Free
        }
    }

    fn set_link_limits(&mut self, limits: &[(u8, u8)], when_alone: WhenAlone) {
        self.set_limits(limits, when_alone);
    }
}
