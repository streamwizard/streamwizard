//! Helpers for the receiver tests: a wiremock rest-api, a real ingest on
//! 127.0.0.1:0, phones over real localhost UDP and a link emulator
//! between them ([`throttle`]).

#![allow(dead_code)]

pub mod control_plane;
mod raw_phone;
mod rest_api;
pub mod throttle;
#[allow(unused_imports)] // not every test binary uses every helper
pub use raw_phone::RawPhone;
#[allow(unused_imports)] // not every test binary uses every helper
pub use rest_api::{ACCESS_TOKEN, MockRestApi, STREAM_KEY};

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ingest::fake_phone::{self, FakePhoneConfig, MediaFrame};
use ingest::plugin::PluginHub;
use ingest::session::{SessionClient, SessionId};
use ingest::stats_bridge::ControlStats;
use ingest::{Server, ServerConfig, ServerStats, StatsSnapshot};
use protocol::{LinkKind, ReliabilityConfig};
use secrecy::SecretBox;
use sender::Uplink;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::net::UdpSocket;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use wiremock::matchers::{header, method, path, path_regex};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};

pub const NODE_KEY: &str = "test-node-key-swirl19";
/// Short budget to keep the tests quick (the minimum the protocol allows).
pub const LATENCY_US: u64 = 800_000;

pub fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name),
    )
    .expect("fixture")
}

/// The fixture as frames, the way the fake phone sends it.
pub fn fixture_frames() -> Vec<MediaFrame> {
    fake_phone::load_av(&fixture("av.h264"), 30.0, &fixture("av.aac")).expect("fixture parses")
}

pub fn secret(n: u8) -> [u8; 32] {
    std::array::from_fn(|i| n.wrapping_mul(31).wrapping_add(i as u8 * 7) ^ 0xa5)
}

pub fn secret_box(s: [u8; 32]) -> SecretBox<[u8; 32]> {
    SecretBox::new(Box::new(s))
}

pub fn session_id(n: u64) -> SessionId {
    SessionId::new(0x5719_0000_0000_0000 | n).unwrap()
}

/// The node lookup body, created now.
pub fn session_json(
    id: SessionId,
    secret: &[u8; 32],
    expires_at: OffsetDateTime,
) -> serde_json::Value {
    session_json_created(id, secret, Some(OffsetDateTime::now_utc()), expires_at)
}

/// [`session_json`] with a given `created_at`; `None` leaves the field out
/// (a rest-api older than SWIRL-132).
pub fn session_json_created(
    id: SessionId,
    secret: &[u8; 32],
    created_at: Option<OffsetDateTime>,
    expires_at: OffsetDateTime,
) -> serde_json::Value {
    let mut v = serde_json::json!({
        "session_id": id.to_string(),
        "session_secret": URL_SAFE_NO_PAD.encode(secret),
        "protocol_version": 1,
        "user_id": "4b1d7c2e-0000-4000-8000-000000000001",
        "stream_key_id": "4b1d7c2e-0000-4000-8000-000000000002",
        "output_keys": ["out-1"],
        "expires_at": expires_at.format(&Rfc3339).unwrap(),
    });
    if let Some(c) = created_at {
        v["created_at"] = c.format(&Rfc3339).unwrap().into();
    }
    v
}

pub fn lookup_path(id: SessionId) -> String {
    format!("/api/ingest-nodes/live-sessions/{id}")
}

/// rest-api's 404 of both session lookups: the session is over. Any other
/// 404 (a proxy, a rest-api without the route) has no `revoked`.
pub fn revoked() -> ResponseTemplate {
    ResponseTemplate::new(404).set_body_json(serde_json::json!({
        "error": "Session not found",
        "revoked": true,
    }))
}

/// Mounts a 200 for `id` (requires the node key).
pub async fn mock_session(
    mock: &MockServer,
    id: SessionId,
    secret: &[u8; 32],
    expires_at: OffsetDateTime,
) {
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .and(header(
            "Authorization",
            format!("Bearer {NODE_KEY}").as_str(),
        ))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(session_json(id, secret, expires_at)),
        )
        .mount(mock)
        .await;
}

/// [`mock_session`] with a given `created_at` (`None`: field left out).
pub async fn mock_session_created(
    mock: &MockServer,
    id: SessionId,
    secret: &[u8; 32],
    created_at: Option<OffsetDateTime>,
    expires_at: OffsetDateTime,
) {
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .and(header(
            "Authorization",
            format!("Bearer {NODE_KEY}").as_str(),
        ))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(session_json_created(id, secret, created_at, expires_at)),
        )
        .mount(mock)
        .await;
}

/// [`mock_session`] with a `latency_ms` field (any JSON value, so tests can
/// send out-of-range ones).
pub async fn mock_session_latency(
    mock: &MockServer,
    id: SessionId,
    secret: &[u8; 32],
    latency_ms: serde_json::Value,
) {
    let mut body = session_json(id, secret, in_a_day());
    body["latency_ms"] = latency_ms;
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .and(header(
            "Authorization",
            format!("Bearer {NODE_KEY}").as_str(),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(mock)
        .await;
}

/// [`mock_session`] with other output keys.
pub async fn mock_session_keys(
    mock: &MockServer,
    id: SessionId,
    secret: &[u8; 32],
    expires_at: OffsetDateTime,
    keys: &[&str],
) {
    let mut body = session_json(id, secret, expires_at);
    body["output_keys"] = serde_json::json!(keys);
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .and(header(
            "Authorization",
            format!("Bearer {NODE_KEY}").as_str(),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(mock)
        .await;
}

/// POST requests rest-api received for a new session.
pub async fn creates(mock: &MockServer) -> usize {
    mock.received_requests()
        .await
        .unwrap_or_default()
        .iter()
        .filter(|r| {
            r.method == wiremock::http::Method::POST && r.url.path() == "/api/live/sessions"
        })
        .count()
}

/// `created_at` of a dev plugin session written now (RFC 3339, UTC, ms;
/// SWIRL-172: the ingest only takes entries created after it started).
pub fn created_now() -> String {
    let now = OffsetDateTime::now_utc();
    now.replace_nanosecond(now.millisecond() as u32 * 1_000_000)
        .unwrap()
        .format(&Rfc3339)
        .unwrap()
}

pub fn in_a_day() -> OffsetDateTime {
    OffsetDateTime::now_utc() + Duration::from_secs(86_400)
}

/// GET requests rest-api received for `id`.
pub async fn lookups_for(mock: &MockServer, id: SessionId) -> usize {
    let p = lookup_path(id);
    mock.received_requests()
        .await
        .unwrap_or_default()
        .iter()
        .filter(|r| r.url.path() == p)
        .count()
}

/// The final `stats` line of the only packet trace in `dir`.
pub fn trace_stats(dir: &Path) -> serde_json::Value {
    let files: Vec<_> = std::fs::read_dir(dir)
        .expect("trace dir")
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(files.len(), 1, "one trace: {files:?}");
    let text = std::fs::read_to_string(&files[0]).unwrap();
    text.lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .filter_map(|v| v.get("stats").cloned())
        .next_back()
        .expect("a final stats line")
}

/// A clean directory for one test under cargo's per-target temp dir.
pub fn test_dir(name: &str) -> PathBuf {
    let p = Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join("swirl19")
        .join(name);
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    p
}

pub struct TestIngest {
    pub addr: SocketAddr,
    /// SRT output listener (127.0.0.1, ephemeral port), if on.
    pub srt_addr: Option<SocketAddr>,
    /// Plugin socket (127.0.0.1, ephemeral port), if on.
    pub plugin_addr: Option<SocketAddr>,
    /// SRT input listeners (SWIRL-87), if on.
    pub srt_in_addr: Option<SocketAddr>,
    pub srtla_in_addr: Option<SocketAddr>,
    /// Built-in SRTLA front's public socket (SWIRL-469), if on.
    pub srtla_front_addr: Option<SocketAddr>,
    pub plugin: Option<Arc<PluginHub>>,
    pub stats: Arc<ServerStats>,
    /// Session report counters (rest-api and ws-server).
    pub control: Option<Arc<ControlStats>>,
    pub out_dir: PathBuf,
    pub trace_dir: PathBuf,
    shutdown: Option<oneshot::Sender<()>>,
    handle: JoinHandle<std::io::Result<()>>,
}

impl TestIngest {
    /// An ingest on 127.0.0.1:0 against `mock`, with test settings changed
    /// by `tweak`. It stands for a node that has been up for an hour
    /// (`process_start`), so sessions mocked just before it starts are
    /// served; restart tests set `process_start = None` (the bind time).
    pub async fn start(
        name: &str,
        mock: &MockServer,
        tweak: impl FnOnce(&mut ServerConfig),
    ) -> Self {
        let dir = test_dir(name);
        let mut config = ServerConfig {
            listen: "127.0.0.1:0".parse().unwrap(),
            // Off by default (SWIRL-134); the tests check the recording.
            record: true,
            output_dir: dir.join("recordings"),
            trace_dir: Some(dir.join("traces")),
            reliability: ReliabilityConfig::with_latency(LATENCY_US),
            srt_output: Some("127.0.0.1:0".parse().unwrap()),
            // The tests' phones mostly run faster than real time (speed 10)
            // and check the TS against capture times; the release clock
            // (the default, SWIRL-145) has its own test,
            // `srt_release_clock.rs`.
            srt_timestamps: ingest::ts::TimestampMode::Capture,
            // The same for the plugin feed's audio stamps (SWIRL-183): at
            // speed 10 the audio is 1024 samples per 2.1 ms, which the
            // sample-continuous timeline would thin out to the real rate.
            // `plugin.rs` has the continuous stamps' end-to-end test.
            plugin_audio: ingest::plugin::PluginAudioMode::Frame,
            plugin_listen: Some("127.0.0.1:0".parse().unwrap()),
            process_start: Some(OffsetDateTime::now_utc() - Duration::from_secs(3600)),
            ..ServerConfig::default()
        };
        tweak(&mut config);
        let out_dir = config.output_dir.clone();
        let trace_dir = dir.join("traces");
        let client = SessionClient::new(&mock.uri(), NODE_KEY).unwrap();
        let server = Server::bind(config, client).await.unwrap();
        let addr = server.local_addr().unwrap();
        let srt_addr = server.srt_local_addr();
        let plugin_addr = server.plugin_local_addr();
        let srt_in_addr = server.srt_input_addr(ingest::control::Protocol::Srt);
        let srtla_in_addr = server.srt_input_addr(ingest::control::Protocol::Srtla);
        let srtla_front_addr = server.srtla_front_addr();
        let plugin = server.plugin_hub();
        let stats = server.stats();
        let control = server.control_stats();
        let (tx, rx) = oneshot::channel::<()>();
        let handle = tokio::spawn(server.run(async move {
            let _ = rx.await;
        }));
        Self {
            addr,
            srt_addr,
            plugin_addr,
            srt_in_addr,
            srtla_in_addr,
            srtla_front_addr,
            plugin,
            stats,
            control,
            out_dir,
            trace_dir,
            shutdown: Some(tx),
            handle,
        }
    }

    pub fn snap(&self) -> StatsSnapshot {
        self.stats.snapshot()
    }

    /// Shuts the server down (flushing everything) and waits for it.
    pub async fn stop(mut self) -> StatsSnapshot {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        tokio::time::timeout(Duration::from_secs(10), &mut self.handle)
            .await
            .expect("server stops")
            .expect("server task")
            .expect("server run");
        self.stats.snapshot()
    }

    /// The only recording directory. The recording writer runs on its own
    /// thread, so this waits up to 5 s for the directory to appear.
    pub fn recording_dir(&self) -> PathBuf {
        let end = Instant::now() + Duration::from_secs(5);
        while Instant::now() < end
            && !std::fs::read_dir(&self.out_dir).is_ok_and(|mut d| d.next().is_some())
        {
            std::thread::sleep(Duration::from_millis(10));
        }
        let dirs: Vec<_> = std::fs::read_dir(&self.out_dir)
            .expect("recordings exist")
            .map(|e| e.unwrap().path())
            .collect();
        assert_eq!(dirs.len(), 1, "one recording: {dirs:?}");
        dirs[0].clone()
    }
}

/// Polls `f` until it holds or `timeout` passes.
pub async fn wait_for(timeout: Duration, mut f: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + timeout;
    loop {
        if f() {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

pub fn phone_config(
    to: SocketAddr,
    id: SessionId,
    secret: [u8; 32],
    frames: Vec<MediaFrame>,
) -> FakePhoneConfig {
    let mut c = FakePhoneConfig::new(to, id, secret_box(secret), frames);
    c.speed = 10.0;
    c.reliability = ReliabilityConfig::with_latency(LATENCY_US);
    c.bind = "127.0.0.1:0".parse().unwrap();
    c
}

/// Raw AAC payloads of an ADTS stream.
pub fn adts_payloads(data: &[u8]) -> Vec<Vec<u8>> {
    ingest::media::adts_frames(data)
        .expect("valid ADTS")
        .iter()
        .map(|f| f.payload.to_vec())
        .collect()
}

/// `codec_name,nb_read_frames` from ffprobe, or `None` without ffprobe.
pub fn ffprobe(file: &Path) -> Option<String> {
    let out = std::process::Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-count_frames",
            "-select_streams",
            "0",
            "-show_entries",
            "stream=codec_name,nb_read_frames",
            "-of",
            "csv=p=0",
        ])
        .arg(file)
        .output()
        .ok()?;
    assert!(
        out.status.success(),
        "ffprobe failed on {}: {}",
        file.display(),
        String::from_utf8_lossy(&out.stderr)
    );
    Some(String::from_utf8_lossy(&out.stdout).trim().to_owned())
}
