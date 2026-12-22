use super::*;

#[test]
fn env_overrides_and_errors() {
    let c = ServerConfig::from_lookup(|_| None).unwrap();
    assert_eq!(c.listen.to_string(), "0.0.0.0:7000");
    assert_eq!(c.udp_rcvbuf_bytes, 8 * 1024 * 1024);
    assert_eq!(c.output_dir, PathBuf::from("./recordings"));
    assert!(c.trace_dir.is_none());
    assert_eq!(c.reliability.latency_us, 2_000_000);
    assert!(!c.record);
    assert_eq!(c.srt_output, Some("127.0.0.1:9000".parse().unwrap()));
    assert_eq!(c.srt_latency, Duration::from_millis(300));
    assert_eq!(
        c.srt_video_outage,
        VideoOutageConfig {
            mode: VideoOutageMode::Fill,
            threshold: Duration::from_millis(1500),
        }
    );
    assert_eq!(c.srt_timestamps, TimestampMode::Release);
    assert_eq!(c.srt_caller_lead, Duration::from_millis(800));
    assert_eq!(
        c.srt_caller_caps,
        CallerCaps {
            per_key: 4,
            node: 64
        }
    );
    assert_eq!(c.srt_handover_grid, HandoverGrid::Av);
    assert_eq!(c.srt_handover_early, Duration::ZERO);
    assert_eq!(c.stats_interval, Duration::from_secs(10));
    assert_eq!(c.idle_hold_max, Duration::from_secs(600));
    assert_eq!(c.plugin_listen, Some("127.0.0.1:7001".parse().unwrap()));
    assert!(c.plugin_dev_sessions.is_none());
    assert_eq!(c.plugin_reliability.latency_us, 300_000);
    assert_eq!(c.plugin_idle_timeout, Duration::from_secs(30));
    assert_eq!(c.plugin_audio, PluginAudioMode::Release);
    assert_eq!(c.max_plugin_conns, 1024);
    assert_eq!(c.plugin_recheck_interval, Duration::from_secs(30));
    assert_eq!(c.plugin_idle_recheck_interval, Duration::from_secs(300));
    assert_eq!(c.max_plugin_conns_per_user, 4);
    assert_eq!(c.max_spent_per_user, 512);
    // A per-user share must fit in the node-wide cap (SWIRL-459).
    for bad in [
        ServerConfig {
            max_plugin_conns_per_user: c.max_plugin_conns + 1,
            ..c.clone()
        },
        ServerConfig {
            max_spent_per_user: c.max_known_sessions,
            ..c.clone()
        },
    ] {
        assert!(bad.validate().is_err());
    }
    assert!(
        ServerConfig {
            max_plugin_conns_per_user: c.max_plugin_conns,
            max_spent_per_user: c.max_known_sessions - 1,
            ..c.clone()
        }
        .validate()
        .is_ok()
    );
    // All must be positive (SWIRL-222, SWIRL-459).
    for bad in [
        ServerConfig {
            max_plugin_conns_per_user: 0,
            ..c.clone()
        },
        ServerConfig {
            max_spent_per_user: 0,
            ..c.clone()
        },
        ServerConfig {
            plugin_idle_recheck_interval: Duration::ZERO,
            ..c.clone()
        },
        ServerConfig {
            max_plugin_conns: 0,
            ..c.clone()
        },
        ServerConfig {
            plugin_recheck_interval: Duration::ZERO,
            ..c.clone()
        },
    ] {
        assert!(bad.validate().is_err());
    }
    assert!(
        ServerConfig {
            max_plugin_conns: 1,
            max_plugin_conns_per_user: 1,
            ..c.clone()
        }
        .validate()
        .is_ok()
    );

    let c = ServerConfig::from_lookup(|v| {
        Some(
            match v {
                ENV_LISTEN => "127.0.0.1:7100",
                ENV_OUTPUT_DIR => "/tmp/rec",
                ENV_TRACE_DIR => "/tmp/trace",
                ENV_LATENCY_MS => "800",
                ENV_RECORD => "off",
                ENV_SRT_OUTPUT => "127.0.0.1:9100",
                ENV_SRT_LATENCY_MS => "120",
                ENV_SRT_VIDEO_OUTAGE => " Off ",
                ENV_SRT_VIDEO_OUTAGE_MS => "200",
                ENV_SRT_CALLER_LEAD_MS => " 0 ",
                ENV_SRT_MAX_CALLERS => " 1 ",
                ENV_SRT_MAX_CALLERS_NODE => "4096",
                ENV_SRT_TIMESTAMPS => " Capture ",
                ENV_SRT_HANDOVER_GRID => " Audio ",
                ENV_SRT_HANDOVER_EARLY_MS => "280",
                ENV_STATS_INTERVAL_MS => "0",
                ENV_IDLE_HOLD_MAX_MS => " 0 ",
                ENV_PLUGIN_LISTEN => "127.0.0.1:7101",
                ENV_PLUGIN_DEV_SESSIONS => "/tmp/plugin.json",
                ENV_PLUGIN_LATENCY_MS => "150",
                ENV_PLUGIN_AUDIO => " Frame ",
                ENV_PLUGIN_MAX_CONNS_PER_USER => "2",
                ENV_PLUGIN_MAX_SPENT_PER_USER => " 64 ",
                ENV_PLUGIN_IDLE_RECHECK_MS => "60000",
                _ => return None,
            }
            .to_owned(),
        )
    })
    .unwrap();
    assert_eq!(c.listen.to_string(), "127.0.0.1:7100");
    assert_eq!(c.trace_dir, Some(PathBuf::from("/tmp/trace")));
    assert_eq!(c.reliability.latency_us, 800_000);
    assert!(!c.record);
    assert_eq!(c.srt_output, Some("127.0.0.1:9100".parse().unwrap()));
    assert_eq!(c.srt_latency, Duration::from_millis(120));
    assert_eq!(c.srt_video_outage.mode, VideoOutageMode::Off);
    assert_eq!(c.srt_video_outage.threshold, Duration::from_millis(200));
    assert_eq!(c.srt_timestamps, TimestampMode::Capture);
    assert_eq!(c.srt_caller_lead, Duration::ZERO, "0 turns the lead off");
    assert_eq!(
        c.srt_caller_caps,
        CallerCaps {
            per_key: 1,
            node: 4096
        }
    );
    assert_eq!(c.srt_handover_grid, HandoverGrid::Audio);
    assert_eq!(c.srt_handover_early, Duration::from_millis(280));
    assert_eq!(c.idle_hold_max, Duration::ZERO, "0 turns the hold off");
    assert_eq!(c.max_plugin_conns_per_user, 2);
    assert_eq!(c.max_spent_per_user, 64);
    assert_eq!(c.plugin_idle_recheck_interval, Duration::from_secs(60));
    let hold =
        ServerConfig::from_lookup(|k| (k == ENV_IDLE_HOLD_MAX_MS).then(|| "90000".to_owned()));
    assert_eq!(hold.unwrap().idle_hold_max, Duration::from_secs(90));
    let cap = ServerConfig::from_lookup(|k| {
        (k == ENV_MAX_KNOWN_SESSIONS_PER_USER).then(|| " 64 ".to_owned())
    });
    assert_eq!(cap.unwrap().max_known_sessions_per_user, 64);
    assert_eq!(
        ServerConfig::from_lookup(|_| None)
            .unwrap()
            .max_known_sessions_per_user,
        512
    );
    let av = ServerConfig::from_lookup(|k| (k == ENV_SRT_HANDOVER_GRID).then(|| "AV".to_owned()));
    assert_eq!(av.unwrap().srt_handover_grid, HandoverGrid::Av);
    let names = [HandoverGrid::Av, HandoverGrid::Audio].map(HandoverGrid::as_str);
    assert_eq!(names, ["av", "audio"]);
    let max =
        ServerConfig::from_lookup(|k| (k == ENV_SRT_CALLER_LEAD_MS).then(|| "3000".to_owned()));
    assert_eq!(max.unwrap().srt_caller_lead, Duration::from_secs(3));
    let release =
        ServerConfig::from_lookup(|k| (k == ENV_SRT_TIMESTAMPS).then(|| "RELEASE".to_owned()));
    assert_eq!(release.unwrap().srt_timestamps, TimestampMode::Release);
    let names = [TimestampMode::Release, TimestampMode::Capture].map(TimestampMode::as_str);
    assert_eq!(names, ["release", "capture"]);
    for (v, mode) in [
        ("close", VideoOutageMode::Close),
        ("CLOSE", VideoOutageMode::Close),
        (" Fill", VideoOutageMode::Fill),
    ] {
        let m = ServerConfig::from_lookup(|k| (k == ENV_SRT_VIDEO_OUTAGE).then(|| v.to_owned()));
        assert_eq!(m.unwrap().srt_video_outage.mode, mode, "{v}");
    }
    let max =
        ServerConfig::from_lookup(|k| (k == ENV_SRT_VIDEO_OUTAGE_MS).then(|| "10000".to_owned()));
    assert_eq!(
        max.unwrap().srt_video_outage.threshold,
        Duration::from_secs(10)
    );
    let names = [
        VideoOutageMode::Off,
        VideoOutageMode::Close,
        VideoOutageMode::Fill,
    ]
    .map(VideoOutageMode::as_str);
    assert_eq!(names, ["off", "close", "fill"]);
    assert_eq!(c.stats_interval, Duration::ZERO);
    assert_eq!(c.plugin_listen, Some("127.0.0.1:7101".parse().unwrap()));
    assert_eq!(
        c.plugin_dev_sessions,
        Some(PathBuf::from("/tmp/plugin.json"))
    );
    assert_eq!(c.plugin_reliability.latency_us, 150_000);
    assert_eq!(c.plugin_audio, PluginAudioMode::Frame);
    let modes = [
        PluginAudioMode::Release,
        PluginAudioMode::Continuous,
        PluginAudioMode::Frame,
    ];
    assert_eq!(
        modes.map(PluginAudioMode::as_str),
        ["release", "continuous", "frame"]
    );
    for m in modes {
        assert_eq!(PluginAudioMode::parse(&m.as_str().to_uppercase()), Some(m));
    }
    let off = ServerConfig::from_lookup(|v| (v == ENV_PLUGIN_LISTEN).then(|| "off".to_owned()));
    assert!(off.unwrap().plugin_listen.is_none());
    let off = ServerConfig::from_lookup(|v| (v == ENV_SRT_OUTPUT).then(|| "off".to_owned()));
    assert!(off.unwrap().srt_output.is_none());

    let bad = |var: &'static str, value: &'static str| {
        ServerConfig::from_lookup(move |v| (v == var).then(|| value.to_owned())).unwrap_err()
    };
    assert!(bad(ENV_LISTEN, "nope").to_string().contains(ENV_LISTEN));
    assert!(
        bad(ENV_LATENCY_MS, "x")
            .to_string()
            .contains(ENV_LATENCY_MS)
    );
    assert!(
        bad(ENV_LATENCY_MS, "100")
            .to_string()
            .contains(ENV_LATENCY_MS)
    );
    for (var, value) in [
        (ENV_MAX_KNOWN_SESSIONS_PER_USER, "0"),
        (ENV_MAX_KNOWN_SESSIONS_PER_USER, "x"),
        (ENV_RECORD, "maybe"),
        (ENV_RECORD_CLEANUP, "maybe"),
        (ENV_SRT_OUTPUT, "nope"),
        (ENV_SRT_LATENCY_MS, "5"),
        (ENV_SRT_LATENCY_MS, "x"),
        (ENV_SRT_VIDEO_OUTAGE, "drop"),
        (ENV_SRT_VIDEO_OUTAGE, "hold"),
        (ENV_SRT_VIDEO_OUTAGE, "1"),
        (ENV_SRT_VIDEO_OUTAGE_MS, "199"),
        (ENV_SRT_VIDEO_OUTAGE_MS, "10001"),
        (ENV_SRT_VIDEO_OUTAGE_MS, "1.5s"),
        (ENV_SRT_TIMESTAMPS, "phone"),
        (ENV_SRT_HANDOVER_GRID, "video"),
        (ENV_SRT_HANDOVER_GRID, "a/v"),
        (ENV_SRT_HANDOVER_EARLY_MS, "281"),
        (ENV_SRT_HANDOVER_EARLY_MS, "-1"),
        (ENV_SRT_HANDOVER_EARLY_MS, "0.1s"),
        (ENV_SRT_CALLER_LEAD_MS, "3001"),
        (ENV_SRT_CALLER_LEAD_MS, "-1"),
        (ENV_SRT_CALLER_LEAD_MS, "0.4s"),
        (ENV_SRT_MAX_CALLERS, "0"),
        (ENV_SRT_MAX_CALLERS, "65"),
        (ENV_SRT_MAX_CALLERS, "-1"),
        (ENV_SRT_MAX_CALLERS, "four"),
        (ENV_SRT_MAX_CALLERS_NODE, "0"),
        (ENV_SRT_MAX_CALLERS_NODE, "4097"),
        (ENV_STATS_INTERVAL_MS, "x"),
        (ENV_IDLE_HOLD_MAX_MS, "10m"),
        (ENV_IDLE_HOLD_MAX_MS, "-1"),
        (ENV_IDLE_HOLD_MAX_MS, "86400001"),
        (ENV_PLUGIN_LISTEN, "nope"),
        (ENV_PLUGIN_LATENCY_MS, "x"),
        (ENV_PLUGIN_LATENCY_MS, "50"),
        (ENV_PLUGIN_LATENCY_MS, "2500"),
        (ENV_PLUGIN_AUDIO, "resample"),
        (ENV_PLUGIN_MAX_CONNS_PER_USER, "x"),
        (ENV_PLUGIN_MAX_SPENT_PER_USER, "-1"),
        (ENV_PLUGIN_IDLE_RECHECK_MS, "5m"),
    ] {
        assert!(bad(var, value).to_string().contains(var), "{var}={value}");
    }
}

#[test]
fn srt_input_settings() {
    let c = ServerConfig::from_lookup(|_| None).unwrap();
    assert!(
        c.srt_input.is_none() && c.srtla_input.is_none(),
        "off by default"
    );
    let s = &c.srt_input_settings;
    assert_eq!(s.latency, Duration::from_millis(4000));
    assert_eq!((s.srt_loss_max_ttl, s.srtla_loss_max_ttl), (0, 40));
    // Compose passes `SWL_SRTLA_LOSSMAXTTL: ${SWL_SRTLA_LOSSMAXTTL:-}`:
    // an empty or blank value is the default, not 0.
    for blank in ["", "  "] {
        let c = ServerConfig::from_lookup(|v| {
            [ENV_SRT_LOSSMAXTTL, ENV_SRTLA_LOSSMAXTTL]
                .contains(&v)
                .then(|| blank.to_owned())
        })
        .unwrap();
        let s = &c.srt_input_settings;
        assert_eq!((s.srt_loss_max_ttl, s.srtla_loss_max_ttl), (0, 40));
    }
    let s = &c.srt_input_settings;
    assert_eq!((s.max_sessions, s.max_pending), (64, 16));
    assert_eq!(s.max_pending_per_source, 4);
    assert_eq!(s.max_sessions_per_account, 2);
    assert!(s.gate.enabled);
    assert!(s.plugin_feed);
    assert_eq!(s.plugin_hold, Duration::from_millis(100));
    assert_eq!(s.relay, RelayMode::Remux);
    assert!(c.srtla_listen.is_none() && s.srtla_reorder);

    let pairs: &[(&str, &str)] = &[
        (ENV_SRT_INPUT, "0.0.0.0:8888"),
        (ENV_SRTLA_INPUT, "127.0.0.1:8889"),
        (ENV_SRT_INGRESS_LATENCY_MS, "2500"),
        (ENV_SRT_LOSSMAXTTL, "25"),
        (ENV_SRTLA_LOSSMAXTTL, "0"),
        (ENV_SRT_INPUT_MAX_SESSIONS, "8"),
        (ENV_SRT_INPUT_MAX_PENDING, "2"),
        (ENV_SRT_INPUT_MAX_PENDING_PER_SOURCE, "1"),
        (ENV_SRT_INPUT_MAX_PER_ACCOUNT, "3"),
        (ENV_SRT_KEYFRAME_GATE, "off"),
        (ENV_SRT_PLUGIN_FEED, "false"),
        (ENV_SRT_PLUGIN_HOLD_MS, "250"),
        (ENV_SRT_RELAY, "Passthrough"),
        (ENV_SRTLA_LISTEN, "0.0.0.0:5000"),
        (ENV_SRTLA_REORDER, "0"),
    ];
    let lookup = |extra: &'static [(&'static str, &'static str)]| {
        move |v: &str| {
            extra
                .iter()
                .chain(pairs)
                .find(|(k, _)| *k == v)
                .map(|(_, x)| (*x).to_owned())
        }
    };
    let c = ServerConfig::from_lookup(lookup(&[])).unwrap();
    assert_eq!(c.srt_input, Some("0.0.0.0:8888".parse().unwrap()));
    assert_eq!(c.srtla_input, Some("127.0.0.1:8889".parse().unwrap()));
    let s = &c.srt_input_settings;
    assert_eq!(s.latency, Duration::from_millis(2500));
    assert_eq!(
        (s.srt_loss_max_ttl, s.srtla_loss_max_ttl),
        (25, 0),
        "0 still selectable"
    );
    assert_eq!((s.max_sessions, s.max_pending), (8, 2));
    assert_eq!(s.max_pending_per_source, 1);
    assert_eq!(s.max_sessions_per_account, 3);
    assert!(!s.gate.enabled);
    assert!(!s.plugin_feed);
    assert_eq!(s.plugin_hold, Duration::from_millis(250));
    assert_eq!(s.relay, RelayMode::Passthrough);
    assert_eq!(c.srtla_listen, Some("0.0.0.0:5000".parse().unwrap()));
    assert!(!s.srtla_reorder);
    let c = ServerConfig::from_lookup(lookup(&[(ENV_SRT_INPUT, "off")])).unwrap();
    assert!(c.srt_input.is_none());

    let bad = |extra: &'static [(&'static str, &'static str)]| {
        ServerConfig::from_lookup(lookup(extra))
            .unwrap_err()
            .to_string()
    };
    for (extra, var) in [
        (&[(ENV_SRT_INPUT, "nope")][..], ENV_SRT_INPUT),
        (&[(ENV_SRTLA_INPUT, "0.0.0.0:8888")][..], ENV_SRTLA_INPUT),
        (
            &[(ENV_SRT_INGRESS_LATENCY_MS, "10")][..],
            ENV_SRT_INGRESS_LATENCY_MS,
        ),
        (
            &[(ENV_SRT_INGRESS_LATENCY_MS, "4s")][..],
            ENV_SRT_INGRESS_LATENCY_MS,
        ),
        (&[(ENV_SRTLA_LOSSMAXTTL, "5000")][..], ENV_SRTLA_LOSSMAXTTL),
        (&[(ENV_SRT_LOSSMAXTTL, "-1")][..], ENV_SRT_LOSSMAXTTL),
        (
            &[(ENV_SRT_INPUT_MAX_SESSIONS, "0")][..],
            ENV_SRT_INPUT_MAX_SESSIONS,
        ),
        (
            &[(ENV_SRT_INPUT_MAX_PENDING, "0")][..],
            ENV_SRT_INPUT_MAX_PENDING,
        ),
        (
            &[(ENV_SRT_INPUT_MAX_PENDING_PER_SOURCE, "0")][..],
            ENV_SRT_INPUT_MAX_PENDING_PER_SOURCE,
        ),
        (
            &[(ENV_SRT_INPUT_MAX_PENDING_PER_SOURCE, "four")][..],
            ENV_SRT_INPUT_MAX_PENDING_PER_SOURCE,
        ),
        (
            &[(ENV_SRT_INPUT_MAX_PER_ACCOUNT, "0")][..],
            ENV_SRT_INPUT_MAX_PER_ACCOUNT,
        ),
        (
            &[(ENV_SRT_KEYFRAME_GATE, "maybe")][..],
            ENV_SRT_KEYFRAME_GATE,
        ),
        (&[(ENV_SRT_PLUGIN_FEED, "2")][..], ENV_SRT_PLUGIN_FEED),
        (
            &[(ENV_SRT_PLUGIN_HOLD_MS, "2001")][..],
            ENV_SRT_PLUGIN_HOLD_MS,
        ),
        (
            &[(ENV_SRT_PLUGIN_HOLD_MS, "1s")][..],
            ENV_SRT_PLUGIN_HOLD_MS,
        ),
        (&[(ENV_SRT_RELAY, "copy")][..], ENV_SRT_RELAY),
    ] {
        assert!(bad(extra).contains(var), "{extra:?}");
    }
    // The input authorizes at rest-api through the session client
    // (SWIRL-413): nothing else to set.
    let c =
        ServerConfig::from_lookup(|v| (v == ENV_SRT_INPUT).then(|| "0.0.0.0:8888".into())).unwrap();
    assert!(c.srt_input.is_some());
}

/// The old ingest-control settings are gone (SWIRL-421): set, they change
/// nothing (and are not refused, so an old compose file still starts).
#[test]
fn ingest_control_settings_are_ignored() {
    let c = ServerConfig::from_lookup(|v| {
        v.starts_with("SWL_INGEST_CONTROL_")
            .then(|| "http://127.0.0.1:8090".to_owned())
    })
    .unwrap();
    assert!(!format!("{c:?}").contains("8090"));
    assert_eq!(c.report.stats_interval, Duration::from_secs(1));
}

/// Which of them are set (for the one start-up warning): names only.
#[test]
fn stale_ingest_control_settings_are_named() {
    use crate::config::load::stale_control_vars;
    assert!(stale_control_vars(|_| None).is_empty());
    let set = stale_control_vars(|v| match v {
        "SWL_INGEST_CONTROL_URL" => Some("http://ingest-control:8090".into()),
        "SWL_INGEST_CONTROL_SECRET" => Some("s3cret".into()),
        "SWL_INGEST_CONTROL_TIMEOUT_MS" => Some(" ".into()),
        _ => None,
    });
    assert_eq!(set, ["SWL_INGEST_CONTROL_URL", "SWL_INGEST_CONTROL_SECRET"]);
}
