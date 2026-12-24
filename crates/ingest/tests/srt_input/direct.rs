//! SWIRL-413, SWIRL-421: the SRT input authorizes, ends and reports at a
//! mock rest-api through the node's session client (rest-api's answers as
//! sent, its 429); a phone session on the same ingest is opened there by
//! its wire id.

use super::*;

const OPEN: &str = "/api/ingest-nodes/sessions";
const STATS: &str = "/api/ingest-nodes/session-stats";
const SESSION: &str = "0d3f8a2e-0000-4000-8000-000000000413";
/// The phone session's `ingest_sessions` id.
const PHONE_SESSION: &str = "0d3f8a2e-0000-4000-8000-000000000414";
/// A key the mock answers with 429.
const LIMITED: &str = "live_swirl413_node_limited";

/// rest-api's ingest-node routes: [`KEY`] opens [`SESSION`] (201, with the
/// extra fields rest-api sends), [`LIMITED`] gets 429, other keys 403; a
/// live session opens [`PHONE_SESSION`].
#[derive(Clone, Default)]
struct RestApi {
    calls: Arc<Mutex<Vec<Call>>>,
}

impl Respond for RestApi {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let path = request.url.path().to_owned();
        let body: serde_json::Value = serde_json::from_slice(&request.body).unwrap_or_default();
        self.calls.lock().unwrap().push(Call {
            path: path.clone(),
            at: Instant::now(),
            body: body.clone(),
        });
        match path.as_str() {
            OPEN if body["live_session_id"].is_string() => ResponseTemplate::new(201)
                .set_body_json(serde_json::json!({
                    "session_id": PHONE_SESSION,
                    "user_id": USER,
                    "output_keys": [],
                })),
            OPEN => match body["stream_key"].as_str() {
                Some(KEY) => ResponseTemplate::new(201).set_body_json(serde_json::json!({
                    "session_id": SESSION,
                    "user_id": USER,
                    "stream_key_id": "9a9a9a9a-0000-4000-8000-000000000413",
                    "label": null,
                    "output_keys": [OUT],
                })),
                Some(LIMITED) => ResponseTemplate::new(429)
                    .set_body_json(serde_json::json!({"error": "Too many invalid stream keys"})),
                _ => ResponseTemplate::new(403)
                    .set_body_json(serde_json::json!({"error": "Invalid stream key"})),
            },
            STATS => ResponseTemplate::new(202).set_body_json(serde_json::json!({"ok": true})),
            _ => ResponseTemplate::new(200).set_body_json(serde_json::json!({"ok": true})),
        }
    }
}

impl RestApi {
    async fn mount(mock: &MockServer) -> Self {
        let r = Self::default();
        Mock::given(method("POST"))
            .and(path_regex(
                r"^/api/ingest-nodes/(sessions|sessions/[^/]+/end|session-stats)$",
            ))
            .and(header(
                "authorization",
                format!("Bearer {NODE_KEY}").as_str(),
            ))
            .respond_with(r.clone())
            .mount(mock)
            .await;
        r
    }

    fn calls(&self, p: &str) -> Vec<Call> {
        let calls = self.calls.lock().unwrap();
        calls.iter().filter(|c| c.path == p).cloned().collect()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn direct_mode_authorizes_relays_and_reports_at_rest_api() {
    let rest = MockServer::start().await;
    let api = RestApi::mount(&rest).await;
    let ingest = ingest("srt-in-direct", &rest, |c| {
        c.srt_input_settings.refused_limit.burst = 2;
        c.srt_input_settings.refused_limit.per_second = 0.1;
    })
    .await;
    let control = ingest.control.clone().expect("the SRT input's bridge");
    let input = ingest.srt_in_addr.unwrap();

    // A good key: opened at rest-api, relayed to OBS on its output key.
    let sock = Sender::connect(input, KEY).expect("authorized sender connects");
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    assert_eq!(
        api.calls(OPEN)[0].body,
        serde_json::json!({"protocol": "srt", "stream_key": KEY, "remote_ip": "127.0.0.1"})
    );
    let puller = Puller::start(ingest.srt_addr.unwrap(), OUT, Duration::from_secs(3), true);
    assert!(puller.wait_connected(Duration::from_secs(3)).await);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let ts = fixture_ts(1);
    let sender = Sender::start(sock, Arc::new(ts.messages.clone()), 1.0, true);
    let sock = sender.join().await.expect("socket kept");
    let n = ts.messages.len() as u64;
    assert!(
        wait_for(Duration::from_secs(3), || puller.messages() >= n).await,
        "{} of {n}",
        puller.messages()
    );
    drop(sock);
    let end = format!("{OPEN}/{SESSION}/end");
    assert!(
        wait_for(Duration::from_secs(3), || api.calls(&end).len() == 1).await,
        "session end at rest-api"
    );
    let bitrate = api.calls(&end)[0].body["last_bitrate_kbps"].as_f64();
    assert!(bitrate.is_some_and(|k| k > 0.0), "{bitrate:?}");
    assert_eq!(concat(&puller.finish().await), ts.bytes);

    // A wrong key: refused (403), closed.
    let bad = Sender::connect(input, "live_unknown_streamkey_413").expect("handshake passes");
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_auth_refused
            == 1)
        .await
    );
    drop(bad);
    let e = SrtSocket::connect(ingest.srt_addr.unwrap(), &puller_options("nope")).unwrap_err();
    assert_eq!(e.reject_reason(), Some(1404));
    // 429 is a wrong key too (rest-api's answer once the node is over its
    // limit of them) and is charged to the sender's address: with one left
    // in the budget, the first reaches rest-api and the next is turned
    // away in the handshake.
    let sock = Sender::connect(input, LIMITED).expect("one left in the budget");
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_auth_refused
            == 2)
        .await
    );
    drop(sock);
    let e = Sender::connect(input, LIMITED).expect_err("over the budget");
    assert_eq!(e.reject_reason(), Some(1402), "{e}");
    let limited = api.calls(OPEN);
    let limited = limited.iter().filter(|c| c.body["stream_key"] == LIMITED);
    assert_eq!(limited.count(), 1);

    // A phone session: served, and opened by its wire id (SWIRL-421).
    let (id, key) = (session_id(413), secret(213));
    mock_session(&rest, id, &key, in_a_day()).await;
    let frames = fixture_frames();
    let released = frames.len() as u64;
    fake_phone::run(phone_config(ingest.addr, id, key, frames))
        .await
        .expect("fake phone runs");
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().frames_released
            >= released)
        .await
    );
    let swl: Vec<_> = api
        .calls(OPEN)
        .into_iter()
        .filter(|c| c.body["protocol"] == "swl")
        .collect();
    assert_eq!(swl.len(), 1, "{swl:?}");
    assert_eq!(
        swl[0].body,
        serde_json::json!({"protocol": "swl", "live_session_id": id.to_string(), "remote_ip": "127.0.0.1"})
    );
    assert_eq!(control.snapshot().reports_started, 2);

    // Shutdown posts the stats batch (30 s period, not reached here).
    assert!(api.calls(STATS).is_empty());
    ingest.stop().await;
    let rows: Vec<serde_json::Value> = api
        .calls(STATS)
        .iter()
        .flat_map(|c| c.body["rows"].as_array().unwrap().clone())
        .collect();
    assert!(!rows.is_empty(), "the session's stats on shutdown");
    assert!(
        rows.iter()
            .all(|r| (r["session_id"] == SESSION && r["protocol"] == "srt")
                || (r["session_id"] == PHONE_SESSION && r["protocol"] == "swl")),
        "{rows:?}"
    );
    assert!(rows.iter().any(|r| r["protocol"] == "swl"), "{rows:?}");
    assert!(
        rows.iter()
            .any(|r| r["kbps"].as_f64().is_some_and(|k| k > 0.0))
    );
    let s = control.snapshot();
    assert_eq!((s.stats_sent, s.stats_failed), (rows.len() as u64, 0));
    assert_eq!(s.sessions_ended, 2);
}
