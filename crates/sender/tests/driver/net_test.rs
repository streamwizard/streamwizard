//! The bad-connection test (SWIRL-493) on real loopback sockets.

use std::num::NonZeroU32;

use sender::NetTest;

use super::*;

fn kbit_per_s(bytes: usize, over: Duration) -> f64 {
    bytes as f64 * 8.0 / over.as_secs_f64() / 1_000.0
}

/// CPU time of this whole process (sender, ingest and feeder threads).
#[cfg(target_os = "linux")]
fn cpu_time() -> Duration {
    // SAFETY: an all-zero rusage is valid; getrusage only writes it.
    let mut u: libc::rusage = unsafe { std::mem::zeroed() };
    // SAFETY: `u` is a valid, writable rusage.
    assert_eq!(unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut u) }, 0);
    let tv = |t: libc::timeval| Duration::new(t.tv_sec as u64, t.tv_usec as u32 * 1_000);
    tv(u.ru_utime) + tv(u.ru_stime)
}

#[cfg(not(target_os = "linux"))]
fn cpu_time() -> Duration {
    Duration::ZERO
}

#[test]
fn rate_limit_no_signal_and_back_to_normal() {
    let ingest = TestIngest::start(true);
    let mut c = config(ingest.addr);
    c.idle_timeout = Duration::from_millis(400);
    c.reconnect_hello_interval = Duration::from_millis(100);
    let (s, cbs) = start(c);
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    let s = Arc::new(s);
    // ~530 kbit/s of audio with headers, more than the test lets through.
    let feed = Streamer::start(s.clone());

    // Normal: everything gets through (the ingest hands frames on after
    // its 800 ms delay).
    let n = ingest.frames().len();
    assert!(wait_for(Duration::from_secs(2), || ingest.frames().len() >= n + 20));

    // 300 kbit/s, headers counted: what arrives is the rate, minus the
    // 28 header bytes per datagram the ingest does not see.
    assert!(s.set_net_test(Some(NetTest::Rate(NonZeroU32::new(300).unwrap()))));
    thread::sleep(Duration::from_millis(500));
    let (b0, w0, c0, t0) = (
        ingest.rx_bytes.load(Ordering::Relaxed),
        s.stats().sender_wakes,
        cpu_time(),
        Instant::now(),
    );
    thread::sleep(Duration::from_millis(1_500));
    let (b1, w1, c1, over) = (
        ingest.rx_bytes.load(Ordering::Relaxed),
        s.stats().sender_wakes,
        cpu_time(),
        t0.elapsed(),
    );
    let got = kbit_per_s(b1 - b0, over);
    assert!((230.0..=305.0).contains(&got), "{got:.0} kbit/s");
    // About one timer per datagram (~55/s) plus frames and answers. The
    // wake count misses a zero-wait spin, so the CPU time checks that: a
    // spin would take a whole core.
    let wakes = (w1 - w0) as f64 / over.as_secs_f64();
    let cpu = (c1 - c0).as_secs_f64() / over.as_secs_f64();
    eprintln!("300 kbit/s: {got:.0} kbit/s UDP payload, {wakes:.0} wakes/s, {cpu:.2} cores");
    assert!(wakes < 600.0, "{wakes:.0} wakes/s");
    assert!(cpu < 0.5, "{cpu:.2} cores");

    // No signal: nothing leaves, nothing is heard, the sender says so.
    assert!(s.set_net_test(Some(NetTest::NoSignal)));
    expect(
        &cbs,
        &Cb::State(State::Disconnected),
        Duration::from_secs(2),
    );
    let quiet = ingest.rx_bytes.load(Ordering::Relaxed);
    thread::sleep(Duration::from_millis(300));
    assert_eq!(ingest.rx_bytes.load(Ordering::Relaxed), quiet);
    // What the test dropped shows in the counters.
    assert!(s.stats().datagrams_filtered > 0);

    // Normal again: answered, and new frames arrive.
    assert!(s.set_net_test(None));
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    let n = ingest.frames().len();
    assert!(wait_for(Duration::from_secs(2), || ingest.frames().len() >= n + 20));
    drop(feed);
    let st = s.stop();
    assert_eq!(st.state, State::Stopped);
}

#[test]
fn the_session_end_gets_out_during_no_signal() {
    let ingest = TestIngest::start(true);
    let (s, cbs) = start(config(ingest.addr));
    expect(&cbs, &Cb::State(State::Connected), Duration::from_secs(2));
    assert!(s.set_net_test(Some(NetTest::NoSignal)));
    thread::sleep(Duration::from_millis(50));
    let before = ingest.controls.lock().unwrap().len();
    s.stop();
    // The ingest heard the session end's copies.
    assert!(wait_for(Duration::from_secs(1), || ingest
        .controls
        .lock()
        .unwrap()
        .len()
        >= before + 3));
    assert!(!s.set_net_test(None), "stopped");
}
