//! SWIRL-502: an optional SRT passphrase per stream key. The handshake
//! sets the cached passphrase of the key; on a miss it is provisional and
//! the key is looked up meanwhile, so an encoder with a passphrase gets in on its
//! retry. The authorize and the re-check compare rest-api's answer with
//! what the connection uses.

use super::*;
use srt::SecretString;
use srt::sys::{SRT_REJ_BADSECRET, SRT_REJ_UNSECURE};

const PASS: &str = "correct-horse-battery";
const RECHECK: Duration = Duration::from_millis(300);

/// rest-api's `POST /srt-passphrase` ([`KEY`]: the [`Control`]'s
/// passphrase, others 403) and the re-check `GET /sessions/:id` (with the
/// same passphrase).
#[derive(Clone)]
struct Pass {
    value: Arc<Mutex<Option<&'static str>>>,
    lookups: Arc<AtomicU64>,
    rechecks: Arc<AtomicU64>,
}

impl Respond for Pass {
    fn respond(&self, r: &Request) -> ResponseTemplate {
        let value = *self.value.lock().unwrap();
        if r.method.as_str() == "GET" {
            self.rechecks.fetch_add(1, Ordering::SeqCst);
            let mut body = serde_json::json!({ "output_keys": [OUT] });
            if value != Some(NO_FIELD) {
                body["srt_passphrase"] = value.into();
            }
            return ResponseTemplate::new(200).set_body_json(body);
        }
        self.lookups.fetch_add(1, Ordering::SeqCst);
        let body: serde_json::Value = serde_json::from_slice(&r.body).unwrap_or_default();
        match body["stream_key"].as_str() {
            Some(KEY) => ResponseTemplate::new(200)
                .set_body_json(serde_json::json!({ "srt_passphrase": value })),
            _ => ResponseTemplate::new(403).set_body_json(serde_json::json!({"error": "Invalid"})),
        }
    }
}

impl Pass {
    async fn mount(mock: &MockServer, control: &Control, value: Option<&'static str>) -> Self {
        *control.pass.lock().unwrap() = value;
        let p = Self {
            value: control.pass.clone(),
            lookups: Arc::default(),
            rechecks: Arc::default(),
        };
        Mock::given(method("POST"))
            .and(path_regex(r"^/api/ingest-nodes/srt-passphrase$"))
            .and(header(
                "authorization",
                format!("Bearer {NODE_KEY}").as_str(),
            ))
            .respond_with(p.clone())
            .mount(mock)
            .await;
        Mock::given(method("GET"))
            .and(path_regex(r"^/api/ingest-nodes/sessions/[^/]+$"))
            .respond_with(p.clone())
            .mount(mock)
            .await;
        p
    }

    fn set(&self, value: Option<&'static str>) {
        *self.value.lock().unwrap() = value;
    }

    fn lookups(&self) -> u64 {
        self.lookups.load(Ordering::SeqCst)
    }
}

async fn connect(to: SocketAddr, pass: Option<&'static str>) -> srt::Result<SrtSocket> {
    tokio::task::spawn_blocking(move || {
        let mut o = sender_options(KEY);
        o.passphrase = pass.map(SecretString::from);
        SrtSocket::connect(to, &o)
    })
    .await
    .unwrap()
}

/// The libsrt reject reason of a refused connect.
async fn refused(to: SocketAddr, pass: Option<&'static str>) -> Option<i32> {
    let e = connect(to, pass).await.expect_err("refused");
    assert_eq!(e.kind(), ErrorKind::Rejected, "{e}");
    e.reject_reason()
}

/// Connects, retrying a refused handshake as encoders do: the socket and
/// the attempts it took.
async fn connect_retrying(to: SocketAddr, pass: Option<&'static str>) -> (SrtSocket, u32) {
    for attempt in 1..=20 {
        match connect(to, pass).await {
            Ok(s) => return (s, attempt),
            Err(e) => assert_eq!(e.kind(), ErrorKind::Rejected, "{e}"),
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("never connected");
}

/// A key without a passphrase streams as before: in on the first try,
/// one lookup in the background, then cached.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn key_without_passphrase_streams_as_before() {
    let (control_mock, control) = Control::start().await;
    let pass = Pass::mount(&control_mock, &control, None).await;
    let ingest = ingest("srt-in-pass-none", &control_mock, |_| {}).await;
    let input = ingest.srt_in_addr.unwrap();
    let sock = connect(input, None).await.expect("in on the first try");
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    assert!(wait_for(Duration::from_secs(3), || pass.lookups() == 1).await);
    drop(sock);
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions_ended
            == 1)
        .await
    );
    let sock = connect(input, None).await.expect("in again");
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 2).await);
    assert_eq!(pass.lookups(), 1, "cached: no second lookup");
    assert_eq!(ingest.stats.snapshot().srt_in_rejected_passphrase, 0);
    drop(sock);
}

/// A key with a passphrase: the encoder is refused once (the key was not
/// cached), gets in on its retry, and its stream reaches OBS. The refused
/// handshake never reached the authorize.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn key_with_passphrase_streams_after_one_retry() {
    let (control_mock, control) = Control::start().await;
    let pass = Pass::mount(&control_mock, &control, Some(PASS)).await;
    let ingest = ingest("srt-in-pass-retry", &control_mock, |_| {}).await;
    let (sock, attempts) = connect_retrying(ingest.srt_in_addr.unwrap(), Some(PASS)).await;
    assert_eq!(attempts, 2, "refused once, then in");
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    assert_eq!((control.count(OPEN), pass.lookups()), (1, 1));
    let puller = Puller::start(ingest.srt_addr.unwrap(), OUT, Duration::from_secs(3), true);
    assert!(puller.wait_connected(Duration::from_secs(3)).await);
    let sender = Sender::start(sock, Arc::new(fixture_ts(10).messages), 1.0, false);
    assert!(
        wait_for(Duration::from_secs(5), || puller.messages() > 20).await,
        "the encrypted stream reaches OBS"
    );
    assert_eq!(ingest.stats.snapshot().srt_in_rejected_passphrase, 0);
    sender.stop().await;
    puller.finish().await;
}

/// Before the key is cached a sender without the passphrase gets through
/// the handshake, but the authorize's passphrase closes it before it
/// publishes. Then a missing or wrong passphrase is refused by libsrt.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn wrong_or_missing_passphrase_is_refused() {
    let (control_mock, control) = Control::start().await;
    let pass = Pass::mount(&control_mock, &control, Some(PASS)).await;
    let ingest = ingest("srt-in-pass-wrong", &control_mock, |_| {}).await;
    let input = ingest.srt_in_addr.unwrap();
    let plain = connect(input, None)
        .await
        .expect("a miss: the authorize decides");
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s
            .srt_in_rejected_passphrase
            == 1)
        .await,
        "the authorize closes it"
    );
    assert!(wait_for(Duration::from_secs(3), || control.count(END) == 1).await);
    assert!(wait_for(Duration::from_secs(3), || pass.lookups() == 1).await);
    drop(plain);
    assert_eq!(refused(input, None).await, Some(SRT_REJ_UNSECURE));
    assert_eq!(
        refused(input, Some("wrong-passphrase")).await,
        Some(SRT_REJ_BADSECRET)
    );
    let s = ingest.stats.snapshot();
    assert_eq!((s.srt_in_sessions, s.srt_in_rejected_passphrase), (0, 1));
    assert_eq!(control.count(OPEN), 1, "libsrt refused the rest");
}

/// A passphrase turned on while a plain session streams ends it at the
/// next re-check, like a revoke; the sender gets back in with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn passphrase_turned_on_ends_the_session_at_the_recheck() {
    let (control_mock, control) = Control::start().await;
    let pass = Pass::mount(&control_mock, &control, None).await;
    let ingest = ingest("srt-in-pass-recheck", &control_mock, |c| {
        c.recheck_interval = RECHECK;
    })
    .await;
    let input = ingest.srt_in_addr.unwrap();
    let sock = connect(input, None).await.expect("plain");
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    let sender = Sender::start(sock, Arc::new(fixture_ts(10).messages), 1.0, false);
    tokio::time::sleep(RECHECK * 2).await;
    assert_eq!(
        ingest.stats.snapshot().srt_in_sessions_ended,
        0,
        "same passphrase: goes on"
    );
    pass.set(Some(PASS));
    assert!(
        wait_snap(&ingest, RECHECK * 4, |s| s.srt_in_sessions_ended == 1).await,
        "ends at the next re-check"
    );
    assert_eq!(ingest.stats.snapshot().srt_in_revoked, 1);
    assert!(wait_for(Duration::from_secs(3), || control.count(END) == 1).await);
    let _ = tokio::time::timeout(Duration::from_secs(8), sender.join()).await;
    // The re-check cached the new passphrase.
    assert_eq!(refused(input, None).await, Some(SRT_REJ_UNSECURE));
    let (_sock, attempts) = connect_retrying(input, Some(PASS)).await;
    assert_eq!(attempts, 1);
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 2).await);
}

/// Mixed rest-api versions: an older one leaves `srt_passphrase` out of
/// the open and the re-check. A missing field is not `null`: the session
/// the handshake encrypted is accepted as before and keeps running, and
/// the cache is not touched. A later `null` (turned off) still ends it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn missing_field_is_not_null_at_the_open_and_the_recheck() {
    let (control_mock, control) = Control::start().await;
    let pass = Pass::mount(&control_mock, &control, Some(PASS)).await;
    let ingest = ingest("srt-in-pass-no-field", &control_mock, |c| {
        c.recheck_interval = RECHECK;
    })
    .await;
    let input = ingest.srt_in_addr.unwrap();
    // A newer rest-api answered the lookup: PASS is cached.
    assert_eq!(refused(input, Some(PASS)).await, Some(SRT_REJ_UNSECURE));
    assert!(wait_for(Duration::from_secs(3), || pass.lookups() == 1).await);
    pass.set(Some(NO_FIELD));
    let (sock, _) = connect_retrying(input, Some(PASS)).await;
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    let sender = Sender::start(sock, Arc::new(fixture_ts(10).messages), 1.0, false);
    assert!(
        wait_for(Duration::from_secs(3), || pass
            .rechecks
            .load(Ordering::SeqCst)
            >= 2)
        .await
    );
    let s = ingest.stats.snapshot();
    assert_eq!(
        (
            s.srt_in_rejected_passphrase,
            s.srt_in_sessions_ended,
            s.srt_in_revoked
        ),
        (0, 0, 0),
        "a missing field compares nothing"
    );
    assert_eq!(
        refused(input, None).await,
        Some(SRT_REJ_UNSECURE),
        "the cache still holds the passphrase"
    );
    // `null` from a newer rest-api: turned off, the session ends.
    pass.set(None);
    assert!(wait_snap(&ingest, RECHECK * 4, |s| s.srt_in_revoked == 1).await);
    let _ = tokio::time::timeout(Duration::from_secs(8), sender.join()).await;
}
