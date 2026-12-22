use super::*;
use crate::lookup_budget::{LookupLimits, OverBudget};
use crate::ratelimit::RateLimit;
use protocol::PacketType;

mod echo;

const SRC: &str = "192.0.2.7:4000";

/// A dispatcher whose sources get `burst` invalid datagrams, never
/// refilled; the default lookup budget.
async fn dispatcher(burst: u32) -> (Dispatcher, mpsc::Receiver<LookupDone>) {
    dispatcher_with(burst, LookupLimits::default()).await
}

async fn dispatcher_with(
    burst: u32,
    lookup_limits: LookupLimits,
) -> (Dispatcher, mpsc::Receiver<LookupDone>) {
    let config = ServerConfig {
        invalid_limit: RateLimit {
            burst,
            per_second: 0.0,
        },
        lookup_limits,
        ..ServerConfig::default()
    };
    let now = Instant::now();
    let (lookup_tx, lookup_rx) = mpsc::channel(config.max_pending_lookups);
    let socket = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let client = SessionClient::new("http://127.0.0.1:9", "unit-test-node-key").unwrap();
    let d = Dispatcher {
        limiter: Arc::new(Mutex::new(InvalidLimiter::new(
            config.invalid_limit,
            config.max_tracked_sources,
            now,
        ))),
        echo: EchoLimiter::new(EchoLimits::default(), config.max_tracked_sources, now),
        lookup_budget: LookupLimiter::new(lookup_limits, config.max_tracked_sources, now),
        keys: KeyRing::new(
            config.max_known_sessions,
            config.max_known_sessions_per_user,
            config.max_parked_sessions,
            OffsetDateTime::now_utc() - Duration::from_secs(3600),
        ),
        socket: Arc::new(socket),
        config: Arc::new(config),
        client: Arc::new(client),
        stats: Arc::new(ServerStats::default()),
        srt: None,
        plugin: None,
        recordings: None,
        control: None,
        table: HashMap::new(),
        tasks: HashMap::new(),
        pending: 0,
        pending_new: 0,
        negative: NegativeCache::default(),
        lookup_tx,
        sessions: JoinSet::new(),
        reject_log: LogLimiter::new(10),
        budget_log: LogLimiter::new(1),
        rate_limited_log: LogLimiter::new(1),
        last_summary: (now, StatsSnapshot::default()),
        stall_log: StallLog::new(Duration::from_secs(1)),
    };
    (d, lookup_rx)
}

fn src() -> SocketAddr {
    SRC.parse().unwrap()
}

fn hello(id: u64) -> [u8; protocol::CLEAR_HEADER_LEN] {
    ClearHeader {
        packet_type: PacketType::LinkHello,
        link_id: 0,
        session_id: id,
        tx_counter: 0,
    }
    .to_bytes()
}

fn sid(n: u64) -> SessionId {
    SessionId::new(n).unwrap()
}

/// Takes `n` tokens of the source with malformed datagrams.
fn junk(d: &mut Dispatcher, n: usize) {
    for _ in 0..n {
        d.on_datagram(&[0u8], src());
    }
}

/// Whether the source still has a token (asks without taking one).
fn has_budget(d: &Dispatcher) -> bool {
    lock(&d.limiter).allows(src().ip(), Instant::now())
}

/// An id whose keys are spent (refused at checkout: no `created_at`).
fn spend(d: &mut Dispatcher, id: SessionId) {
    let now = OffsetDateTime::now_utc();
    let refused = d.keys.checkout(
        id,
        "test-user",
        SecretBox::new(Box::new([7u8; SESSION_SECRET_LEN])),
        None,
        now + Duration::from_secs(3600),
        now,
    );
    assert!(matches!(refused, Err(Refused::NoCreatedAt)));
    assert_eq!(d.keys.status(id), KeyStatus::Spent);
}

/// An id whose session ended idle: keys parked.
fn park(d: &mut Dispatcher, id: SessionId) {
    let now = OffsetDateTime::now_utc();
    let expires = now + Duration::from_secs(3600);
    let (lease, _) = d
        .keys
        .checkout(
            id,
            "test-user",
            SecretBox::new(Box::new([7u8; SESSION_SECRET_LEN])),
            Some(now),
            expires,
            now,
        )
        .unwrap();
    assert!(matches!(
        d.keys.check_in(lease, true, expires, now),
        CheckIn::Parked { .. }
    ));
    assert_eq!(d.keys.status(id), KeyStatus::Parked);
}

#[tokio::test]
async fn spent_id_is_never_charged() {
    let (mut d, _rx) = dispatcher(2).await;
    let id = sid(178_001);
    spend(&mut d, id);
    for _ in 0..50 {
        d.on_datagram(&hello(id.get()), src());
    }
    let s = d.stats.snapshot();
    assert_eq!((s.unknown_session, s.keys_spent_dropped), (50, 50));
    assert_eq!((s.rate_limited, s.lookups), (0, 0));
    // The source's 2 tokens are all still there.
    junk(&mut d, 2);
    assert_eq!(d.stats.snapshot().malformed, 2);
    assert!(!has_budget(&d));
    // Over budget, the spent id is still not rate limited.
    d.on_datagram(&hello(id.get()), src());
    let s = d.stats.snapshot();
    assert_eq!((s.keys_spent_dropped, s.rate_limited), (51, 0));
}

#[tokio::test]
async fn negative_cached_unheld_id_is_charged_and_budget_gated() {
    let (mut d, _rx) = dispatcher(3).await;
    let id = sid(178_002);
    d.negative
        .insert(id.get(), Instant::now() + Duration::from_secs(10));
    for _ in 0..5 {
        d.on_datagram(&hello(id.get()), src());
    }
    let s = d.stats.snapshot();
    assert_eq!(s.unknown_session, 3, "three charged: {s:?}");
    assert_eq!(s.rate_limited, 2, "then dropped unread: {s:?}");
    assert_eq!(s.lookups, 0);
    assert!(!has_budget(&d));
}

#[tokio::test]
async fn new_id_from_a_source_over_budget_is_not_looked_up() {
    let (mut d, _rx) = dispatcher(1).await;
    junk(&mut d, 1);
    d.on_datagram(&hello(178_003), src());
    let s = d.stats.snapshot();
    assert_eq!((s.rate_limited, s.unknown_session, s.lookups), (1, 0, 0));
    assert!(d.table.is_empty());
}

#[tokio::test]
async fn live_session_gets_its_datagrams_from_a_source_over_budget() {
    let (mut d, _rx) = dispatcher(1).await;
    let id = sid(178_004);
    let (tx, mut queue) = mpsc::channel(16);
    d.table.insert(id.get(), Entry::Active(tx));
    junk(&mut d, 5);
    assert!(!has_budget(&d));
    for _ in 0..10 {
        d.on_datagram(&hello(id.get()), src());
    }
    let s = d.stats.snapshot();
    assert_eq!(s.rate_limited, 4, "only the junk: {s:?}");
    assert_eq!(queue.len(), 10, "every datagram reaches the session");
    assert_eq!(queue.try_recv().unwrap().header.session_id, id.get());
}

#[tokio::test]
async fn parked_id_from_a_source_over_budget_starts_its_resume() {
    let (mut d, _rx) = dispatcher(1).await;
    let id = sid(178_005);
    park(&mut d, id);
    junk(&mut d, 1);
    assert!(!has_budget(&d));
    d.on_datagram(&hello(id.get()), src());
    // One lookup in flight per id: the next datagram waits for it.
    d.on_datagram(&hello(id.get()), src());
    let s = d.stats.snapshot();
    assert_eq!((s.lookups, s.pending_dropped, s.rate_limited), (1, 1, 0));
    assert!(matches!(d.table.get(&id.get()), Some(Entry::Pending)));
}

#[tokio::test]
async fn parked_id_with_a_refused_resume_waits_uncharged() {
    let (mut d, _rx) = dispatcher(1).await;
    let id = sid(178_006);
    park(&mut d, id);
    // Its last resume lookup failed (a lookup error or a 429).
    d.negative
        .insert(id.get(), Instant::now() + Duration::from_secs(10));
    for _ in 0..20 {
        d.on_datagram(&hello(id.get()), src());
    }
    let s = d.stats.snapshot();
    assert_eq!((s.unknown_session, s.rate_limited, s.lookups), (20, 0, 0));
    assert!(has_budget(&d), "not charged");
    assert_eq!(d.keys.status(id), KeyStatus::Parked);
}

// The lookup budget of new ids (SWIRL-179).

/// A bucket that never refills within a test.
const STUCK: f64 = 1e-6;

/// The default lookup budget with `misses` miss tokens and `node` node
/// tokens, neither refilled within a test.
fn tight(misses: u32, node: u32) -> LookupLimits {
    LookupLimits {
        misses: RateLimit {
            burst: misses,
            per_second: STUCK,
        },
        node: RateLimit {
            burst: node,
            per_second: STUCK,
        },
        ..LookupLimits::default()
    }
}

/// Finishes the lookup of `id` with `outcome`, as its task would.
fn answer(d: &mut Dispatcher, id: SessionId, ticket: Option<Ticket>, outcome: Outcome) {
    d.on_lookup(LookupDone {
        id,
        ticket,
        outcome,
    });
}

/// A new-id lookup of `id` from the test source in flight, with its
/// ticket (as `on_datagram` starts it, without the task).
fn in_flight(d: &mut Dispatcher, id: SessionId) -> Ticket {
    let ticket = d
        .lookup_budget
        .try_start(src().ip(), Instant::now())
        .unwrap();
    d.pending += 1;
    d.pending_new += 1;
    d.table.insert(id.get(), Entry::Pending);
    ticket
}

fn rate_limited(secs: u64) -> Outcome {
    Outcome::Failed(LookupError::RateLimited {
        retry_after: Some(Duration::from_secs(secs)),
    })
}

#[tokio::test]
async fn new_id_over_the_lookup_budget_is_dropped_uncharged_and_not_cached() {
    let (mut d, _rx) = dispatcher_with(10, tight(10, 1)).await;
    let (a, b) = (sid(179_001), sid(179_002));
    d.on_datagram(&hello(a.get()), src());
    // The node's only token is gone: b is dropped by the budget.
    for _ in 0..5 {
        d.on_datagram(&hello(b.get()), src());
    }
    let s = d.stats.snapshot();
    assert_eq!((s.lookups, s.lookups_budget_dropped), (1, 5), "{s:?}");
    assert_eq!(s.unknown_session, 6, "{s:?}");
    assert_eq!(s.rate_limited, 0);
    // Only a's datagram was charged: 9 invalid tokens left.
    junk(&mut d, 9);
    assert_eq!(d.stats.snapshot().rate_limited, 0);
    assert!(!has_budget(&d));
    // No negative entry, no table entry: b is looked up once the
    // budget is back.
    assert!(!d.negative.contains(b.get(), Instant::now()));
    assert!(!d.table.contains_key(&b.get()));
}

#[tokio::test]
async fn the_invalid_packet_budget_comes_before_the_lookup_budget() {
    let (mut d, _rx) = dispatcher_with(1, tight(10, 1)).await;
    junk(&mut d, 1);
    d.on_datagram(&hello(179_003), src());
    let s = d.stats.snapshot();
    assert_eq!(
        (s.rate_limited, s.lookups_budget_dropped, s.lookups),
        (1, 0, 0)
    );
    // The node token is still there.
    let other: SocketAddr = "198.51.100.1:5000".parse().unwrap();
    assert_eq!(
        d.lookup_budget.would_start(other.ip(), Instant::now()),
        Ok(())
    );
}

#[tokio::test]
async fn parked_id_resumes_with_the_lookup_budget_empty() {
    let (mut d, _rx) = dispatcher_with(200, tight(1, 1)).await;
    let id = sid(179_004);
    park(&mut d, id);
    // The source's miss token and the node's token are used up.
    let t = in_flight(&mut d, sid(179_005));
    answer(&mut d, sid(179_005), Some(t), Outcome::NotFound);
    let now = Instant::now();
    assert_eq!(
        d.lookup_budget.would_start(src().ip(), now),
        Err(OverBudget::Misses)
    );
    let other: SocketAddr = "198.51.100.1:5000".parse().unwrap();
    assert_eq!(
        d.lookup_budget.would_start(other.ip(), now),
        Err(OverBudget::Node)
    );
    d.on_datagram(&hello(id.get()), src());
    let s = d.stats.snapshot();
    // The resume lookup (the miss above was started by hand).
    assert_eq!((s.lookups, s.lookups_budget_dropped), (1, 0), "{s:?}");
    assert!(matches!(d.table.get(&id.get()), Some(Entry::Pending)));
}

#[tokio::test]
async fn a_failed_resume_costs_no_miss_token() {
    let (mut d, _rx) = dispatcher_with(200, tight(1, 100)).await;
    let id = sid(179_006);
    park(&mut d, id);
    d.on_datagram(&hello(id.get()), src());
    assert_eq!(d.stats.snapshot().lookups, 1);
    // The resume is refused (429): no ticket, so the source keeps its
    // one miss token, and the keys stay parked.
    answer(&mut d, id, None, rate_limited(600));
    assert_eq!(d.keys.status(id), KeyStatus::Parked);
    assert_eq!(
        d.lookup_budget.would_start(src().ip(), Instant::now()),
        Ok(())
    );
    assert_eq!(d.stats.snapshot().lookups_rate_limited, 1);
}

#[tokio::test]
async fn a_429_is_held_for_negative_ttl_only_and_costs_a_miss() {
    let (mut d, _rx) = dispatcher_with(200, tight(1, 100)).await;
    let id = sid(179_007);
    let ticket = in_flight(&mut d, id);
    let before = Instant::now();
    answer(&mut d, id, Some(ticket), rate_limited(600));
    let after = Instant::now();
    let until = d.negative.until[&id.get()];
    assert!(until >= before + d.config.negative_ttl);
    assert!(
        until <= after + d.config.negative_ttl,
        "not the Retry-After"
    );
    let s = d.stats.snapshot();
    assert_eq!((s.lookups_failed, s.lookups_rate_limited), (1, 1));
    assert_eq!(s.lookup_errors, 0, "a 429 is no lookup error (SWIRL-151)");
    // A 429 is a miss over rest-api's miss limit: the token is gone.
    assert_eq!(
        d.lookup_budget.would_start(src().ip(), Instant::now()),
        Err(OverBudget::Misses)
    );
    assert!(d.table.is_empty());
}

/// Collects the log lines of the test that installs it.
#[derive(Clone, Default)]
struct LogSink(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for LogSink {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for LogSink {
    type Writer = LogSink;
    fn make_writer(&'a self) -> LogSink {
        self.clone()
    }
}

/// SWIRL-266: rest-api answers a phone's lookup with `output_keys` of
/// the wrong type (a string holding a key). The "session lookup failed"
/// line says where the body went wrong, and no log line has the key.
#[tokio::test]
async fn lookup_failed_log_keeps_a_wrongly_typed_output_key_out() {
    use wiremock::matchers::method;
    use wiremock::{Mock, MockServer, ResponseTemplate};
    const FAKE_KEY: &str = "fake-out-key-do-not-log-5b1e";
    let id = sid(266_001);
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "session_id": id.to_string(),
            "session_secret": "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
            "protocol_version": 1,
            "user_id": "4b1d7c2e-0000-4000-8000-000000000001",
            "stream_key_id": "4b1d7c2e-0000-4000-8000-000000000002",
            "output_keys": FAKE_KEY,
            "created_at": "2026-11-20T09:59:58.123Z",
            "expires_at": "2999-01-01T00:00:00.000Z",
            "latency_ms": 4000,
        })))
        .mount(&mock)
        .await;
    // The phone lookup, as the lookup task makes it.
    let e = SessionClient::new(&mock.uri(), "unit-test-node-key")
        .unwrap()
        .lookup(id)
        .await
        .unwrap_err();
    assert!(matches!(e, LookupError::InvalidBody(_)), "{e}");

    let (mut d, _rx) = dispatcher_with(200, LookupLimits::default()).await;
    let ticket = in_flight(&mut d, id);
    let sink = LogSink::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(sink.clone())
        .with_ansi(false)
        .with_max_level(tracing::Level::TRACE)
        .finish();
    tracing::subscriber::with_default(subscriber, || {
        answer(&mut d, id, Some(ticket), Outcome::Failed(e));
    });
    let log = String::from_utf8_lossy(&sink.0.lock().unwrap()).into_owned();
    let line = log
        .lines()
        .find(|l| l.contains("session lookup failed"))
        .unwrap_or_else(|| panic!("no lookup-failed line in: {log}"));
    assert!(
        line.contains("session response is not valid JSON for the contract (line 1, column "),
        "{line}"
    );
    assert!(!log.contains(FAKE_KEY), "{log}");
    assert!(!log.contains("invalid type"), "{log}");
}

#[tokio::test]
async fn a_lookup_error_costs_no_miss_token_a_404_does() {
    let (mut d, _rx) = dispatcher_with(200, tight(1, 100)).await;
    let id = sid(179_008);
    let ticket = in_flight(&mut d, id);
    // Only one in flight fits the one miss token.
    assert_eq!(
        d.lookup_budget.would_start(src().ip(), Instant::now()),
        Err(OverBudget::Misses)
    );
    answer(
        &mut d,
        id,
        Some(ticket),
        Outcome::Failed(LookupError::BodyTooLarge),
    );
    assert_eq!(d.stats.snapshot().lookup_errors, 1);
    assert_eq!(
        d.lookup_budget.would_start(src().ip(), Instant::now()),
        Ok(())
    );
    for outcome in [Outcome::NotFound, Outcome::Unsupported(99)] {
        let mut d = dispatcher_with(200, tight(1, 100)).await.0;
        let ticket = in_flight(&mut d, id);
        answer(&mut d, id, Some(ticket), outcome);
        assert_eq!(
            d.lookup_budget.would_start(src().ip(), Instant::now()),
            Err(OverBudget::Misses)
        );
    }
}

#[tokio::test]
async fn new_ids_leave_lookup_and_session_room_for_resumes() {
    let (mut d, _rx) = dispatcher(200).await;
    let (parked, new) = (sid(261_001), sid(261_002));
    park(&mut d, parked);
    // New-id lookups at their cap: a new id waits, a resume still starts.
    d.pending = d.config.max_new_lookups;
    d.pending_new = d.config.max_new_lookups;
    let now = Instant::now();
    assert!(!d.has_lookup_room(new, now));
    assert!(d.has_lookup_room(parked, now));
    assert_eq!(d.stats.snapshot().lookups_refused, 1);
    // A slow rest-api is not a full node (SWIRL-151).
    assert_eq!(d.stats.snapshot().sessions_refused_full, 0);
    // The same reserve below `max_sessions`: 4 sessions, 2 kept for resumes.
    d.config = Arc::new(ServerConfig {
        max_sessions: 4,
        max_pending_lookups: 8,
        max_new_lookups: 6,
        ..(*d.config).clone()
    });
    (d.pending, d.pending_new) = (2, 0);
    assert!(!d.has_lookup_room(new, now));
    assert!(d.has_lookup_room(parked, now));
    // At the session cap: a full node, counted once per id.
    assert!(!d.has_lookup_room(new, now));
    assert_eq!(d.stats.snapshot().sessions_refused_full, 1);
    // A single-session node still admits a new id (the reserve saturates).
    d.config = Arc::new(ServerConfig {
        max_sessions: 1,
        ..(*d.config).clone()
    });
    (d.pending, d.pending_new) = (0, 0);
    assert!(d.has_lookup_room(new, now));
}

/// SWIRL-375: `latency_max_ms` is refused unless start <= max <= 10000;
/// absent keeps the budget fixed.
#[tokio::test]
async fn latency_max_is_checked_not_clamped() {
    let (d, _rx) = dispatcher(10).await;
    let id = sid(375);
    let b = d.budget(id, Some(2000), None).unwrap();
    assert_eq!((b.latency_us, b.max_us), (2_000_000, None));
    let b = d.budget(id, Some(2000), Some(10_000)).unwrap();
    assert_eq!((b.latency_us, b.max_us), (2_000_000, Some(10_000_000)));
    assert_eq!(
        d.budget(id, Some(2000), Some(2000)).unwrap().max_us,
        Some(2_000_000)
    );
    for bad in [1999, 10_001] {
        assert!(d.budget(id, Some(2000), Some(bad)).is_none(), "{bad}");
    }
    // A bad start refuses whatever the max says.
    assert!(d.budget(id, Some(700), Some(5000)).is_none());
}

/// A confirmed session of `user_id`, created now.
fn found(user_id: &str) -> Outcome {
    let now = OffsetDateTime::now_utc();
    Outcome::Found(Grant {
        secret: SecretBox::new(Box::new([7u8; SESSION_SECRET_LEN])),
        user_id: user_id.to_owned(),
        created_at: Some(now),
        expires_at: now + Duration::from_secs(3600),
        output_keys: Vec::new().into(),
        latency_ms: Some(4000),
        latency_max_ms: None,
        max_bitrate_kbps: MaxBitrate::Absent,
        outage: crate::outage::OutageThresholds::default(),
    })
}

/// SWIRL-460: a user at `max_known_sessions_per_user` does not block
/// another user's new session, and the refusal is counted.
#[tokio::test]
async fn user_over_the_ring_cap_does_not_block_other_users() {
    let (mut d, _rx) = dispatcher(200).await;
    d.keys = KeyRing::new(
        d.config.max_known_sessions,
        1,
        d.config.max_parked_sessions,
        OffsetDateTime::now_utc() - Duration::from_secs(3600),
    );
    // "test-user" holds its one slot with a spent id.
    spend(&mut d, sid(460_001));
    let (a, b) = (sid(460_002), sid(460_003));
    let ticket = in_flight(&mut d, a);
    answer(&mut d, a, Some(ticket), found("test-user"));
    assert_eq!(d.keys.status(a), KeyStatus::New, "no keys");
    assert!(d.negative.contains(a.get(), Instant::now()));
    let ticket = in_flight(&mut d, b);
    answer(&mut d, b, Some(ticket), found("other-user"));
    assert_eq!(d.keys.status(b), KeyStatus::Out);
    let s = d.stats.snapshot();
    assert_eq!(s.sessions_refused_user_full, 1, "{s:?}");
    assert_eq!(s.sessions_refused_full, 0, "{s:?}");
    assert_eq!(s.sessions_started, 1, "{s:?}");
}

/// SWIRL-498: a live session's task logs inside a span that names its
/// user, so its lines can be found by user.
#[tokio::test]
async fn a_live_sessions_lines_name_its_user() {
    let (mut d, _rx) = dispatcher(200).await;
    let sink = LogSink::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(sink.clone())
        .with_ansi(false)
        .finish();
    let _log = tracing::subscriber::set_default(subscriber);
    let a = sid(498_001);
    let ticket = in_flight(&mut d, a);
    answer(&mut d, a, Some(ticket), found("user-498"));
    // The session task (same thread) logs its start.
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
    let log = String::from_utf8_lossy(&sink.0.lock().unwrap()).into_owned();
    let line = log
        .lines()
        // The task's start line (it alone names `expires_at`).
        .find(|l| l.contains(&format!("session={a}")) && l.contains("expires_at="))
        .unwrap_or_else(|| panic!("no session line in: {log}"));
    assert!(line.contains("live{user=user-498}"), "{line}");
}
