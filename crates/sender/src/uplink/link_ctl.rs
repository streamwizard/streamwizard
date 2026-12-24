use super::*;

impl Uplink {
    // -- Links (SWIRL-201) ----------------------------------------------

    /// Adds a link (its own `link_id` in every header, its own probes and
    /// RTT, alive once heard from). Announce it with [`Self::hello_on`].
    pub fn add_link(&mut self, link_id: u8, kind: LinkKind) -> Result<(), LinkError> {
        if self.slot_of(link_id).is_some() {
            return Err(LinkError::Exists(link_id));
        }
        let Some(slot) = self.links.iter().position(Option::is_none) else {
            return Err(LinkError::TooMany);
        };
        // Originals of an earlier link in this slot are not this one's.
        self.flight.clear_slot(slot as u8);
        self.pacer.forget_slot(slot as u8);
        self.blocked.remove(slot as u8);
        let initial = self.sender.config().initial_rtt_us;
        self.links[slot] = Some(Link::new(link_id, kind, initial));
        Ok(())
    }

    /// Removes a link; the last one cannot be removed (`false`).
    pub fn remove_link(&mut self, link_id: u8) -> bool {
        match self.slot_of(link_id) {
            Some(slot) if self.link_count() > 1 => {
                self.standby_on_remove(slot);
                self.links[usize::from(slot)] = None;
                self.ready.retain(|o| o.link_id != link_id);
                true
            }
            _ => false,
        }
    }

    /// The link ids, in slot order.
    pub fn link_ids(&self) -> Vec<u8> {
        self.links.iter().flatten().map(|l| l.id).collect()
    }

    pub fn link_count(&self) -> usize {
        self.links.iter().flatten().count()
    }

    /// Replaces the scheduling policy (default [`Auto`], which with one
    /// link is [`crate::links::Failover`]).
    pub fn set_scheduler(&mut self, scheduler: Box<dyn Scheduler>) {
        self.scheduler = scheduler;
    }

    /// Manual link shares (SWIRL-212): `(link_id, share 0..=100)` pairs
    /// split the video by [`Shares`] from the next packet on; a link id
    /// not listed gets no video. Empty: back to [`Auto`] with the limits
    /// of [`Self::set_link_limits`]. Either way the scheduler starts fresh
    /// (replaces one set by [`Self::set_scheduler`]).
    pub fn set_link_shares(&mut self, shares: &[(u8, u8)]) {
        self.standby.manual_shares = !shares.is_empty();
        self.scheduler = if shares.is_empty() {
            Box::new(Auto::new(
                &self.limits,
                self.when_alone,
                self.sender.config().latency_us,
            ))
        } else {
            Box::new(Shares::new(shares))
        };
    }

    /// Per-link limits (SWIRL-37): `(link_id, max % 0..=100)` of the video
    /// bytes per link (100 or not listed: none; 0: no video) and what
    /// happens when the other links are gone ([`WhenAlone`]). Applies to
    /// the next packets; [`Auto`] keeps its per-link state. Kept while
    /// manual shares are on and used again when they are cleared.
    pub fn set_link_limits(&mut self, limits: &[(u8, u8)], when_alone: WhenAlone) {
        self.limits = limits.to_vec();
        self.when_alone = when_alone;
        self.scheduler.set_link_limits(limits, when_alone);
    }

    /// The highest video bitrate the links may carry, as a share of the
    /// session's maximum bitrate in 0.1 % (`None`: no cap; only with
    /// [`WhenAlone::KeepLimit`] when the alive links' limits add up to
    /// less than 100 %).
    pub fn rate_cap_permille(&mut self, now_us: u64) -> Option<u32> {
        self.build_views(now_us);
        self.scheduler.rate_cap_permille(&self.views, now_us)
    }

    /// A link not heard from for `link_us` is dead while another is alive;
    /// the one heard from last stays alive up to `idle_us`.
    pub fn set_link_timeouts(&mut self, link_us: u64, idle_us: u64) {
        self.link_timeout_us = link_us.max(1);
        self.idle_timeout_us = idle_us.max(self.link_timeout_us);
    }

    pub(super) fn slot_of(&self, link_id: u8) -> Option<u8> {
        self.links
            .iter()
            .position(|l| l.as_ref().is_some_and(|l| l.id == link_id))
            .map(|s| s as u8)
    }

    pub(super) fn link(&self, slot: u8) -> Option<&Link> {
        self.links.get(usize::from(slot)).and_then(Option::as_ref)
    }

    pub(super) fn link_mut(&mut self, slot: u8) -> Option<&mut Link> {
        self.links
            .get_mut(usize::from(slot))
            .and_then(Option::as_mut)
    }

    pub(super) fn first_slot(&self) -> u8 {
        self.links.iter().position(Option::is_some).unwrap_or(0) as u8
    }

    /// The slot heard from most recently.
    pub(super) fn latest_slot(&self) -> Option<u8> {
        self.links
            .iter()
            .enumerate()
            .filter_map(|(s, l)| Some((self.proof(l.as_ref()?)?, std::cmp::Reverse(s))))
            .max()
            .map(|(_, std::cmp::Reverse(s))| s as u8)
    }

    /// When the link last proved working. With two or more links only a
    /// round trip over it counts (a reply to a probe sent on it: its own
    /// probes, or the session's on the primary link), not packets the
    /// ingest sends on its own (probe requests, ACK, NACK, FEEDBACK: they
    /// may answer another link's traffic, and only show the way back).
    /// With one link any authentic datagram counts, as before SWIRL-201.
    pub(super) fn proof(&self, l: &Link) -> Option<u64> {
        if self.link_count() >= 2 {
            l.last_rt_us
        } else {
            l.last_rx_us
        }
    }

    pub(super) fn alive_slot(&self, slot: u8, latest: Option<u8>, now_us: u64) -> bool {
        let Some(t) = self.link(slot).and_then(|l| self.proof(l)) else {
            return false;
        };
        let age = now_us.saturating_sub(t);
        age < self.link_timeout_us || (latest == Some(slot) && age < self.idle_timeout_us)
    }

    /// Whether the link was heard from recently enough (see
    /// [`crate::links`]). `false` for an unknown link.
    pub fn link_alive(&self, link_id: u8, now_us: u64) -> bool {
        self.slot_of(link_id)
            .is_some_and(|s| self.alive_slot(s, self.latest_slot(), now_us))
    }

    /// When an authentic datagram last showed the link working.
    pub fn link_proof_us(&self, link_id: u8) -> Option<u64> {
        self.slot_of(link_id)
            .and_then(|s| self.link(s))
            .and_then(|l| self.proof(l))
    }

    /// The next time a link's alive state can change by time alone.
    pub fn next_link_change_us(&self, now_us: u64) -> Option<u64> {
        self.links
            .iter()
            .flatten()
            .filter_map(|l| self.proof(l))
            .flat_map(|t| [t + self.link_timeout_us, t + self.idle_timeout_us])
            .filter(|&t| t > now_us)
            .min()
    }

    pub(super) fn build_views(&mut self, now_us: u64) {
        let latest = self.latest_slot();
        let mut views = std::mem::take(&mut self.views);
        views.clear();
        for slot in 0..MAX_LINKS as u8 {
            let alive = self.alive_slot(slot, latest, now_us);
            let delivered = self.flight.delivered_bps(slot, now_us);
            let (inflight_packets, inflight_bytes) = self.flight.in_flight(slot);
            let Some(l) = self
                .links
                .get_mut(usize::from(slot))
                .and_then(Option::as_mut)
            else {
                continue;
            };
            let video_bytes =
                l.video_w.bps(now_us, VIDEO_WINDOW_US) * VIDEO_WINDOW_US / 8 / 1_000_000;
            let l = &*l;
            let measured = l.rtt.samples() > 0;
            views.push(LinkView {
                slot,
                link_id: l.id,
                kind: l.kind,
                alive,
                srtt_us: measured.then(|| l.rtt.srtt_us()),
                rttvar_us: measured.then(|| l.rtt.rttvar_us()),
                loss_permille: l.loss_permille(),
                inflight_packets,
                inflight_bytes,
                delivered_kbps: u32::try_from(delivered / 1000).unwrap_or(u32::MAX),
                ingest_rtt_us: l.stats.ingest_rtt_us,
                ingest_recv_kbps: l.stats.ingest_recv_kbps,
                ingest_loss_permyriad: l.stats.ingest_loss_permyriad,
                ingest_age_us: l
                    .ingest_at_us
                    .map_or(u64::MAX, |t| now_us.saturating_sub(t)),
                rtt_latest_us: l.rtt.latest_us(),
                rtt_now_us: l.rtt_now_us(now_us),
                nacked_alone: l.nacked_alone,
                video_bytes,
            });
        }
        self.views = views;
    }

    /// The link carrying the video now (the scheduler's choice).
    pub fn primary_link(&mut self, now_us: u64) -> u8 {
        let slot = self.primary_slot(now_us);
        self.link(slot).map_or(0, |l| l.id)
    }

    pub(super) fn primary_slot(&mut self, now_us: u64) -> u8 {
        self.build_views(now_us);
        if let Some(p) = self.dormant_primary() {
            return p;
        }
        self.scheduler
            .primary(&self.views, now_us)
            .filter(|&s| self.link(s).is_some())
            .unwrap_or_else(|| self.first_slot())
    }

    pub(super) fn route(&mut self, class: PacketClass, now_us: u64) -> LinkSet {
        // Silent standby: everything on the primary.
        if let Some(p) = self.dormant_primary() {
            return LinkSet::one(p);
        }
        self.build_views(now_us);
        // For the scheduler a blocked link is a dead one.
        let blocked = self.blocked;
        for v in &mut self.views {
            v.alive &= !blocked.contains(v.slot);
        }
        let mut set = self.scheduler.route(class, &self.views, now_us);
        set.0 &= self.views.iter().fold(0, |m, v| m | LinkSet::one(v.slot).0) & !blocked.0;
        if set.is_empty() {
            let primary = self.primary_slot(now_us);
            let open = self.open_links(now_us);
            set = LinkSet::one(match open.iter().next() {
                Some(other) if !open.contains(primary) => other,
                _ => primary,
            });
        } else if !self.power.audio_copies
            && class == PacketClass::Original(FrameType::Audio)
            && set.len() > 1
        {
            // Power test: audio on one link only, the video's if it is one.
            let primary = self.primary_slot(now_us);
            let one = if set.contains(primary) {
                primary
            } else {
                set.iter().next().unwrap_or(primary)
            };
            set = LinkSet::one(one);
        }
        set
    }

    /// Per-link numbers (the uplink's part; see [`LinkStats`]).
    pub fn link_stats(&mut self, now_us: u64, out: &mut Vec<LinkStats>) {
        out.clear();
        let primary = self.primary_slot(now_us);
        // `primary_slot` built the views at `now_us`: the estimates per
        // link are in them.
        for v in &self.views {
            let Some(l) = self.link(v.slot) else { continue };
            let mut s = l.stats;
            // A silent standby link that was working is not dead, only
            // quiet.
            s.alive = v.alive || (self.muted(v.slot) && l.last_rt_us.is_some());
            s.primary = v.slot == primary;
            s.srtt_us = v.srtt_us.unwrap_or(0);
            s.rttvar_us = v.rttvar_us.unwrap_or(0);
            s.rtt_samples = l.rtt.samples();
            s.last_rx_age_us = self.proof(l).map_or(u64::MAX, |t| now_us.saturating_sub(t));
            s.loss_permille = v.loss_permille;
            s.video_share_permille =
                (s.video_sent * 1000 / self.video_originals.max(1)).min(1000) as u32;
            s.inflight_packets = v.inflight_packets;
            s.inflight_bytes = v.inflight_bytes;
            s.delivered_kbps = v.delivered_kbps;
            s.ingest_age_us = v.ingest_age_us;
            s.limit_percent = self
                .limits
                .iter()
                .rev()
                .find(|&&(id, _)| id == l.id)
                .map_or(100, |&(_, p)| p.min(100));
            s.limit_state = self.scheduler.limit_state(l.id, now_us);
            out.push(s);
        }
    }

    /// Counts each NACKed original once against the links it went on.
    pub(super) fn attribute_nack(&mut self, nack: &Nack) {
        let (counts, alone) = self.flight.on_nack(nack);
        for (slot, (&n, &a)) in counts.iter().zip(&alone).enumerate() {
            if n == 0 {
                continue;
            }
            if let Some(l) = self.link_mut(slot as u8) {
                l.stats.nacked += n;
                l.lost_w += a;
                l.nacked_alone += a;
            }
        }
    }
}
