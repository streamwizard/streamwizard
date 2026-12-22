//! Live caller caps per output key and per node (SWIRL-458).

use super::*;

const K2: &str = "key-two";

fn capped(per_key: usize, node: usize) -> (SrtOutput, Arc<ServerStats>) {
    let stats = Arc::new(ServerStats::default());
    let out = SrtOutput::start(
        "127.0.0.1:0".parse().unwrap(),
        Duration::from_millis(120),
        16,
        Duration::ZERO,
        CallerCaps { per_key, node },
        stats.clone(),
    )
    .expect("SRT output starts");
    (out, stats)
}

fn live(out: &SrtOutput, key: &str) -> usize {
    lock(&out.routes).callers.get(key).copied().unwrap_or(0)
}

fn rejected(stats: &ServerStats) -> u64 {
    stats.srt_rejected.load(Ordering::Relaxed)
}

/// A relayed-TS session that starts callers at once (no gate), so its
/// sender threads send and notice a closed caller.
fn relay_session() -> SessionOutput {
    let gate = GateConfig {
        enabled: false,
        ..GateConfig::default()
    };
    SessionOutput::passthrough(RouteOwner::SrtInput(458), 64, Arc::default(), gate)
}

/// Connects a caller of `key` and attaches it to `session`.
fn join(
    out: &SrtOutput,
    key: &str,
    rx: &mut mpsc::Receiver<Incoming>,
    session: &mut SessionOutput,
    reg: &Registration,
) -> SrtSocket {
    let sock = connect(out, key).expect("caller accepted");
    let caller = handed(rx).expect("the caller reaches the session");
    assert!(session.attach(caller, reg));
    sock
}

/// Waits up to 3 s for `key`'s live callers to reach `n`.
fn wait_live(out: &SrtOutput, key: &str, n: usize, mut tick: impl FnMut()) -> bool {
    let end = Instant::now() + Duration::from_secs(3);
    while Instant::now() < end {
        if live(out, key) == n {
            return true;
        }
        tick();
        std::thread::sleep(Duration::from_millis(10));
    }
    false
}

#[test]
fn one_caller_over_the_key_cap_is_rejected_in_the_handshake() {
    let _timing = timing();
    let (out, stats) = capped(2, 64);
    let (reg, mut rx) = out.register(sid(1), &keys(&[K]));
    let mut session = SessionOutput::new(sid(1), 16, Arc::new(ServerStats::default()));
    let _a = join(&out, K, &mut rx, &mut session, &reg);
    let _b = join(&out, K, &mut rx, &mut session, &reg);
    // One sender thread per caller, each holding its slot.
    assert_eq!((live(&out, K), session.callers()), (2, 2));

    let before = rejected(&stats);
    let start = Instant::now();
    let e = connect(&out, K).unwrap_err();
    assert_eq!(
        e.reject_reason(),
        Some(1402),
        "overload, not a timeout: {e}"
    );
    assert!(start.elapsed() < Duration::from_millis(900), "seen at once");
    assert_eq!(rejected(&stats), before + 1);
    assert!(handed(&mut rx).is_none(), "no socket for it");
    assert_eq!(
        (live(&out, K), session.callers()),
        (2, 2),
        "no thread for it"
    );
    assert_eq!(out.caller_caps().per_key, 2);
}

#[test]
fn the_node_cap_counts_every_key() {
    let _timing = timing();
    let (out, stats) = capped(4, 2);
    let (_reg, mut rx) = out.register(sid(2), &keys(&[K, K2]));
    let _a = connect(&out, K).expect("first key");
    let _b = connect(&out, K2).expect("second key");
    // Accepted callers hold their slots before a session attaches them.
    let held = [handed(&mut rx).unwrap(), handed(&mut rx).unwrap()];
    assert_eq!((live(&out, K), live(&out, K2)), (1, 1));

    let before = rejected(&stats);
    let e = connect(&out, K).unwrap_err();
    assert_eq!(e.reject_reason(), Some(1402), "{e}");
    assert_eq!(rejected(&stats), before + 1);

    // A caller dropped before it was attached gives its slot back.
    drop(held);
    assert_eq!((live(&out, K), live(&out, K2)), (0, 0));
    let _c = connect(&out, K).expect("room again");
}

#[test]
fn a_closed_caller_frees_its_slot() {
    let _timing = timing();
    let (out, _) = capped(1, 64);
    let (reg, mut rx) = out.register(RouteOwner::SrtInput(458), &keys(&[K]));
    let mut session = relay_session();
    let a = join(&out, K, &mut rx, &mut session, &reg);
    assert_eq!(
        connect(&out, K).unwrap_err().reject_reason(),
        Some(1402),
        "the key is full"
    );

    drop(a);
    // The sender thread ends at its next failed send.
    let ts = crate::ts_gate::tests::fixture_ts();
    let mut msgs = ts.chunks(MESSAGE_LEN).cycle();
    assert!(
        wait_live(&out, K, 0, || session.on_ts(msgs.next().unwrap())),
        "the slot is freed once the thread notices the close"
    );
    let _b = join(&out, K, &mut rx, &mut session, &reg);
    assert_eq!(live(&out, K), 1);
}

#[test]
fn ending_the_session_frees_its_callers_slots() {
    let _timing = timing();
    let (out, _) = capped(4, 64);
    let (reg, mut rx) = out.register(sid(3), &keys(&[K]));
    let mut session = SessionOutput::new(sid(3), 16, Arc::new(ServerStats::default()));
    let _a = join(&out, K, &mut rx, &mut session, &reg);
    let _b = join(&out, K, &mut rx, &mut session, &reg);
    drop(session);
    assert!(wait_live(&out, K, 0, || {}), "sender threads ended");
}

/// OBS reconnecting (two sources) while its old callers are still
/// counted (not yet seen as gone: here they stay connected) fits under
/// the default cap.
#[test]
fn obs_reconnects_next_to_its_stale_callers() {
    let _timing = timing();
    let (out, _) = capped(DEFAULT_CALLER_CAPS.per_key, DEFAULT_CALLER_CAPS.node);
    let (reg, mut rx) = out.register(sid(4), &keys(&[K]));
    let mut session = SessionOutput::new(sid(4), 16, Arc::new(ServerStats::default()));
    let _old = [
        join(&out, K, &mut rx, &mut session, &reg),
        join(&out, K, &mut rx, &mut session, &reg),
    ];
    let _new = [
        join(&out, K, &mut rx, &mut session, &reg),
        join(&out, K, &mut rx, &mut session, &reg),
    ];
    assert_eq!(live(&out, K), 4, "the old ones still hold their slots");
    let e = connect(&out, K).unwrap_err();
    assert_eq!(e.reject_reason(), Some(1402), "{e}");
}

/// A caller still waiting for its first keyframe sends nothing; closed,
/// its thread sees the socket state and frees the slot anyway.
#[test]
fn a_closed_waiting_caller_frees_its_slot_without_media() {
    let _timing = timing();
    let (out, _) = capped(1, 64);
    let (reg, mut rx) = out.register(sid(5), &keys(&[K]));
    let mut session = SessionOutput::new(sid(5), 16, Arc::new(ServerStats::default()));
    let a = join(&out, K, &mut rx, &mut session, &reg);
    drop(a);
    let start = Instant::now();
    assert!(wait_live(&out, K, 0, || {}), "freed with no keyframe sent");
    assert!(
        start.elapsed() < Duration::from_secs(1),
        "{:?}",
        start.elapsed()
    );
    let _b = join(&out, K, &mut rx, &mut session, &reg);
}

#[test]
fn slots_count_per_key_and_node() {
    let routes = Arc::new(Mutex::new(Routes {
        caps: CallerCaps {
            per_key: 2,
            node: 3,
        },
        ..Routes::default()
    }));
    let a1 = CallerSlot::take(&routes, K).unwrap();
    let a2 = CallerSlot::take(&routes, K).unwrap();
    assert!(CallerSlot::take(&routes, K).is_none(), "key cap");
    let b1 = CallerSlot::take(&routes, K2).unwrap();
    assert!(CallerSlot::take(&routes, K2).is_none(), "node cap");
    assert!(!format!("{a1:?}").contains(K), "Debug hides the key");
    drop(a1);
    assert!(
        CallerSlot::take(&routes, K2).is_some(),
        "freed, dropped again"
    );
    drop((a2, b1));
    let r = lock(&routes);
    assert!(r.callers.is_empty() && r.callers_total == 0);
}
