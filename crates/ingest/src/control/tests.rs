use super::*;

fn auth() -> Authorization {
    Authorization {
        session_id: "0d3f8a2e-0000-4000-8000-000000000139".into(),
        user_id: "4b1d7c2e-0000-4000-8000-000000000001".into(),
        output_keys: vec!["out-1".into()].into(),
        srt_passphrase: None,
    }
}

#[test]
fn defaults_are_valid() {
    let c = ControlConfig::default();
    assert!(c.validate().is_ok());
    assert_eq!(c.stats_interval, Duration::from_secs(1));
    assert_eq!(c.report_gap, Duration::from_secs(5));
    assert_eq!(c.batch_interval, BATCH_INTERVAL);
    let bad = ControlConfig {
        stats_queue: 0,
        ..ControlConfig::default()
    };
    assert!(bad.validate().is_err());
}

#[test]
fn credential_and_authorization_debug_redact() {
    let k = Credential::StreamKey(SecretString::from("live_abcdef123456"));
    assert_eq!(format!("{k:?}"), "StreamKey([REDACTED])");
    let id = SessionId::new(0x139).unwrap();
    assert_eq!(
        format!("{:?}", Credential::LiveSession(id)),
        "LiveSession(0000000000000139)"
    );
    let dbg = format!("{:?}", auth());
    assert!(!dbg.contains("out-1") && !dbg.contains("4b1d7c2e"), "{dbg}");
}

#[test]
fn stats_leave_unknown_fields_out() {
    let json = serde_json::to_value(StatsReport::default()).unwrap();
    assert_eq!(json, serde_json::json!({}));
    let r = StatsReport {
        kbps: Some(2500.0),
        pkt_recv_loss: Some(3),
        ..StatsReport::default()
    };
    assert_eq!(
        serde_json::to_value(r).unwrap(),
        serde_json::json!({"kbps": 2500.0, "pkt_recv_loss": 3})
    );
}
