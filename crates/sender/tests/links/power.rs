use super::*;
use sender::PowerConfig;

/// A two-link sender against the test ingest, connected, both links
/// measured.
fn two_link_sender(ingest: &TestIngest, power: PowerConfig) -> Sender {
    let mut c = SenderConfig::new(SID, Zeroizing::new(secret()), ingest.addr);
    c.reliability = ReliabilityConfig::with_latency(LATENCY_US);
    c.bind = Some("127.0.0.1:0".parse().unwrap());
    c.stats_interval = Duration::from_millis(20);
    c.power = power;
    let mut cell = LinkConfig::new(1, LinkKind::Cellular);
    cell.bind = Some("127.0.0.1:0".parse().unwrap());
    c.links = vec![cell];
    let s = Sender::start(c, Box::new(NoCallbacks)).unwrap();
    assert!(wait_for(Duration::from_secs(2), || s.stats().state
        == State::Connected));
    assert!(wait_for(Duration::from_secs(2), || s
        .link_stats()
        .iter()
        .all(|l| l.alive && l.rtt_samples > 0)));
    s
}

/// SWIRL-476: the power counters advance on a real stream, and each
/// receive thread is named after its link.
#[test]
fn power_counters_advance() {
    let ingest = TestIngest::start();
    let s = two_link_sender(&ingest, PowerConfig::default());
    let (mut i, mut sent) = (0, Vec::new());
    stream(&s, Duration::from_millis(400), &mut i, &mut sent);
    let st = s.stats();
    let audio = sent.iter().filter(|g| g.0 == FrameType::Audio).count() as u64;
    assert_eq!(st.frames_in_audio, audio);
    assert_eq!(st.frames_in_video, sent.len() as u64 - audio);
    // Only waits that slept count (pacer tokens and timers wake it too).
    assert!(st.sender_wakes > 0);
    let ls = s.link_stats();
    assert_eq!(ls.len(), 2);
    for l in &ls {
        assert!(l.probes_sent > 0, "{l:?}");
        assert!(l.send_syscalls > 0 && l.send_syscalls <= l.datagrams_sent + l.send_errors);
        assert!(l.rx_datagrams > 0 && l.rx_wakes >= l.rx_datagrams, "{l:?}");
    }
    assert!(ls.iter().map(|l| l.keepalives_sent).sum::<u64>() > 0);
    assert!(ls.iter().map(|l| l.audio_copies).sum::<u64>() > 0);
    assert_eq!(
        ls.iter().map(|l| l.send_syscalls).sum::<u64>(),
        s.stats().send_syscalls
    );
    #[cfg(target_os = "linux")]
    {
        let names: Vec<String> = std::fs::read_dir("/proc/self/task")
            .unwrap()
            .filter_map(|t| std::fs::read_to_string(t.ok()?.path().join("comm")).ok())
            .map(|n| n.trim().to_owned())
            .collect();
        for want in ["swl-rx-0", "swl-rx-1", "swl-sender"] {
            assert!(names.iter().any(|n| n == want), "{want} in {names:?}");
        }
    }
}

/// Audio copies off: no audio copy on any link, and every frame arrives.
#[test]
fn audio_copies_off_sends_no_copies() {
    let ingest = TestIngest::start();
    let power = PowerConfig {
        audio_copies: false,
        ..PowerConfig::default()
    };
    let s = two_link_sender(&ingest, power);
    let (mut i, mut sent) = (0, Vec::new());
    stream(&s, Duration::from_millis(400), &mut i, &mut sent);
    assert!(sent.iter().any(|g| g.0 == FrameType::Audio));
    assert!(wait_for(Duration::from_secs(2), || ingest
        .frames
        .lock()
        .unwrap()
        .len()
        >= sent.len()));
    assert!(s.link_stats().iter().all(|l| l.audio_copies == 0));
}

/// SWIRL-477: with the silent standby on, the cellular link goes dormant
/// after 10 s of a healthy Wi-Fi link and then sends nothing at all: no
/// probe, no probe reply and no reconnect `LINK_HELLO` although it has
/// no round trip any more. About 12 s of real time.
#[test]
fn silent_standby_sends_nothing_on_the_dormant_link() {
    let ingest = TestIngest::start();
    let power = PowerConfig {
        standby_silent: true,
        ..PowerConfig::default()
    };
    let s = two_link_sender(&ingest, power);
    // One late reply on a busy machine starts the 10 s again.
    assert!(wait_for(Duration::from_secs(35), || s
        .stats()
        .standby_dormant
        == 1));
    let sent_on = |id: u8| {
        s.link_stats()
            .iter()
            .find(|l| l.link_id == id)
            .map(|l| l.datagrams_sent)
            .unwrap()
    };
    let (cell, wifi) = (sent_on(1), sent_on(0));
    // Past the link timeout and a reconnect hello interval.
    std::thread::sleep(Duration::from_millis(1_500));
    assert_eq!(sent_on(1), cell, "the dormant link sends nothing");
    assert!(sent_on(0) > wifi + 10, "the primary keeps probing");
    let st = s.stats();
    assert_eq!((st.standby_dormant, st.standby_wakes), (1, 0));
    // Not reported dead.
    assert!(s.link_stats().iter().all(|l| l.alive));
}
