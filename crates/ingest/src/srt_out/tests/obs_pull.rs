use super::*;

/// SWIRL-89: the panel's pull URL says `latency=300`, which ffmpeg (OBS's
/// Media Source) reads in µs, so OBS asks for 0 ms. SRT takes the larger of
/// both sides: the caller gets the output's latency, as from ingest-media's
/// listener (`INGEST_SRT_EGRESS_LATENCY_MS`, 300).
#[test]
fn obs_asking_for_no_latency_gets_the_output_latency() {
    let out = SrtOutput::start(
        "127.0.0.1:0".parse().unwrap(),
        Duration::from_millis(300),
        16,
        Duration::ZERO,
        CallerCaps::default(),
        Arc::new(ServerStats::default()),
    )
    .expect("SRT output starts");
    let (_reg, mut rx) = out.register(sid(89), &keys(&[K]));
    let options = Options {
        latency: Some(Duration::ZERO),
        stream_id: Some(K.to_owned()),
        connect_timeout: Some(Duration::from_secs(1)),
        ..Options::default()
    };
    let sock = SrtSocket::connect(out.local_addr(), &options).expect("live key accepted");
    assert_eq!(sock.latency().unwrap(), Duration::from_millis(300));
    assert!(handed(&mut rx).is_some(), "the caller reaches the session");
}
