use super::*;

impl Emitter {
    pub fn new(interval_us: u64) -> Self {
        Self {
            interval_us,
            immediate_cut: true,
            last_at: None,
            last: 0,
        }
    }

    /// `Some(target)` when a `FEEDBACK` with `target` is due now.
    pub fn decide(&mut self, now: u64, target: Option<u32>) -> Option<u32> {
        let t = target?;
        let due = self.last_at.is_none_or(|l| now >= l + self.interval_us);
        let cut = self.immediate_cut && u64::from(t) * 100 < u64::from(self.last) * 97;
        if due || cut {
            self.last_at = Some(now);
            self.last = t;
            Some(t)
        } else {
            None
        }
    }

    /// When the next periodic `FEEDBACK` is due (`None`: right away).
    pub fn next_due_us(&self) -> Option<u64> {
        self.last_at.map(|l| l + self.interval_us)
    }
}

impl BitrateControl {
    /// A session starting at `now_us`.
    pub fn new(config: BitrateConfig, now_us: u64) -> Self {
        Self {
            est: Estimator::with_tuning(&config.tuning),
            ctl: Controller::new(config.tuning, config.limits),
            emit: Emitter::new(config.feedback_interval_us),
            started_us: now_us,
            live: config.no_target_us == 0,
            last_update: None,
            min_target: 0,
            config,
        }
    }

    pub fn config(&self) -> &BitrateConfig {
        &self.config
    }

    pub fn estimator(&mut self) -> &mut Estimator {
        &mut self.est
    }

    pub fn controller(&self) -> &Controller {
        &self.ctl
    }

    pub fn on_data(&mut self, p: &DataPacket) {
        self.est.on_data(p);
    }

    /// [`Estimator::on_data_link`]: a packet of a session with several
    /// links (SWIRL-202).
    pub fn on_data_link(&mut self, p: &DataPacket, link_id: u8, duplicate: bool) {
        self.est.on_data_link(p, link_id, duplicate);
    }

    /// Runs the controller if `eval_interval_us` has passed since its last
    /// run. At the end of the no-target time it starts from the start rate
    /// or the rate the phone sends (the receive rate), whichever is higher,
    /// so a session that takes over a running stream does not drop it to
    /// the start rate; a queue then cuts as usual. (The receive rate over
    /// 500 ms reads low between keyframes, so it is no good on its own.)
    ///
    /// Returns whether anything changed (the controller ran, or the
    /// no-target time ended); a call that returns `false` changed nothing,
    /// which is what lets the bitrate trace skip it (SWIRL-159).
    pub fn update(&mut self, now_us: u64) -> bool {
        if !self.config.enabled
            || self
                .last_update
                .is_some_and(|t| now_us < t + self.config.eval_interval_us)
        {
            return false;
        }
        if !self.live {
            if now_us < self.started_us + self.config.no_target_us {
                return false;
            }
            self.live = true;
            let recv = self.est.recv_bps(now_us);
            if self
                .est
                .silence_us(now_us)
                .is_some_and(|s| s <= self.config.tuning.outage_us)
            {
                let start = wire_bps(self.config.limits.start_kbps);
                self.ctl.set_wire_bps(recv.max(start));
            }
        }
        self.last_update = Some(now_us);
        self.ctl.update(now_us, &mut self.est);
        true
    }

    /// The target a `FEEDBACK` carries now: 0 while off or in the
    /// no-target time; the fixed target in fixed-target mode.
    pub fn current_target(&self) -> u32 {
        if !self.config.enabled {
            return 0;
        }
        match self.fixed_target() {
            Some(k) => k,
            None => self.controller_target(),
        }
    }

    /// The fixed target, clamped to the limits (`None`: fixed-target mode
    /// is off).
    pub fn fixed_target(&self) -> Option<u32> {
        let l = &self.config.limits;
        self.config
            .fixed_kbps
            .map(|k| k.clamp(l.floor_kbps, l.ceiling_kbps))
    }

    /// The target the controller wants now (0 while off or in the
    /// no-target time). Outside fixed-target mode it is what `FEEDBACK`
    /// carries.
    pub fn controller_target(&self) -> u32 {
        if self.config.enabled && self.live {
            self.ctl.target_kbps()
        } else {
            0
        }
    }

    /// `Some(target)` when a `FEEDBACK` is due now (periodic, or a cut of
    /// 3 % or more); `None` while off. Counts as sent.
    pub fn poll(&mut self, now_us: u64) -> Option<u32> {
        if !self.config.enabled {
            return None;
        }
        let t = self.emit.decide(now_us, Some(self.current_target()))?;
        if t > 0 {
            self.min_target = if self.min_target == 0 {
                t
            } else {
                self.min_target.min(t)
            };
        }
        Some(t)
    }

    /// When [`Self::poll`] wants to send next (`None` while off). Right
    /// away before the first `FEEDBACK`.
    pub fn next_due_us(&self) -> Option<u64> {
        if !self.config.enabled {
            return None;
        }
        Some(self.emit.next_due_us().unwrap_or(self.started_us))
    }

    /// Receive rate over 500 ms (kbit/s) and loss over 1 s (0.01 %) for
    /// the `FEEDBACK` link stats.
    pub fn link_stats(&mut self, now_us: u64) -> (u32, u16) {
        let kbps = (self.est.recv_bps(now_us) / 1000.0) as u32;
        let loss = (self.est.loss() * 10_000.0) as u16;
        (kbps, loss.min(10_000))
    }

    pub fn stats(&mut self, now_us: u64) -> BitrateStats {
        let (recv_kbps, loss_permyriad) = self.link_stats(now_us);
        BitrateStats {
            target_kbps: self.current_target(),
            ctl_target_kbps: self.controller_target(),
            queue_ms: self.ctl.queue_us().map(|q| q as f64 / 1000.0),
            recv_kbps,
            loss_permyriad,
            cuts: self.ctl.cuts(),
            min_target_kbps: self.min_target,
        }
    }
}
