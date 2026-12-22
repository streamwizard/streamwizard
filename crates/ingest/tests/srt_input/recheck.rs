//! SWIRL-457: a running SRT session looks itself up at rest-api every
//! `recheck_interval`: a 404 ends it, a 200 takes over its output keys,
//! anything else keeps it (fail open).

use super::*;

const RECHECK: Duration = Duration::from_millis(300);

/// A plain-text 404 (a rest-api without the route, a proxy), not
/// rest-api's revocation.
const PLAIN_404: u16 = 4040;

/// rest-api's `GET /api/ingest-nodes/sessions/:id`: answers `status` (with
/// `output_keys` on 200, rest-api's revocation body on 404, plain text on
/// [`PLAIN_404`]) and counts the calls.
#[derive(Clone)]
struct Lookup {
    answer: Arc<Mutex<(u16, Vec<&'static str>)>>,
    calls: Arc<AtomicU64>,
}

impl Respond for Lookup {
    fn respond(&self, _: &Request) -> ResponseTemplate {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let (status, keys) = self.answer.lock().unwrap().clone();
        match status {
            200 => {
                ResponseTemplate::new(200).set_body_json(serde_json::json!({ "output_keys": keys }))
            }
            404 => ResponseTemplate::new(404).set_body_json(serde_json::json!({
                "error": "Session not found",
                "revoked": true,
            })),
            PLAIN_404 => ResponseTemplate::new(404).set_body_string("404 Not Found"),
            s => ResponseTemplate::new(s),
        }
    }
}

impl Lookup {
    async fn mount(mock: &MockServer, status: u16, keys: Vec<&'static str>) -> Self {
        let l = Self {
            answer: Arc::new(Mutex::new((status, keys))),
            calls: Arc::default(),
        };
        Mock::given(method("GET"))
            .and(path_regex(r"^/api/ingest-nodes/sessions/[^/]+$"))
            .and(header(
                "authorization",
                format!("Bearer {NODE_KEY}").as_str(),
            ))
            .respond_with(l.clone())
            .mount(mock)
            .await;
        l
    }

    fn set(&self, status: u16, keys: Vec<&'static str>) {
        *self.answer.lock().unwrap() = (status, keys);
    }
}

/// A session on [`KEY`] with a puller on [`OUT`] that gets data; the
/// sender streams in real time (long enough for every test).
async fn live_session(
    name: &str,
    control_mock: &MockServer,
    relay: RelayMode,
) -> (TestIngest, Sender, Puller) {
    let ingest = ingest(name, control_mock, |c| {
        c.recheck_interval = RECHECK;
        c.srt_input_settings.relay = relay;
    })
    .await;
    let sock = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).expect("sender connects");
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    let puller = Puller::start(ingest.srt_addr.unwrap(), OUT, Duration::from_secs(3), true);
    assert!(puller.wait_connected(Duration::from_secs(3)).await);
    let sender = Sender::start(sock, Arc::new(fixture_ts(10).messages), 1.0, false);
    assert!(
        wait_for(Duration::from_secs(5), || puller.messages() > 0).await,
        "OBS gets the stream"
    );
    (ingest, sender, puller)
}

/// The regression: the stream key is rotated while the sender streams; the
/// next re-check's 404 ends the session, closes the sender and OBS. In both
/// relay modes (remux: the release thread aborts).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revoked_session_ends_at_the_next_recheck() {
    for (name, relay) in [
        ("srt-in-revoked-pass", RelayMode::Passthrough),
        ("srt-in-revoked-remux", RelayMode::Remux),
    ] {
        let (control_mock, control) = Control::start().await;
        let lookup = Lookup::mount(&control_mock, 200, vec![OUT]).await;
        let (ingest, sender, puller) = live_session(name, &control_mock, relay).await;
        assert!(
            wait_for(Duration::from_secs(3), || lookup
                .calls
                .load(Ordering::SeqCst)
                >= 1)
            .await,
            "{name}: the session is re-checked"
        );
        assert_eq!(ingest.stats.snapshot().srt_in_sessions_ended, 0, "{name}");
        lookup.set(404, vec![]);
        assert!(
            wait_snap(&ingest, RECHECK * 3, |s| s.srt_in_sessions_ended == 1).await,
            "{name}: the session ends within one re-check interval (and the lookup)"
        );
        let s = ingest.stats.snapshot();
        assert_eq!(
            (s.srt_in_revoked, s.srt_in_recheck_failures),
            (1, 0),
            "{name}"
        );
        assert!(
            wait_for(Duration::from_secs(3), || control.count(END) == 1).await,
            "{name}"
        );
        assert!(
            wait_for(Duration::from_secs(2), || puller.closed()).await,
            "{name}: the OBS caller is closed"
        );
        // The sender's next send fails: the ingest closed the connection.
        let done = tokio::time::timeout(Duration::from_secs(8), sender.join()).await;
        assert!(
            done.is_ok(),
            "{name}: the sender sees the connection closed"
        );
        puller.finish().await;
    }
}

/// A re-check with another output key moves the session's OBS output to
/// it: the caller of the removed key is closed, one on the new key gets
/// the stream. In both relay modes (the remuxed output's registration is
/// in the release thread).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recheck_with_new_output_keys_moves_the_output() {
    for (name, relay) in [
        ("srt-in-keys-pass", RelayMode::Passthrough),
        ("srt-in-keys-remux", RelayMode::Remux),
    ] {
        let (control_mock, _control) = Control::start().await;
        let lookup = Lookup::mount(&control_mock, 200, vec![OUT]).await;
        let (ingest, sender, puller) = live_session(name, &control_mock, relay).await;
        lookup.set(200, vec![OUT2]);
        assert!(
            wait_for(Duration::from_secs(3), || puller.closed()).await,
            "{name}: the removed key's caller is closed"
        );
        let new = Puller::start(ingest.srt_addr.unwrap(), OUT2, Duration::from_secs(3), true);
        assert!(new.wait_connected(Duration::from_secs(3)).await, "{name}");
        assert!(
            wait_for(Duration::from_secs(5), || new.messages() > 20).await,
            "{name}: the new key gets the stream"
        );
        let s = ingest.stats.snapshot();
        assert_eq!(
            (s.srt_in_sessions_ended, s.srt_in_revoked),
            (0, 0),
            "{name}"
        );
        sender.stop().await;
        new.finish().await;
        puller.finish().await;
    }
}

/// rest-api failing (500), or a 404 that is not its revocation (plain
/// text: no such route, a proxy), does not end a live stream: the session
/// keeps relaying and counts the failures.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_recheck_keeps_relaying() {
    for status in [500, PLAIN_404] {
        let (control_mock, _control) = Control::start().await;
        let lookup = Lookup::mount(&control_mock, status, vec![]).await;
        let name = format!("srt-in-recheck-{status}");
        let (ingest, sender, puller) =
            live_session(&name, &control_mock, RelayMode::Passthrough).await;
        assert!(
            wait_snap(&ingest, Duration::from_secs(5), |s| s
                .srt_in_recheck_failures
                >= 3)
            .await,
            "{name}: re-checks keep failing"
        );
        let before = puller.messages();
        assert!(
            wait_for(Duration::from_secs(3), || puller.messages() > before + 20).await,
            "{name}: the stream goes on"
        );
        let s = ingest.stats.snapshot();
        assert_eq!(
            (s.srt_in_sessions_ended, s.srt_in_revoked),
            (0, 0),
            "{name}"
        );
        assert!(s.lookup_errors >= 3, "{name}: node health sees it");
        assert!(!puller.closed(), "{name}");
        assert!(lookup.calls.load(Ordering::SeqCst) >= 3, "{name}");
        sender.stop().await;
        puller.finish().await;
    }
}
