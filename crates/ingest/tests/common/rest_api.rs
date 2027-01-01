use super::*;

/// A stand-in for rest-api's session endpoints (§4.2), enough for session
/// recovery (SWIRL-132) and renewal (SWIRL-140): `POST /api/live/sessions`
/// creates a session now (fixed test token and stream key) and revokes the
/// open ones, unless a recovering stream asks while another stream has the
/// open one (409 `live_elsewhere`, SW-882); `POST /api/live/sessions/:id/renew` moves an open session's
/// expiry to now + the lifetime; the node lookup serves the open, unexpired
/// ones by id with their current expiry (404 otherwise).
#[derive(Clone)]
pub struct MockRestApi {
    state: Arc<Mutex<MockRestState>>,
}

struct MockSession {
    id: SessionId,
    key: [u8; 32],
    created_at: OffsetDateTime,
    expires_at: OffsetDateTime,
    revoked: bool,
    /// The stream it belongs to (SW-882).
    stream_id: Option<String>,
}

struct MockRestState {
    sessions: Vec<MockSession>,
    ingest: SocketAddr,
    next: u64,
    /// `latency_ms` of both answers (SWIRL-133); `None` leaves it out, as
    /// a rest-api before SWIRL-133 does.
    latency_ms: Option<u32>,
    /// `LIVE_SESSION_LIFETIME_S`: create and renew set the expiry to now +
    /// this. Default 24 h.
    lifetime: Duration,
    creates: usize,
    /// Successful renewals, with when each was answered.
    renewals: Vec<Instant>,
    /// Renew requests that got 404.
    renew_refused: usize,
}

pub const ACCESS_TOKEN: &str = "test-access-token-swirl132";
pub const STREAM_KEY: &str = "test-stream-key-swirl132";

impl MockRestApi {
    /// Mounts both endpoints on `mock`; new sessions point at `ingest`.
    pub async fn mount(mock: &MockServer, ingest: SocketAddr) -> Self {
        let api = Self {
            state: Arc::new(Mutex::new(MockRestState {
                sessions: Vec::new(),
                ingest,
                next: 0x1320,
                latency_ms: None,
                lifetime: Duration::from_secs(86_400),
                creates: 0,
                renewals: Vec::new(),
                renew_refused: 0,
            })),
        };
        Mock::given(method("POST"))
            .and(path("/api/live/sessions"))
            .and(header(
                "Authorization",
                format!("Bearer {ACCESS_TOKEN}").as_str(),
            ))
            .respond_with(CreateResponder(api.clone()))
            .mount(mock)
            .await;
        Mock::given(method("POST"))
            .and(path_regex(r"^/api/live/sessions/[0-9a-f]{16}/renew$"))
            .respond_with(RenewResponder(api.clone()))
            .mount(mock)
            .await;
        Mock::given(method("GET"))
            .and(path_regex(
                r"^/api/ingest-nodes/live-sessions/[0-9a-f]{16}$",
            ))
            .and(header(
                "Authorization",
                format!("Bearer {NODE_KEY}").as_str(),
            ))
            .respond_with(LookupResponder(api.clone()))
            .mount(mock)
            .await;
        api
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, MockRestState> {
        self.state.lock().unwrap()
    }

    pub fn set_ingest(&self, addr: SocketAddr) {
        self.lock().ingest = addr;
    }

    /// The `latency_ms` both endpoints state from now on (`None`: no field).
    pub fn set_latency_ms(&self, latency_ms: Option<u32>) {
        self.lock().latency_ms = latency_ms;
    }

    /// The session lifetime of creates and renewals from now on.
    pub fn set_lifetime(&self, lifetime: Duration) {
        self.lock().lifetime = lifetime;
    }

    /// A session created at `created_at` (as if through the app before),
    /// revoking the open ones. It expires a lifetime after `created_at`.
    pub fn insert(&self, created_at: OffsetDateTime) -> (SessionId, [u8; 32]) {
        self.insert_for(created_at, None)
    }

    /// [`Self::insert`] for the stream `stream_id`.
    pub fn insert_for(
        &self,
        created_at: OffsetDateTime,
        stream_id: Option<&str>,
    ) -> (SessionId, [u8; 32]) {
        let mut st = self.lock();
        st.next += 1;
        let n = st.next;
        let id = session_id(n);
        let key = secret(n as u8);
        for s in &mut st.sessions {
            s.revoked = true;
        }
        let expires_at = created_at + st.lifetime;
        st.sessions.push(MockSession {
            id,
            key,
            created_at,
            expires_at,
            revoked: false,
            stream_id: stream_id.map(str::to_owned),
        });
        (id, key)
    }

    /// The sessions that are not revoked.
    pub fn open(&self) -> Vec<SessionId> {
        let st = self.lock();
        let open = st.sessions.iter().filter(|s| !s.revoked);
        open.map(|s| s.id).collect()
    }

    fn live_elsewhere(&self, stream_id: Option<&str>) -> bool {
        let now = OffsetDateTime::now_utc();
        self.lock()
            .sessions
            .iter()
            .any(|s| !s.revoked && s.expires_at > now && s.stream_id.as_deref() != stream_id)
    }

    /// Ids created so far, oldest first.
    pub fn ids(&self) -> Vec<SessionId> {
        self.lock().sessions.iter().map(|s| s.id).collect()
    }

    /// Sessions created through `POST /api/live/sessions`.
    pub fn creates(&self) -> usize {
        self.lock().creates
    }

    /// Successful renewals.
    pub fn renews(&self) -> usize {
        self.lock().renewals.len()
    }

    /// When each successful renewal was answered.
    pub fn renewed_at(&self) -> Vec<Instant> {
        self.lock().renewals.clone()
    }

    /// Renew requests refused with 404.
    pub fn renews_refused(&self) -> usize {
        self.lock().renew_refused
    }

    /// `id`'s current expiry.
    pub fn expires_at(&self, id: SessionId) -> Option<OffsetDateTime> {
        self.lock()
            .sessions
            .iter()
            .find(|s| s.id == id)
            .map(|s| s.expires_at)
    }
}

/// Whole seconds from now until `t` (at least 0), as rest-api's
/// `expires_in`.
fn expires_in(t: OffsetDateTime) -> u64 {
    (t - OffsetDateTime::now_utc()).whole_seconds().max(0) as u64
}

struct CreateResponder(MockRestApi);

impl Respond for CreateResponder {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let body: serde_json::Value = serde_json::from_slice(&request.body).unwrap_or_default();
        if body["stream_key"] != STREAM_KEY {
            return ResponseTemplate::new(403).set_body_json(serde_json::json!({"error": "no"}));
        }
        let stream_id = body["stream_id"].as_str();
        if body["recovering"] == true && self.0.live_elsewhere(stream_id) {
            return ResponseTemplate::new(409)
                .set_body_json(serde_json::json!({"error": "no", "code": "live_elsewhere"}));
        }
        let (id, key) = self.0.insert_for(OffsetDateTime::now_utc(), stream_id);
        let (ingest, latency_ms, expires_at) = {
            let mut st = self.0.lock();
            st.creates += 1;
            let expires_at = st.sessions.last().expect("just inserted").expires_at;
            (st.ingest, st.latency_ms, expires_at)
        };
        let mut body = serde_json::json!({
            "session_id": id.to_string(),
            "session_secret": URL_SAFE_NO_PAD.encode(key),
            "protocol_version": 1,
            "ingest": [{ "host": ingest.ip().to_string(), "port": ingest.port() }],
            "expires_at": expires_at.format(&Rfc3339).unwrap(),
            "expires_in": expires_in(expires_at),
        });
        if let Some(ms) = latency_ms {
            body["latency_ms"] = ms.into();
        }
        ResponseTemplate::new(201).set_body_json(body)
    }
}

/// `POST /api/live/sessions/:id/renew` (SWIRL-140): 401 without the test
/// token, 404 for a session that is unknown, revoked or expired, else the
/// expiry moves to now + the lifetime (sliding).
struct RenewResponder(MockRestApi);

impl Respond for RenewResponder {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let authorized = request
            .headers
            .get("Authorization")
            .and_then(|v| v.to_str().ok())
            == Some(format!("Bearer {ACCESS_TOKEN}").as_str());
        if !authorized {
            return ResponseTemplate::new(401)
                .set_body_json(serde_json::json!({ "error": "Unauthorized" }));
        }
        let raw = request.url.path().split('/').nth(4).unwrap_or_default();
        let now = OffsetDateTime::now_utc();
        let mut st = self.0.lock();
        let lifetime = st.lifetime;
        let found = st
            .sessions
            .iter_mut()
            .find(|s| s.id.to_string() == raw && !s.revoked && s.expires_at > now);
        let Some(s) = found else {
            st.renew_refused += 1;
            return ResponseTemplate::new(404)
                .set_body_json(serde_json::json!({ "error": "Session not found" }));
        };
        s.expires_at = now + lifetime;
        let body = serde_json::json!({
            "session_id": s.id.to_string(),
            "expires_at": s.expires_at.format(&Rfc3339).unwrap(),
            "expires_in": expires_in(s.expires_at),
        });
        st.renewals.push(Instant::now());
        ResponseTemplate::new(200).set_body_json(body)
    }
}

struct LookupResponder(MockRestApi);

impl Respond for LookupResponder {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let raw = request.url.path().rsplit('/').next().unwrap_or_default();
        let now = OffsetDateTime::now_utc();
        let st = self.0.lock();
        let found = st
            .sessions
            .iter()
            .find(|s| s.id.to_string() == raw && !s.revoked && s.expires_at > now);
        match found {
            Some(s) => {
                let mut body = session_json_created(s.id, &s.key, Some(s.created_at), s.expires_at);
                if let Some(ms) = st.latency_ms {
                    body["latency_ms"] = ms.into();
                }
                ResponseTemplate::new(200).set_body_json(body)
            }
            None => revoked(),
        }
    }
}
