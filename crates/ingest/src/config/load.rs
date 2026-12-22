use super::*;

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            listen: DEFAULT_LISTEN.parse().expect("valid default address"),
            udp_rcvbuf_bytes: (DEFAULT_UDP_RCVBUF_MIB * MIB) as usize,
            record: false,
            output_dir: PathBuf::from(DEFAULT_OUTPUT_DIR),
            record_max_session_bytes: DEFAULT_RECORD_MAX_SESSION_MIB * MIB,
            record_max_total_bytes: DEFAULT_RECORD_MAX_TOTAL_MIB * MIB,
            record_cleanup: false,
            record_queue: 512,
            record_write_hook: None,
            trace_dir: None,
            bitrate_trace_dir: None,
            bitrate_trace_max_bytes: crate::bitrate_trace::DEFAULT_MAX_BYTES,
            bitrate_trace_queue: crate::bitrate_trace::DEFAULT_QUEUE,
            reliability: ReliabilityConfig::default(),
            recheck_interval: Duration::from_secs(60),
            idle_timeout: Duration::from_secs(60),
            idle_hold_max: Duration::from_secs(600),
            idle_link_quiet: Duration::ZERO,
            negative_ttl: Duration::from_secs(10),
            keyframe_request_interval: Duration::from_secs(1),
            keyframe_join_burst: 3,
            keyframe_join_refill: Duration::from_secs(20),
            invalid_limit: RateLimit::default(),
            lookup_limits: LookupLimits::default(),
            max_sessions: 256,
            max_pending_lookups: 32,
            max_new_lookups: 24,
            max_negative_entries: 65_536,
            max_tracked_sources: 65_536,
            max_parked_sessions: 1024,
            max_known_sessions: 65_536,
            max_known_sessions_per_user: 512,
            process_start: None,
            session_queue: 4096,
            max_trace_bytes: 512 * 1024 * 1024,
            srt_output: Some(DEFAULT_SRT_OUTPUT.parse().expect("valid default address")),
            srt_latency: Duration::from_millis(DEFAULT_SRT_LATENCY_MS),
            srt_queue: 4096,
            srt_video_outage: VideoOutageConfig::default(),
            srt_caller_lead: DEFAULT_CALLER_LEAD,
            srt_caller_caps: CallerCaps::default(),
            srt_timestamps: TimestampMode::default(),
            srt_handover_grid: HandoverGrid::default(),
            srt_handover_early: Duration::ZERO,
            stats_interval: Duration::from_millis(DEFAULT_STATS_INTERVAL_MS),
            plugin_listen: Some(
                DEFAULT_PLUGIN_LISTEN
                    .parse()
                    .expect("valid default address"),
            ),
            plugin_dev_sessions: None,
            plugin_reliability: ReliabilityConfig::plugin(),
            plugin_idle_timeout: Duration::from_secs(30),
            plugin_dev_idle_end: Duration::from_secs(3600),
            plugin_audio: PluginAudioMode::default(),
            plugin_media_queue: 1024,
            max_plugin_conns: 1024,
            plugin_recheck_interval: Duration::from_secs(30),
            plugin_idle_recheck_interval: Duration::from_secs(300),
            max_plugin_conns_per_user: 4,
            max_spent_per_user: 512,
            bitrate: BitrateSettings::default(),
            video_hook: None,
            outage_hook: None,
            report: ControlConfig::default(),
            srt_input: None,
            srtla_input: None,
            srtla_listen: None,
            srt_input_settings: SrtInputSettings::default(),
        }
    }
}

/// An address, or `off` / `none` / `0` for none.
fn address_or_off(
    v: &str,
    var: &'static str,
    reason: &'static str,
) -> Result<Option<SocketAddr>, ConfigError> {
    let v = v.trim();
    if matches!(v.to_ascii_lowercase().as_str(), "off" | "none" | "0") {
        return Ok(None);
    }
    v.parse()
        .map(Some)
        .map_err(|_| ConfigError::Invalid { var, reason })
}

impl ServerConfig {
    /// Defaults overridden by `SWL_LISTEN`, `SWL_UDP_RCVBUF_MIB`,
    /// `SWL_OUTPUT_DIR`,
    /// `SWL_TRACE_DIR`, `SWL_LATENCY_MS`, `SWL_RECORD`,
    /// `SWL_RECORD_MAX_SESSION_MIB`, `SWL_RECORD_MAX_TOTAL_MIB`,
    /// `SWL_RECORD_CLEANUP`, `SWL_SRT_OUTPUT`,
    /// `SWL_SRT_EGRESS_LATENCY_MS`, `SWL_SRT_VIDEO_OUTAGE`,
    /// `SWL_SRT_VIDEO_OUTAGE_MS`, `SWL_SRT_CALLER_LEAD_MS`,
    /// `SWL_SRT_MAX_CALLERS`, `SWL_SRT_MAX_CALLERS_NODE`,
    /// `SWL_SRT_TIMESTAMPS`, `SWL_STATS_INTERVAL_MS`, `SWL_IDLE_HOLD_MAX_MS`,
    /// `SWL_IDLE_LINK_QUIET_MS`,
    /// `SWL_PLUGIN_LISTEN`, `SWL_PLUGIN_DEV_SESSIONS`,
    /// `SWL_PLUGIN_LATENCY_MS`, `SWL_PLUGIN_MAX_CONNS_PER_USER`,
    /// `SWL_PLUGIN_MAX_SPENT_PER_USER`, `SWL_PLUGIN_IDLE_RECHECK_MS`, the
    /// `SWL_BITRATE_*` settings
    /// (`SWL_BITRATE_TRACE_DIR` included). A left-over
    /// `SWL_INGEST_CONTROL_*` setting (gone, SWIRL-421) gets one warning.
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|v| std::env::var(v).ok())
    }

    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let stale = stale_control_vars(&lookup);
        if !stale.is_empty() {
            tracing::warn!(
                vars = ?stale,
                "ignored: ingest-control is gone (SWIRL-421); sessions and stats go to \
                 SWL_REST_API_URL and its ws-server; remove these from the deploy config"
            );
        }
        let mut c = Self::default();
        let set = |v: &str| lookup(v).filter(|s| !s.trim().is_empty());
        if let Some(listen) = set(ENV_LISTEN) {
            c.listen = listen.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_LISTEN,
                reason: "expected an address like 0.0.0.0:7000",
            })?;
        }
        if let Some(v) = set(ENV_UDP_RCVBUF_MIB) {
            c.udp_rcvbuf_bytes = v
                .trim()
                .parse::<u64>()
                .ok()
                .filter(|mib| *mib <= MAX_UDP_RCVBUF_MIB)
                .and_then(|mib| usize::try_from(mib * MIB).ok())
                .ok_or(ConfigError::Invalid {
                    var: ENV_UDP_RCVBUF_MIB,
                    reason: "expected MiB, 0..=256 (0: the kernel default)",
                })?;
        }
        if let Some(dir) = set(ENV_OUTPUT_DIR) {
            c.output_dir = PathBuf::from(dir);
        }
        c.trace_dir = set(ENV_TRACE_DIR).map(PathBuf::from);
        c.bitrate_trace_dir = set(ENV_BITRATE_TRACE_DIR).map(PathBuf::from);
        if let Some(ms) = set(ENV_LATENCY_MS) {
            let ms: u64 = ms.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_LATENCY_MS,
                reason: "expected milliseconds",
            })?;
            c.reliability.latency_us = ms.saturating_mul(1000);
        }
        for (var, field) in [
            (ENV_RECORD, &mut c.record),
            (ENV_RECORD_CLEANUP, &mut c.record_cleanup),
            (ENV_BITRATE_CONTROL, &mut c.bitrate.enabled),
            (ENV_BITRATE_DISPERSION_RAMP, &mut c.bitrate.dispersion_ramp),
        ] {
            if let Some(v) = set(var) {
                *field = match v.trim().to_ascii_lowercase().as_str() {
                    "1" | "true" | "yes" | "on" => true,
                    "0" | "false" | "no" | "off" => false,
                    _ => {
                        return Err(ConfigError::Invalid {
                            var,
                            reason: "expected 1/0, true/false, yes/no or on/off",
                        });
                    }
                };
            }
        }
        for (var, field) in [
            (ENV_RECORD_MAX_SESSION_MIB, &mut c.record_max_session_bytes),
            (ENV_RECORD_MAX_TOTAL_MIB, &mut c.record_max_total_bytes),
        ] {
            if let Some(v) = set(var) {
                *field = v
                    .trim()
                    .parse::<u64>()
                    .ok()
                    .and_then(|mib| mib.checked_mul(MIB))
                    .ok_or(ConfigError::Invalid {
                        var,
                        reason: "expected MiB (a whole number)",
                    })?;
            }
        }
        if let Some(v) = set(ENV_SRT_OUTPUT) {
            let v = v.trim();
            c.srt_output = if matches!(v.to_ascii_lowercase().as_str(), "off" | "none" | "0") {
                None
            } else {
                Some(v.parse().map_err(|_| ConfigError::Invalid {
                    var: ENV_SRT_OUTPUT,
                    reason: "expected an address like 127.0.0.1:9000, or off",
                })?)
            };
        }
        if let Some(ms) = set(ENV_SRT_LATENCY_MS) {
            let ms: u64 = ms.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_SRT_LATENCY_MS,
                reason: "expected milliseconds",
            })?;
            c.srt_latency = Duration::from_millis(ms);
        }
        if let Some(v) = set(ENV_SRT_VIDEO_OUTAGE) {
            c.srt_video_outage.mode = VideoOutageMode::parse(&v).ok_or(ConfigError::Invalid {
                var: ENV_SRT_VIDEO_OUTAGE,
                reason: "expected fill, close or off",
            })?;
        }
        if let Some(ms) = set(ENV_SRT_VIDEO_OUTAGE_MS) {
            let ms: u64 = ms.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_SRT_VIDEO_OUTAGE_MS,
                reason: "expected milliseconds",
            })?;
            c.srt_video_outage.threshold = Duration::from_millis(ms);
        }
        if let Some(ms) = set(ENV_SRT_CALLER_LEAD_MS) {
            let ms: u64 = ms.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_SRT_CALLER_LEAD_MS,
                reason: "expected milliseconds, 0 turns it off",
            })?;
            c.srt_caller_lead = Duration::from_millis(ms);
        }
        for (var, field) in [
            (ENV_SRT_MAX_CALLERS, &mut c.srt_caller_caps.per_key),
            (ENV_SRT_MAX_CALLERS_NODE, &mut c.srt_caller_caps.node),
        ] {
            if let Some(v) = set(var) {
                *field = v.trim().parse().map_err(|_| ConfigError::Invalid {
                    var,
                    reason: "expected a whole number",
                })?;
            }
        }
        if let Some(v) = set(ENV_SRT_TIMESTAMPS) {
            c.srt_timestamps = TimestampMode::parse(&v).ok_or(ConfigError::Invalid {
                var: ENV_SRT_TIMESTAMPS,
                reason: "expected release or capture",
            })?;
        }
        if let Some(ms) = set(ENV_SRT_HANDOVER_EARLY_MS) {
            let ms: u64 = ms.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_SRT_HANDOVER_EARLY_MS,
                reason: "expected milliseconds, 0 turns it off",
            })?;
            c.srt_handover_early = Duration::from_millis(ms);
        }
        if let Some(v) = set(ENV_SRT_HANDOVER_GRID) {
            c.srt_handover_grid = HandoverGrid::parse(&v).ok_or(ConfigError::Invalid {
                var: ENV_SRT_HANDOVER_GRID,
                reason: "expected av or audio",
            })?;
        }
        if let Some(ms) = set(ENV_STATS_INTERVAL_MS) {
            let ms: u64 = ms.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_STATS_INTERVAL_MS,
                reason: "expected milliseconds, 0 turns it off",
            })?;
            c.stats_interval = Duration::from_millis(ms);
        }
        if let Some(ms) = set(ENV_IDLE_HOLD_MAX_MS) {
            let ms: u64 = ms.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_IDLE_HOLD_MAX_MS,
                reason: "expected milliseconds, 0 turns the hold off",
            })?;
            c.idle_hold_max = Duration::from_millis(ms);
        }
        if let Some(ms) = set(ENV_IDLE_LINK_QUIET_MS) {
            let ms: u64 = ms.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_IDLE_LINK_QUIET_MS,
                reason: "expected milliseconds, 0 turns it off",
            })?;
            c.idle_link_quiet = Duration::from_millis(ms);
        }
        if let Some(v) = set(ENV_MAX_KNOWN_SESSIONS_PER_USER) {
            c.max_known_sessions_per_user = v.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_MAX_KNOWN_SESSIONS_PER_USER,
                reason: "expected a whole number",
            })?;
        }
        if let Some(v) = set(ENV_PLUGIN_LISTEN) {
            let v = v.trim();
            c.plugin_listen = if matches!(v.to_ascii_lowercase().as_str(), "off" | "none" | "0") {
                None
            } else {
                Some(v.parse().map_err(|_| ConfigError::Invalid {
                    var: ENV_PLUGIN_LISTEN,
                    reason: "expected an address like 127.0.0.1:7001, or off",
                })?)
            };
        }
        c.plugin_dev_sessions = set(ENV_PLUGIN_DEV_SESSIONS).map(PathBuf::from);
        if let Some(ms) = set(ENV_PLUGIN_LATENCY_MS) {
            let ms: u64 = ms.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_PLUGIN_LATENCY_MS,
                reason: "expected milliseconds",
            })?;
            c.plugin_reliability.latency_us = ms.saturating_mul(1000);
        }
        for (var, field) in [
            (
                ENV_PLUGIN_MAX_CONNS_PER_USER,
                &mut c.max_plugin_conns_per_user,
            ),
            (ENV_PLUGIN_MAX_SPENT_PER_USER, &mut c.max_spent_per_user),
        ] {
            if let Some(v) = set(var) {
                *field = v.trim().parse().map_err(|_| ConfigError::Invalid {
                    var,
                    reason: "expected a whole number",
                })?;
            }
        }
        if let Some(ms) = set(ENV_PLUGIN_IDLE_RECHECK_MS) {
            let ms: u64 = ms.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_PLUGIN_IDLE_RECHECK_MS,
                reason: "expected milliseconds",
            })?;
            c.plugin_idle_recheck_interval = Duration::from_millis(ms);
        }
        if let Some(v) = set(ENV_PLUGIN_AUDIO) {
            c.plugin_audio = PluginAudioMode::parse(&v).ok_or(ConfigError::Invalid {
                var: ENV_PLUGIN_AUDIO,
                reason: "expected release, continuous or frame",
            })?;
        }
        for (var, field) in [
            (ENV_BITRATE_MAX_KBPS, &mut c.bitrate.max_kbps),
            (ENV_BITRATE_MIN_KBPS, &mut c.bitrate.min_kbps),
            (ENV_BITRATE_START_KBPS, &mut c.bitrate.start_kbps),
        ] {
            if let Some(v) = set(var) {
                *field = v.trim().parse().map_err(|_| ConfigError::Invalid {
                    var,
                    reason: "expected kbit/s (a whole number)",
                })?;
            }
        }
        if let Some(v) = set(ENV_BITRATE_FIXED_KBPS) {
            c.bitrate.fixed_kbps = Some(v.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_BITRATE_FIXED_KBPS,
                reason: "expected kbit/s (a whole number), or unset for off",
            })?);
        }
        if let Some(v) = set(ENV_BITRATE_TUNING) {
            let v = v.trim();
            c.bitrate.tuning_preset =
                PRESETS
                    .into_iter()
                    .find(|p| *p == v)
                    .ok_or(ConfigError::Invalid {
                        var: ENV_BITRATE_TUNING,
                        reason: "expected default, s209-anchor, s209-depth, s209-cap, s209-hyst, s209-ac, s209-all, s209-all-ceil, s209-acap, s209-acap15 or s209-acaph",
                    })?;
        }
        if let Some(v) = set(ENV_SRT_INPUT) {
            c.srt_input = address_or_off(
                &v,
                ENV_SRT_INPUT,
                "expected an address like 0.0.0.0:8888, or off",
            )?;
        }
        if let Some(v) = set(ENV_SRTLA_INPUT) {
            c.srtla_input = address_or_off(
                &v,
                ENV_SRTLA_INPUT,
                "expected an address like 127.0.0.1:8889, or off",
            )?;
        }
        if let Some(v) = set(ENV_SRTLA_LISTEN) {
            c.srtla_listen = address_or_off(
                &v,
                ENV_SRTLA_LISTEN,
                "expected an address like 0.0.0.0:5000, or off",
            )?;
        }
        let s = &mut c.srt_input_settings;
        if let Some(ms) = set(ENV_SRT_INGRESS_LATENCY_MS) {
            let ms: u64 = ms.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_SRT_INGRESS_LATENCY_MS,
                reason: "expected milliseconds",
            })?;
            s.latency = Duration::from_millis(ms);
        }
        for (var, field) in [
            (ENV_SRT_LOSSMAXTTL, &mut s.srt_loss_max_ttl),
            (ENV_SRTLA_LOSSMAXTTL, &mut s.srtla_loss_max_ttl),
        ] {
            if let Some(v) = set(var) {
                *field = v.trim().parse().map_err(|_| ConfigError::Invalid {
                    var,
                    reason: "expected packets (a whole number)",
                })?;
            }
        }
        for (var, field) in [
            (ENV_SRT_INPUT_MAX_SESSIONS, &mut s.max_sessions),
            (ENV_SRT_INPUT_MAX_PENDING, &mut s.max_pending),
            (
                ENV_SRT_INPUT_MAX_PENDING_PER_SOURCE,
                &mut s.max_pending_per_source,
            ),
            (
                ENV_SRT_INPUT_MAX_PER_ACCOUNT,
                &mut s.max_sessions_per_account,
            ),
        ] {
            if let Some(v) = set(var) {
                *field = v.trim().parse().map_err(|_| ConfigError::Invalid {
                    var,
                    reason: "expected a whole number",
                })?;
            }
        }
        for (var, field) in [
            (ENV_SRT_KEYFRAME_GATE, &mut s.gate.enabled),
            (ENV_SRT_PLUGIN_FEED, &mut s.plugin_feed),
            (ENV_SRTLA_REORDER, &mut s.srtla_reorder),
        ] {
            if let Some(v) = set(var) {
                *field = match v.trim().to_ascii_lowercase().as_str() {
                    "1" | "true" | "yes" | "on" => true,
                    "0" | "false" | "no" | "off" => false,
                    _ => {
                        return Err(ConfigError::Invalid {
                            var,
                            reason: "expected 1/0, true/false, yes/no or on/off",
                        });
                    }
                };
            }
        }
        if let Some(v) = set(ENV_SRT_RELAY) {
            s.relay = RelayMode::parse(&v).ok_or(ConfigError::Invalid {
                var: ENV_SRT_RELAY,
                reason: "expected remux or passthrough",
            })?;
        }
        if let Some(ms) = set(ENV_SRT_PLUGIN_HOLD_MS) {
            let ms: u64 = ms.trim().parse().map_err(|_| ConfigError::Invalid {
                var: ENV_SRT_PLUGIN_HOLD_MS,
                reason: "expected milliseconds",
            })?;
            s.plugin_hold = Duration::from_millis(ms);
        }
        c.validate()?;
        Ok(c)
    }

    pub fn validate(&self) -> Result<(), ConfigError> {
        self.reliability
            .validate()
            .map_err(|_| ConfigError::Invalid {
                var: ENV_LATENCY_MS,
                reason: "latency must be 800..=10000 ms",
            })?;
        self.plugin_reliability
            .validate()
            .map_err(|_| ConfigError::Invalid {
                var: ENV_PLUGIN_LATENCY_MS,
                reason: "plugin latency must be 100..=2000 ms",
            })?;
        if !(Duration::from_millis(20)..=Duration::from_secs(10)).contains(&self.srt_latency) {
            return Err(ConfigError::Invalid {
                var: ENV_SRT_LATENCY_MS,
                reason: "SRT latency must be 20..=10000 ms",
            });
        }
        if !(Duration::from_millis(200)..=Duration::from_secs(10))
            .contains(&self.srt_video_outage.threshold)
        {
            return Err(ConfigError::Invalid {
                var: ENV_SRT_VIDEO_OUTAGE_MS,
                reason: "video outage threshold must be 200..=10000 ms",
            });
        }
        if self.idle_hold_max > Duration::from_secs(24 * 3600) {
            return Err(ConfigError::Invalid {
                var: ENV_IDLE_HOLD_MAX_MS,
                reason: "idle hold must be 0..=86400000 ms",
            });
        }
        if self.srt_handover_early > HANDOVER_MAX_SHIFT {
            return Err(ConfigError::Invalid {
                var: ENV_SRT_HANDOVER_EARLY_MS,
                reason: "hand-over shift earlier must be 0..=280 ms",
            });
        }
        if !(1..=MAX_CALLERS_PER_KEY).contains(&self.srt_caller_caps.per_key) {
            return Err(ConfigError::Invalid {
                var: ENV_SRT_MAX_CALLERS,
                reason: "SRT output callers per key must be 1..=64",
            });
        }
        if !(1..=MAX_CALLERS_NODE).contains(&self.srt_caller_caps.node) {
            return Err(ConfigError::Invalid {
                var: ENV_SRT_MAX_CALLERS_NODE,
                reason: "SRT output callers per node must be 1..=4096",
            });
        }
        if self.srt_caller_lead > MAX_CALLER_LEAD {
            return Err(ConfigError::Invalid {
                var: ENV_SRT_CALLER_LEAD_MS,
                reason: "SRT caller lead must be 0..=3000 ms",
            });
        }
        let b = &self.bitrate;
        if !(MIN_FLOOR_KBPS..=MAX_CEILING_KBPS).contains(&b.max_kbps) {
            return Err(ConfigError::Invalid {
                var: ENV_BITRATE_MAX_KBPS,
                reason: "bitrate ceiling must be 100..=50000 kbit/s",
            });
        }
        if !(MIN_FLOOR_KBPS..=b.max_kbps).contains(&b.min_kbps) {
            return Err(ConfigError::Invalid {
                var: ENV_BITRATE_MIN_KBPS,
                reason: "bitrate floor must be 100 kbit/s..=the ceiling",
            });
        }
        if !(b.min_kbps..=b.max_kbps).contains(&b.start_kbps) {
            return Err(ConfigError::Invalid {
                var: ENV_BITRATE_START_KBPS,
                reason: "start bitrate must be between the floor and the ceiling",
            });
        }
        if let Some(k) = b.fixed_kbps {
            if !(b.min_kbps..=b.max_kbps).contains(&k) {
                return Err(ConfigError::Invalid {
                    var: ENV_BITRATE_FIXED_KBPS,
                    reason: "fixed bitrate must be between the floor and the ceiling",
                });
            }
            if !b.enabled {
                return Err(ConfigError::Invalid {
                    var: ENV_BITRATE_FIXED_KBPS,
                    reason: "fixed bitrate needs SWL_BITRATE_CONTROL on (it sends the target in FEEDBACK)",
                });
            }
        }
        self.report.validate()?;
        self.validate_srt_input()?;
        if self.record_max_session_bytes < MIB {
            return Err(ConfigError::Invalid {
                var: ENV_RECORD_MAX_SESSION_MIB,
                reason: "must be at least 1 MiB",
            });
        }
        if self.record_max_total_bytes < MIB {
            return Err(ConfigError::Invalid {
                var: ENV_RECORD_MAX_TOTAL_MIB,
                reason: "must be at least 1 MiB",
            });
        }
        if self.max_known_sessions_per_user == 0 {
            return Err(ConfigError::Invalid {
                var: ENV_MAX_KNOWN_SESSIONS_PER_USER,
                reason: "must be at least 1",
            });
        }
        if self.max_plugin_conns_per_user > self.max_plugin_conns {
            return Err(ConfigError::Invalid {
                var: ENV_PLUGIN_MAX_CONNS_PER_USER,
                reason: "must not be above max_plugin_conns",
            });
        }
        if self.max_spent_per_user >= self.max_known_sessions {
            return Err(ConfigError::Invalid {
                var: ENV_PLUGIN_MAX_SPENT_PER_USER,
                reason: "must be below max_known_sessions",
            });
        }
        let positive = [
            self.srt_queue,
            self.max_sessions,
            self.max_pending_lookups,
            self.max_new_lookups,
            self.max_negative_entries,
            self.max_tracked_sources,
            self.max_known_sessions,
            self.session_queue,
            self.plugin_media_queue,
            self.max_plugin_conns,
            self.max_plugin_conns_per_user,
            self.max_spent_per_user,
            self.record_queue,
            self.bitrate_trace_queue,
        ];
        if positive.contains(&0)
            || self.idle_timeout.is_zero()
            || self.plugin_idle_timeout.is_zero()
            || self.plugin_dev_idle_end.is_zero()
            || self.plugin_recheck_interval.is_zero()
            || self.plugin_idle_recheck_interval.is_zero()
            || self.recheck_interval.is_zero()
            || self.bitrate_trace_max_bytes == 0
            || self.invalid_limit.burst == 0
            || !(self.invalid_limit.per_second.is_finite() && self.invalid_limit.per_second > 0.0)
            || !self.lookup_limits.is_valid()
        {
            return Err(ConfigError::Invalid {
                var: "server config",
                reason: "limits and intervals must be positive",
            });
        }
        if self.max_new_lookups >= self.max_pending_lookups {
            return Err(ConfigError::Invalid {
                var: "max_new_lookups",
                reason: "must be below max_pending_lookups: the rest is kept for resumes",
            });
        }
        Ok(())
    }
}

/// The settings of the removed ingest-control client (SWIRL-421) that are
/// set, by name (never the value).
pub(crate) fn stale_control_vars(lookup: impl Fn(&str) -> Option<String>) -> Vec<&'static str> {
    [
        "SWL_INGEST_CONTROL_URL",
        "SWL_INGEST_CONTROL_SECRET",
        "SWL_INGEST_CONTROL_TIMEOUT_MS",
    ]
    .into_iter()
    .filter(|v| lookup(v).is_some_and(|s| !s.trim().is_empty()))
    .collect()
}
