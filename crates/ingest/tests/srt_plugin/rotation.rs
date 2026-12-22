//! SWIRL-474: the SRT input session's output key is rotated at rest-api.
//! A looked-up plugin connection (re-check 1 s) sees it first and moves
//! its slot to the new key; the SRT session's own re-check is 60 s away,
//! so only the plugin hub's "re-check now" trigger can move the feed to
//! the new key within seconds.

use std::sync::atomic::AtomicUsize;

use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use super::*;

/// The new output key after the rotation (never printed).
const OUT_NEW: &str = "out-swirl474-output-rotated";
/// The account's feed: the plugin subscribes by its id (SWIRL-228).
const FEED: &str = "9a1f0c3e-0000-4000-8000-000000000474";

fn looked_up_id() -> SessionId {
    SessionId::new(0x5726_0000_0000_0474).unwrap()
}

/// rest-api's view of the account: one output key, swapped by the test.
#[derive(Clone)]
struct Account {
    key: Arc<Mutex<&'static str>>,
    secret: [u8; 32],
    created_at: String,
    /// SRT session lookups (`GET /api/ingest-nodes/sessions/:id`).
    srt_lookups: Arc<AtomicUsize>,
}

impl Respond for Account {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let key = *self.key.lock().unwrap();
        if request
            .url
            .path()
            .starts_with("/api/ingest-nodes/sessions/")
        {
            self.srt_lookups.fetch_add(1, Ordering::SeqCst);
            return ResponseTemplate::new(200)
                .set_body_json(serde_json::json!({ "output_keys": [key] }));
        }
        let expires = OffsetDateTime::now_utc() + Duration::from_secs(3600);
        ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "session_id": looked_up_id().to_string(),
            "session_secret": URL_SAFE_NO_PAD.encode(self.secret),
            "protocol_version": 1,
            "user_id": "4b1d7c2e-0000-4000-8000-000000000165",
            "instance_id": "instance-swirl474",
            "output_keys": [key],
            "feeds": [{ "id": FEED, "output_key": key }],
            "created_at": self.created_at,
            "expires_at": expires.format(&Rfc3339).unwrap(),
            "latency_ms": 300,
        }))
    }
}

impl Account {
    async fn mount(rest: &MockServer, secret: [u8; 32]) -> Self {
        let a = Self {
            key: Arc::new(Mutex::new(OUT)),
            secret,
            // After the ingest started (SWIRL-172).
            created_at: created_now(),
            srt_lookups: Arc::default(),
        };
        Mock::given(method("GET"))
            .and(path_regex(
                r"^/api/ingest-nodes/(plugin-sessions/[0-9a-f]{16}|sessions/[^/]+)$",
            ))
            .respond_with(a.clone())
            .mount(rest)
            .await;
        a
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn rotated_key_moves_the_srt_feed_right_after_the_plugin() {
    let rest = MockServer::start().await;
    let psecret = secret(174);
    let ingest = ingest("srt-plugin-rotation", &rest, &psecret, |c| {
        c.plugin_recheck_interval = Duration::from_secs(1);
        // Only the trigger can explain a fast move of the SRT session.
        c.recheck_interval = Duration::from_secs(60);
    })
    .await;
    let account = Account::mount(&rest, psecret).await;
    let log = Arc::new(Mutex::new(Log::default()));
    let mut config = ClientConfig::new(
        looked_up_id().get(),
        Zeroizing::new(psecret),
        ingest.plugin_addr.unwrap(),
    );
    config.bind = Some("127.0.0.1:0".parse().unwrap());
    let client = Client::start(config, Box::new(Record(log.clone()))).unwrap();
    client
        .set_subscriptions(vec![Subscription {
            slot: 0,
            key: OutputKey::new(FEED).unwrap(),
        }])
        .unwrap();

    let sender = send(
        ingest.srt_in_addr.unwrap(),
        &messages_of(&fixture_packets(5)),
    );
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(5), || l.lock().unwrap().state(0)
            == Some(SlotState::Live))
        .await,
        "slot 0 live on the feed's first key"
    );
    assert_eq!(account.srt_lookups.load(Ordering::SeqCst), 0);

    *account.key.lock().unwrap() = OUT_NEW;
    let rotated = Instant::now();
    // The plugin's re-check moves the slot to OUT_NEW: offline, as the feed
    // is still on OUT ...
    assert!(
        wait_for(Duration::from_secs(4), || l
            .lock()
            .unwrap()
            .states
            .iter()
            .any(|&(t, s, st)| t > rotated
                && s == 0
                && st == SlotState::Offline))
        .await,
        "the plugin re-check moved the slot"
    );
    let offline = Instant::now();
    // ... and the SRT session re-checks at once and follows.
    assert!(
        wait_for(Duration::from_secs(4), || l.lock().unwrap().state(0)
            == Some(SlotState::Live))
        .await,
        "slot 0 live again on the new key"
    );
    let back = offline.elapsed();
    assert!(account.srt_lookups.load(Ordering::SeqCst) >= 1);
    assert!(ingest.snap().srt_in_rechecks >= 1);
    let frames_after = |l: &Log| l.frames.iter().filter(|f| f.at > offline).count();
    assert!(
        wait_for(Duration::from_secs(4), || frames_after(&l.lock().unwrap())
            > 20)
        .await,
        "frames on the new key"
    );
    eprintln!("slot back live {back:?} after going offline");
    assert_eq!(ingest.snap().srt_in_sessions_ended, 0);
    join(sender).await;
}
