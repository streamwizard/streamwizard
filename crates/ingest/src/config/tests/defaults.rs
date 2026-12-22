use super::*;

#[test]
fn safe_defaults() {
    let c = ServerConfig::from_lookup(|_| None).unwrap();
    assert!(!c.record, "recording off by default");
    assert_eq!(c.record_max_session_bytes, 4096 * MIB);
    assert_eq!(c.record_max_total_bytes, 20 * 1024 * MIB);
    assert_eq!(c.record_queue, 512);
    assert!(c.record_write_hook.is_none());
    let srt = c.srt_output.unwrap();
    let plugin = c.plugin_listen.unwrap();
    assert!(srt.ip().is_loopback() && srt.port() == 9000, "{srt}");
    assert!(
        plugin.ip().is_loopback() && plugin.port() == 7001,
        "{plugin}"
    );
    assert!(!is_exposed(srt) && !is_exposed(plugin));
    // The phone listener stays public by design.
    assert!(is_exposed(c.listen));

    let c = ServerConfig::from_lookup(|v| {
        Some(
            match v {
                ENV_RECORD => "1",
                ENV_RECORD_MAX_SESSION_MIB => "100",
                ENV_RECORD_MAX_TOTAL_MIB => " 1000 ",
                ENV_SRT_OUTPUT => "0.0.0.0:9000",
                ENV_PLUGIN_LISTEN => "[::]:7001",
                _ => return None,
            }
            .to_owned(),
        )
    })
    .unwrap();
    assert!(c.record);
    assert_eq!(c.record_max_session_bytes, 100 * MIB);
    assert_eq!(c.record_max_total_bytes, 1000 * MIB);
    assert!(is_exposed(c.srt_output.unwrap()));
    assert!(is_exposed(c.plugin_listen.unwrap()));
    for on in ["1", "true", "yes", "on", "ON"] {
        let c = ServerConfig::from_lookup(|v| (v == ENV_RECORD).then(|| on.to_owned()));
        assert!(c.unwrap().record, "{on}");
        let c = ServerConfig::from_lookup(|v| (v == ENV_RECORD_CLEANUP).then(|| on.to_owned()));
        assert!(c.unwrap().record_cleanup, "{on}");
    }
    // Deleting recordings is opt-in.
    assert!(!ServerConfig::default().record_cleanup);
    for off in ["0", "false", "no", "off", "OFF"] {
        let c = ServerConfig::from_lookup(|v| (v == ENV_RECORD_CLEANUP).then(|| off.to_owned()));
        assert!(!c.unwrap().record_cleanup, "{off}");
    }

    let bad = |var: &'static str, value: &'static str| {
        ServerConfig::from_lookup(move |v| (v == var).then(|| value.to_owned())).unwrap_err()
    };
    for (var, value) in [
        (ENV_RECORD_MAX_SESSION_MIB, "0"),
        (ENV_RECORD_MAX_SESSION_MIB, "-1"),
        (ENV_RECORD_MAX_SESSION_MIB, "4G"),
        (ENV_RECORD_MAX_TOTAL_MIB, "0"),
        (ENV_RECORD_MAX_TOTAL_MIB, "1.5"),
        (ENV_RECORD_MAX_TOTAL_MIB, "99999999999999999"),
        (ENV_UDP_RCVBUF_MIB, "257"),
        (ENV_UDP_RCVBUF_MIB, "-1"),
        (ENV_UDP_RCVBUF_MIB, "8M"),
    ] {
        assert!(bad(var, value).to_string().contains(var), "{var}={value}");
    }
    for (value, bytes) in [
        ("0", 0),
        ("1", 1 << 20),
        (" 16 ", 16 << 20),
        ("256", 256 << 20),
    ] {
        let c = ServerConfig::from_lookup(|v| (v == ENV_UDP_RCVBUF_MIB).then(|| value.to_owned()));
        assert_eq!(c.unwrap().udp_rcvbuf_bytes, bytes, "{value}");
    }
}

#[test]
fn lookup_budget_defaults_and_validation() {
    let c = ServerConfig::from_lookup(|_| None).unwrap();
    assert_eq!(c.lookup_limits, LookupLimits::default());
    let mut c = ServerConfig::default();
    c.lookup_limits.per_source_in_flight = 0;
    assert!(c.validate().is_err());
    let mut c = ServerConfig::default();
    c.lookup_limits.node.per_second = f64::NAN;
    assert!(c.validate().is_err());
    let mut c = ServerConfig::default();
    c.lookup_limits.misses.burst = 0;
    assert!(c.validate().is_err());
}

#[test]
fn new_lookups_leave_room_for_resumes() {
    let c = ServerConfig::default();
    assert_eq!((c.max_new_lookups, c.max_pending_lookups), (24, 32));
    let with = |max_new_lookups| ServerConfig {
        max_new_lookups,
        ..ServerConfig::default()
    };
    for bad in [0, 32, 33] {
        assert!(with(bad).validate().is_err(), "{bad}");
    }
    assert!(with(31).validate().is_ok());
}

#[test]
fn bitrate_tuning_preset() {
    let c = ServerConfig::from_lookup(|_| None).unwrap();
    assert_eq!(c.bitrate.tuning_preset, "default");
    assert_eq!(c.bitrate.session_config(6000).tuning, Tuning::default());
    for name in PRESETS {
        let c =
            ServerConfig::from_lookup(|v| (v == ENV_BITRATE_TUNING).then(|| format!(" {name} ")))
                .unwrap();
        assert_eq!(c.bitrate.tuning_preset, name);
        assert_eq!(
            c.bitrate.session_config(6000).tuning,
            preset(name).unwrap(),
            "{name}"
        );
    }
    // The dispersion switch applies on top.
    let c = ServerConfig::from_lookup(|v| match v {
        ENV_BITRATE_TUNING => Some("s209-all".to_owned()),
        ENV_BITRATE_DISPERSION_RAMP => Some("0".to_owned()),
        _ => None,
    })
    .unwrap();
    let t = c.bitrate.session_config(6000).tuning;
    assert!(!t.dispersion_ramp && t.anchor_floor == 0.7 && t.hyst_band == 0.15);
    for value in ["s209", "DEFAULT", "s209-all,s209-cap", "swirl38"] {
        let e = ServerConfig::from_lookup(|v| (v == ENV_BITRATE_TUNING).then(|| value.to_owned()))
            .unwrap_err()
            .to_string();
        assert!(e.contains(ENV_BITRATE_TUNING), "{value}: {e}");
        // The error names every preset.
        for name in PRESETS {
            assert!(e.contains(name), "{e} lacks {name}");
        }
    }
}

#[test]
fn bitrate_settings() {
    let c = ServerConfig::from_lookup(|_| None).unwrap();
    assert_eq!(c.bitrate, BitrateSettings::default());
    assert!(c.bitrate.enabled && c.bitrate.dispersion_ramp);
    assert_eq!(c.bitrate.fixed_kbps, None, "fixed-target mode off");
    assert_eq!(c.bitrate.session_config(6000).fixed_kbps, None);
    assert!(c.bitrate_trace_dir.is_none(), "bitrate trace off");
    assert_eq!(
        (c.bitrate.min_kbps, c.bitrate.start_kbps, c.bitrate.max_kbps),
        (500, 2500, 6000)
    );
    let s = c.bitrate.session_config(6000);
    assert!(s.enabled && s.tuning.dispersion_ramp);
    assert_eq!(
        s.limits,
        Limits {
            floor_kbps: 500,
            ceiling_kbps: 6000,
            start_kbps: 2500
        }
    );
    // A session ceiling below the start caps the start.
    assert_eq!(c.bitrate.session_config(2000).limits.start_kbps, 2000);
    assert!(c.bitrate.valid_ceiling(500) && c.bitrate.valid_ceiling(50_000));
    assert!(!c.bitrate.valid_ceiling(499) && !c.bitrate.valid_ceiling(50_001));

    let c = ServerConfig::from_lookup(|v| {
        Some(
            match v {
                ENV_BITRATE_CONTROL => "off",
                ENV_BITRATE_MAX_KBPS => "8000",
                ENV_BITRATE_MIN_KBPS => " 800 ",
                ENV_BITRATE_START_KBPS => "3000",
                ENV_BITRATE_DISPERSION_RAMP => "0",
                _ => return None,
            }
            .to_owned(),
        )
    })
    .unwrap();
    assert_eq!(
        c.bitrate,
        BitrateSettings {
            enabled: false,
            max_kbps: 8000,
            min_kbps: 800,
            start_kbps: 3000,
            dispersion_ramp: false,
            fixed_kbps: None,
            tuning_preset: "default",
        }
    );
    assert!(!c.bitrate.session_config(8000).enabled);
    assert!(!c.bitrate.session_config(8000).tuning.dispersion_ramp);
    let c = ServerConfig::from_lookup(|v| {
        Some(
            match v {
                ENV_BITRATE_FIXED_KBPS => " 2500 ",
                ENV_BITRATE_TRACE_DIR => "/data/traces/bitrate",
                _ => return None,
            }
            .to_owned(),
        )
    })
    .unwrap();
    assert_eq!(c.bitrate.fixed_kbps, Some(2500));
    assert_eq!(c.bitrate.session_config(6000).fixed_kbps, Some(2500));
    assert_eq!(
        c.bitrate_trace_dir,
        Some(PathBuf::from("/data/traces/bitrate"))
    );

    let bad = |pairs: &'static [(&'static str, &'static str)]| {
        ServerConfig::from_lookup(move |v| {
            pairs
                .iter()
                .find(|(k, _)| *k == v)
                .map(|(_, x)| (*x).to_owned())
        })
        .unwrap_err()
        .to_string()
    };
    for (pairs, var) in [
        (&[(ENV_BITRATE_MAX_KBPS, "99")][..], ENV_BITRATE_MAX_KBPS),
        (&[(ENV_BITRATE_MAX_KBPS, "50001")][..], ENV_BITRATE_MAX_KBPS),
        (&[(ENV_BITRATE_MAX_KBPS, "6M")][..], ENV_BITRATE_MAX_KBPS),
        (&[(ENV_BITRATE_MIN_KBPS, "50")][..], ENV_BITRATE_MIN_KBPS),
        (&[(ENV_BITRATE_MIN_KBPS, "7000")][..], ENV_BITRATE_MIN_KBPS),
        (
            &[(ENV_BITRATE_START_KBPS, "400")][..],
            ENV_BITRATE_START_KBPS,
        ),
        (
            &[(ENV_BITRATE_START_KBPS, "6001")][..],
            ENV_BITRATE_START_KBPS,
        ),
        (
            &[(ENV_BITRATE_START_KBPS, "-1")][..],
            ENV_BITRATE_START_KBPS,
        ),
        (&[(ENV_BITRATE_CONTROL, "maybe")][..], ENV_BITRATE_CONTROL),
        (
            &[(ENV_BITRATE_FIXED_KBPS, "499")][..],
            ENV_BITRATE_FIXED_KBPS,
        ),
        (
            &[(ENV_BITRATE_FIXED_KBPS, "6001")][..],
            ENV_BITRATE_FIXED_KBPS,
        ),
        (
            &[(ENV_BITRATE_FIXED_KBPS, "2.5M")][..],
            ENV_BITRATE_FIXED_KBPS,
        ),
        (
            &[(ENV_BITRATE_FIXED_KBPS, "2500"), (ENV_BITRATE_CONTROL, "0")][..],
            ENV_BITRATE_FIXED_KBPS,
        ),
        (
            &[(ENV_BITRATE_DISPERSION_RAMP, "2")][..],
            ENV_BITRATE_DISPERSION_RAMP,
        ),
    ] {
        assert!(bad(pairs).contains(var), "{pairs:?}");
    }
}

/// Loopback and private ranges are not exposed; public addresses and
/// every interface are (SWIRL-503).
#[test]
fn exposed_addresses() {
    for private in [
        "127.0.0.1:1",
        "10.0.0.5:1",
        "172.16.0.1:1",
        "192.168.1.2:1",
        "169.254.1.1:1",
        "100.64.0.1:1",
        "100.127.255.254:1",
        "[::1]:1",
        "[fd7a:115c:a1e0::1]:1",
        "[fe80::1]:1",
        "[::ffff:192.168.1.2]:1",
    ] {
        assert!(!is_exposed(private.parse().unwrap()), "{private}");
    }
    for public in [
        "0.0.0.0:1",
        "[::]:1",
        "8.8.8.8:1",
        "100.128.0.1:1",
        "100.63.255.255:1",
        "172.32.0.1:1",
        "[2001:db8::1]:1",
        "[::ffff:8.8.8.8]:1",
    ] {
        assert!(is_exposed(public.parse().unwrap()), "{public}");
    }
}
