//! A fake ws-server (consumer and bot sockets, token checked per dial), a
//! fake rest-api with a fake OBS per user (wiremock), and a service on
//! ephemeral ports with short timings.

#![allow(dead_code)]

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use switcher::token::{self, Scope, Signer};
use switcher::{Running, Service, Timing};
use tokio::net::TcpListener;
use wiremock::{Mock, MockServer, Respond, ResponseTemplate};

mod fake_ws;
pub use fake_ws::FakeWs;

/// RFC 8032 test 1: a public throwaway key pair, never a real one.
pub const JWK: &str = r#"{"kty":"OKP","crv":"Ed25519","d":"nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A","x":"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo","kid":"test-kid","svc":"obs-auto-switcher"}"#;
pub const X: &str = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";

pub fn user(n: usize) -> String {
    format!("00000000-0000-4000-8000-{n:012}")
}

pub fn scene(name: &str) -> Value {
    let n = match name {
        "Live" => 1,
        "Live2" => 2,
        "Low" => 3,
        "BRB" => 4,
        _ => 9,
    };
    json!({"uuid": format!("10000000-0000-4000-8000-{n:012}"), "name": name})
}

pub fn uuid_of(name: &str) -> String {
    scene(name)["uuid"].as_str().unwrap().to_owned()
}

pub fn config(u: &str) -> Value {
    json!({
        "user_id": u,
        "live_scenes": [scene("Live"), scene("Live2")],
        "low_scene": scene("Low"),
        "offline_scene": scene("BRB"),
        "preset": "custom",
        "settings": {
            "low_bitrate_kbps": 500, "min_fps": 10, "max_drop_pct": 5, "rtt_limit_ms": 0,
            "fallback_after_s": 1, "offline_grace_s": 0, "recover_after_s": 2,
            "startup_after_s": 1, "min_scene_time_s": 0, "flap_backoff_max": 1,
        },
        "pinned_stream_key_id": null,
        "hold": null,
        "warning_source": null,
        "auto_stop_minutes": null,
        "updated_at": "2026-12-15T12:00:00Z",
    })
}

pub fn frame(u: &str, kind: &str, payload: Value) -> String {
    json!({"userId": u, "type": format!("streamwizard.{kind}"), "payload": payload, "ts": 1})
        .to_string()
}

pub fn good(u: &str) -> String {
    frame(
        u,
        "ingest_stats",
        json!({
            "session_id": "s1", "protocol": "swl", "stream_key_id": "cam", "kbps": 2500, "rtt_ms": 60,
            "drop_pct": 0, "latency_ms": 200, "ms_rcv_buf": 200, "feed_state": "live", "fps": 30,
        }),
    )
}

pub fn down(u: &str) -> String {
    frame(
        u,
        "ingest_stats",
        json!({
            "session_id": "s1", "protocol": "swl", "stream_key_id": "cam", "kbps": 0, "drop_pct": 0,
            "latency_ms": 200, "ms_rcv_buf": 0, "feed_state": "down", "fps": 0,
        }),
    )
}

pub fn scene_changed(u: &str, name: &str, at_ms: i64) -> String {
    let at = time::OffsetDateTime::from_unix_timestamp_nanos(at_ms as i128 * 1_000_000)
        .unwrap()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap();
    frame(
        u,
        "obs_scene_changed",
        json!({
            "instanceId": "i", "sceneName": name, "sceneUuid": uuid_of(name), "at": at,
        }),
    )
}

pub fn now_ms() -> i64 {
    switcher::clock::Clock::wall()
}

// ── fake rest-api and OBS ───────────────────────────────────────────────────

#[derive(Default)]
pub struct State {
    pub configs: HashMap<String, Value>,
    /// Answer `GET configs` with this status instead (500: rest-api down).
    pub configs_status: Option<u16>,
    /// The next `GET configs/:userId` calls answer with these statuses.
    pub fail_config: Vec<u16>,
    /// The scene each user's OBS shows (uuid).
    pub scene: HashMap<String, String>,
    /// Scene uuids that do not exist.
    pub missing: Vec<String>,
    /// The next obs-command calls answer with these statuses.
    pub fail: Vec<u16>,
    /// The next scene set runs, then answers this status (504: rest-api's
    /// node_timeout, the switch may land).
    pub set_ran_then: Option<u16>,
    /// Answer scene sets after this long (they run at once).
    pub set_delay: Option<Duration>,
    /// Right before the next scene set, OBS moves to this scene (the user).
    pub move_before_set: Option<String>,
    /// Transitions answer this status.
    pub transitions_status: Option<u16>,
    /// The next obs-command calls of one user answer these statuses.
    pub fail_user: HashMap<String, Vec<u16>>,
    /// `GetSceneItemList` answers after this long.
    pub items_delay: Option<Duration>,
    /// `PUT outage` answers this status and stores nothing (404: a rest-api
    /// from before it).
    pub outage_status: Option<u16>,
    /// Every request: (method, path, body).
    pub log: Vec<(String, String, Value)>,
}

#[derive(Clone, Default)]
pub struct FakeRest(pub Arc<Mutex<State>>);

impl FakeRest {
    pub fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().unwrap()
    }

    /// Scene sets that ran, per user: target uuids.
    pub fn sets(&self, u: &str) -> Vec<Value> {
        self.commands(u, "SetCurrentProgramScene")
    }

    pub fn commands(&self, u: &str, request: &str) -> Vec<Value> {
        let s = self.lock();
        s.log
            .iter()
            .filter(|(_, p, _)| p.contains(u) && p.ends_with("obs-command"))
            .flat_map(|(_, _, b)| b["commands"].as_array().cloned().unwrap_or_default())
            .filter(|c| c["request"] == request)
            .collect()
    }

    pub fn posts(&self, u: &str, suffix: &str) -> Vec<Value> {
        let s = self.lock();
        s.log
            .iter()
            .filter(|(m, p, _)| m == "POST" && p.contains(u) && p.ends_with(suffix))
            .map(|(_, _, b)| b.clone())
            .collect()
    }

    fn obs(&self, u: &str, cmd: &Value) -> Value {
        let mut s = self.lock();
        let req = cmd["request"].as_str().unwrap_or_default();
        let current = s.scene.get(u).cloned().unwrap_or_default();
        match req {
            "GetCurrentProgramScene" => {
                json!({"ok": true, "response": {"sceneUuid": current, "sceneName": name_of(&current)}})
            }
            "SetCurrentProgramScene" => {
                if let Some(m) = s.move_before_set.take() {
                    s.scene.insert(u.into(), m);
                }
                let current = s.scene.get(u).cloned().unwrap_or_default();
                let target = cmd["params"]["sceneUuid"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned();
                if let Some(guard) = cmd["only_if_scene_in"].as_array()
                    && !guard.iter().any(|g| g == current.as_str())
                {
                    return json!({"ok": false, "error": "scene_guard",
                        "current_scene": {"uuid": current, "name": name_of(&current)}});
                }
                if s.missing.contains(&target) {
                    return json!({"ok": false, "error": "No source was found", "code": 600});
                }
                s.scene.insert(u.into(), target);
                json!({"ok": true})
            }
            "StopStream" => json!({"ok": true}),
            "GetSceneItemList" => json!({"ok": true, "response": {"sceneItems": [
                {"sceneItemId": 7, "sourceName": "Warn", "sourceUuid": "30000000-0000-4000-8000-000000000007"},
            ]}}),
            "SetSceneItemEnabled" => json!({"ok": true}),
            _ => json!({"ok": false, "error": "not in the fake"}),
        }
    }
}

pub fn name_of(uuid: &str) -> &'static str {
    ["Live", "Live2", "Low", "BRB", "Other"]
        .into_iter()
        .find(|n| uuid_of(n) == uuid)
        .unwrap_or("?")
}

impl Respond for FakeRest {
    fn respond(&self, req: &wiremock::Request) -> ResponseTemplate {
        let path = req.url.path().to_owned();
        let method = req.method.to_string();
        let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
        let auth = req
            .headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|a| a.strip_prefix("Bearer "));
        if !auth.is_some_and(|t| token::verify(X, t, Scope::AutoSwitcher).is_ok()) {
            return ResponseTemplate::new(401).set_body_json(json!({"error": "Unauthorized"}));
        }
        self.lock()
            .log
            .push((method.clone(), path.clone(), body.clone()));
        let rest = path
            .strip_prefix("/internal/auto-switcher/")
            .unwrap_or_default();
        let ok = |v: Value| ResponseTemplate::new(200).set_body_json(v);
        if rest == "configs" {
            let s = self.lock();
            if let Some(code) = s.configs_status {
                return ResponseTemplate::new(code).set_body_json(json!({"error": "down"}));
            }
            return ok(json!({"configs": s.configs.values().cloned().collect::<Vec<_>>()}));
        }
        if let Some(u) = rest.strip_prefix("configs/") {
            let mut s = self.lock();
            if !s.fail_config.is_empty() {
                let code = s.fail_config.remove(0);
                return ResponseTemplate::new(code).set_body_json(json!({"error": "down"}));
            }
            return match s.configs.get(u) {
                Some(c) => ok(c.clone()),
                None => ResponseTemplate::new(404).set_body_json(json!({"error": "not_found"})),
            };
        }
        let u = rest.split('/').nth(1).unwrap_or_default().to_owned();
        if rest.ends_with("/transitions") {
            if let Some(code) = self.lock().transitions_status {
                return ResponseTemplate::new(code).set_body_json(json!({"error": "refused"}));
            }
            return ok(json!({"duplicate": false}));
        }
        if rest.ends_with("/decisions") {
            // rest-api's strict schema: only these fields, strings 1..=200.
            const FIELDS: [&str; 8] = [
                "at",
                "outcome",
                "from_scene",
                "to_scene",
                "reason",
                "detail",
                "session_id",
                "error",
            ];
            let ok_body = body.as_object().is_some_and(|m| {
                m.iter().all(|(k, v)| {
                    FIELDS.contains(&k.as_str())
                        && (v.is_number()
                            || v.as_str()
                                .is_some_and(|s| (1..=200).contains(&s.chars().count())))
                })
            });
            let code = if ok_body { 204 } else { 400 };
            return ResponseTemplate::new(code);
        }
        if rest.ends_with("/outage") {
            let mut s = self.lock();
            if let Some(code) = s.outage_status {
                return ResponseTemplate::new(code);
            }
            if let Some(c) = s.configs.get_mut(&u) {
                c["outage"] = body["outage"].clone();
            }
            return ResponseTemplate::new(204);
        }
        if rest.ends_with("/hold/clear") {
            return ok(json!({"cleared": true}));
        }
        let fail = {
            let mut s = self.lock();
            let mine = s
                .fail_user
                .get_mut(&u)
                .filter(|f| !f.is_empty())
                .map(|f| f.remove(0));
            mine.or_else(|| (!s.fail.is_empty()).then(|| s.fail.remove(0)))
        };
        if let Some(code) = fail {
            let error = match code {
                409 => "obs_not_running",
                504 => "node_timeout",
                _ => "obs_unreachable",
            };
            return ResponseTemplate::new(code).set_body_json(json!({"error": error}));
        }
        let cmds = body["commands"].as_array().cloned().unwrap_or_default();
        let set = cmds
            .iter()
            .any(|c| c["request"] == "SetCurrentProgramScene");
        let results: Vec<Value> = cmds.iter().map(|c| self.obs(&u, c)).collect();
        if let Some(code) = set.then(|| self.lock().set_ran_then.take()).flatten() {
            return ResponseTemplate::new(code).set_body_json(json!({"error": "node_timeout"}));
        }
        let mut t = ok(json!({"results": results}));
        if let Some(d) = self.lock().set_delay.filter(|_| set) {
            t = t.set_delay(d);
        }
        let items = cmds.iter().any(|c| c["request"] == "GetSceneItemList");
        if let Some(d) = self.lock().items_delay.filter(|_| items) {
            t = t.set_delay(d);
        }
        t
    }
}

pub struct Stack {
    pub ws: FakeWs,
    pub rest: FakeRest,
    pub mock: MockServer,
    pub svc: Running,
    pub health: SocketAddr,
    opts: Opts,
}

/// How a test stack is built.
#[derive(Clone)]
pub struct Opts {
    pub users: usize,
    pub dry_run: bool,
    pub give_up: Duration,
    pub hook: switcher::runner::TestHook,
    pub min_gap: Duration,
}

impl Default for Opts {
    fn default() -> Self {
        Self {
            users: 1,
            dry_run: false,
            give_up: Timing::default().give_up,
            hook: Default::default(),
            min_gap: Duration::from_secs(1),
        }
    }
}

/// A stack with `users` users on BRB, the service started.
pub async fn stack(users: usize, dry_run: bool) -> Stack {
    stack_opts(
        Opts {
            users,
            dry_run,
            ..Opts::default()
        },
        |_| {},
    )
    .await
}

pub async fn stack_with(users: usize, dry_run: bool, give_up: Duration) -> Stack {
    stack_setup(users, dry_run, give_up, |_| {}).await
}

/// A stack whose fake rest-api `setup` changes before the service starts.
pub async fn stack_setup(
    users: usize,
    dry_run: bool,
    give_up: Duration,
    setup: impl FnOnce(&mut State),
) -> Stack {
    stack_opts(
        Opts {
            users,
            dry_run,
            give_up,
            ..Opts::default()
        },
        setup,
    )
    .await
}

pub async fn stack_opts(o: Opts, setup: impl FnOnce(&mut State)) -> Stack {
    let ws = FakeWs::start().await;
    let rest = FakeRest::default();
    {
        let mut s = rest.lock();
        for n in 1..=o.users {
            s.configs.insert(user(n), config(&user(n)));
            s.scene.insert(user(n), uuid_of("BRB"));
        }
        setup(&mut s);
    }
    let mock = MockServer::start().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(rest.clone())
        .mount(&mock)
        .await;
    let (svc, health) = service(&ws, &mock, &o).await;
    Stack {
        ws,
        rest,
        mock,
        svc,
        health,
        opts: o,
    }
}

/// Starts the service on the fakes.
async fn service(ws: &FakeWs, mock: &MockServer, o: &Opts) -> (Running, SocketAddr) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let health = listener.local_addr().unwrap();
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let tls = Arc::new(
        rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(rustls::RootCertStore::empty())
            .with_no_client_auth(),
    );
    let timing = Timing {
        ws: switcher::ws::Timing {
            // Generous for a busy machine: half-open is noticed in 2 to 3 s.
            ping_every: Duration::from_secs(1),
            retry_first: Duration::from_millis(100),
            retry_max: Duration::from_millis(400),
            stable_after: Duration::from_secs(1),
            dial_timeout: Duration::from_secs(2),
        },
        loader: switcher::configs::LoaderTiming {
            retry_first: Duration::from_millis(100),
            retry_max: Duration::from_millis(200),
            min_gap: o.min_gap,
            ..Default::default()
        },
        rest_timeout: Duration::from_secs(1),
        give_up: o.give_up,
        warning: switcher::obs::WarningBudget {
            total: Duration::from_millis(1_500),
            min_second: Duration::from_millis(800),
        },
    };
    let svc = switcher::start(Service {
        ws_server_url: ws.url().parse().unwrap(),
        rest_api_url: mock.uri().parse().unwrap(),
        signer: Arc::new(Signer::from_jwk(JWK).unwrap()),
        dry_run: o.dry_run,
        tls,
        health_listener: Some(listener),
        timing,
        hook: o.hook.clone(),
    });
    (svc, health)
}

impl Stack {
    /// A new process of the service; the fakes keep what they have.
    pub async fn restart(self) -> Self {
        drop(self.svc);
        let ws = self.ws;
        wait_for("the old sockets closed", 3_000, || ws.consumers() == 0).await;
        let (svc, health) = service(&ws, &self.mock, &self.opts).await;
        let s = Self {
            ws,
            svc,
            health,
            ..self
        };
        s.ready().await;
        s
    }

    /// Waits until the feed socket is open and configs are loaded.
    pub async fn ready(&self) {
        wait_for("feed and configs", 5_000, || {
            self.ws.consumers() > 0 && self.svc.health.configs_loaded.load(Ordering::Relaxed)
        })
        .await;
    }

    /// Sends `f(user)` for `users` every 250 ms for `ms`.
    pub async fn feed(&self, users: usize, ms: u64, f: impl Fn(&str) -> String) {
        for _ in 0..ms / 250 {
            for n in 1..=users {
                self.ws.push(f(&user(n)));
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }

    pub fn on_air(&self, u: &str) -> String {
        name_of(&self.rest.lock().scene[u]).to_owned()
    }

    /// Feeds good samples until user 1 is live; panics after 6 s.
    pub async fn go_live(&self) {
        for _ in 0..24 {
            self.ws.push(good(&user(1)));
            tokio::time::sleep(Duration::from_millis(250)).await;
            if self.on_air(&user(1)) == "Live" {
                return;
            }
        }
        panic!("never went live");
    }

    pub fn last_status(&self, u: &str) -> Value {
        self.ws.statuses(u).last().cloned().unwrap_or_default()
    }
}

/// Polls `f` every 20 ms; panics after `ms`.
pub async fn wait_for(what: &str, ms: u64, mut f: impl FnMut() -> bool) {
    for _ in 0..ms / 20 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("timed out waiting for {what}");
}
