use super::*;

/// The body of a lookup's 404: only `revoked: true` ends a session.
#[derive(Deserialize)]
struct NotFoundBody {
    #[serde(default)]
    revoked: bool,
}

impl SessionClient {
    /// Builds a client from `SWL_REST_API_URL` and `SWL_NODE_API_KEY`.
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|var| std::env::var(var))
    }

    pub(super) fn from_lookup(
        lookup: impl Fn(&str) -> Result<String, VarError>,
    ) -> Result<Self, ConfigError> {
        let read = |var: &'static str| -> Result<Zeroizing<String>, ConfigError> {
            match lookup(var) {
                Ok(v) => Ok(Zeroizing::new(v)),
                Err(VarError::NotPresent) => Err(ConfigError::Missing { var }),
                // The OsString in NotUnicode is dropped unformatted.
                Err(VarError::NotUnicode(_)) => Err(ConfigError::Invalid {
                    var,
                    reason: "not valid UTF-8",
                }),
            }
        };

        let url = read(ENV_REST_API_URL)?;
        let key = read(ENV_NODE_API_KEY)?;
        Self::new(&url, &key)
    }

    /// Builds a client for the rest-api at `base_url` with this node's API
    /// key. Errors name the setting, never its value.
    pub fn new(base_url: &str, node_api_key: &str) -> Result<Self, ConfigError> {
        let base_url = parse_base_url(base_url.trim(), ENV_REST_API_URL)?;
        let node_api_key = parse_node_api_key(node_api_key)?;
        let http = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            // Never follow a redirect with the node key attached.
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!(
                "streamwizard-live-ingest/",
                env!("CARGO_PKG_VERSION")
            ))
            .build()
            .map_err(ConfigError::Client)?;

        Ok(Self {
            http,
            base_url,
            node_api_key,
        })
    }

    /// `{base}/api/ingest-nodes/{collection}/{id}`.
    pub(super) fn node_url(&self, collection: &str, id: SessionId) -> Url {
        let mut url = self.base_url.clone();
        url.path_segments_mut()
            .expect("base URL is checked to be a base in parse_base_url")
            .pop_if_empty()
            .extend(["api", "ingest-nodes", collection, &id.to_string()]);
        url
    }

    pub(super) fn session_url(&self, id: SessionId) -> Url {
        self.node_url("live-sessions", id)
    }

    pub(super) fn plugin_session_url(&self, id: SessionId) -> Url {
        self.node_url("plugin-sessions", id)
    }

    pub(super) fn auth_header(&self) -> HeaderValue {
        let value = Zeroizing::new(format!("Bearer {}", self.node_api_key.expose_secret()));
        let mut header = HeaderValue::from_str(&value)
            .expect("node API key is checked to be a valid header value");
        header.set_sensitive(true);
        header
    }

    /// Fetches session `id`. `Ok(None)` means rest-api does not know it, or it
    /// is expired, ended or revoked (rest-api gives one 404 for all of them,
    /// with `{"revoked": true}`; see [`Self::fetch`]).
    ///
    /// An `expires_at` more than [`MAX_SESSION_LIFETIME`] (24 h) from now is
    /// clamped to now + 24 h (SWIRL-140). rest-api never renews further
    /// ahead than its lifetime, so this only matters for a bug or a
    /// misconfigured lifetime; it keeps every session the ingest serves
    /// within what the key ring's forget rule assumes, so a forgotten spent
    /// id is never derived again. A clamped session that is still valid is
    /// moved on by the next re-check.
    pub async fn lookup(&self, id: SessionId) -> Result<Option<Session>, LookupError> {
        let Some(body) = self.fetch(self.session_url(id)).await? else {
            return Ok(None);
        };
        parse_session(&body, id, OffsetDateTime::now_utc()).map(Some)
    }

    /// Fetches plugin session `id` (SWIRL-222; plan §4.5). The same rules
    /// as [`Self::lookup`]: `Ok(None)` for rest-api's one 404 (unknown,
    /// ended, revoked, expired, instance revoked, no access), the same
    /// status mapping and the same 24 h clamp of `expires_at`. Every field
    /// is required; a `latency_ms` outside 100..=2000 is
    /// [`LookupError::BadLatency`].
    pub async fn lookup_plugin(&self, id: SessionId) -> Result<Option<PluginSession>, LookupError> {
        let Some(body) = self.fetch(self.plugin_session_url(id)).await? else {
            return Ok(None);
        };
        parse_plugin_session(&body, id, OffsetDateTime::now_utc()).map(Some)
    }

    /// GET with the node key: the body of a 200 in a zeroizing buffer,
    /// `None` for rest-api's 404 `{"revoked": true}`, else the mapped
    /// error. The one request path of every session lookup and re-check.
    ///
    /// Any other 404 (a proxy without a backend, a rest-api without the
    /// route) says nothing about the session: it is
    /// [`LookupError::UnexpectedStatus`], so running sessions go on.
    pub(super) async fn fetch(&self, url: Url) -> Result<Option<Zeroizing<Vec<u8>>>, LookupError> {
        let response = self.get(url).await?;
        match response.status() {
            StatusCode::OK => read_body(response).await.map(Some),
            StatusCode::NOT_FOUND => {
                let body = read_body(response).await?;
                match serde_json::from_slice::<NotFoundBody>(&body) {
                    Ok(NotFoundBody { revoked: true }) => Ok(None),
                    _ => Err(LookupError::UnexpectedStatus(StatusCode::NOT_FOUND)),
                }
            }
            _ => Err(status_lookup_error(&response)),
        }
    }

    /// Sends a GET with the node key.
    async fn get(&self, url: Url) -> Result<reqwest::Response, LookupError> {
        self.http
            .get(url)
            .header(AUTHORIZATION, self.auth_header())
            .header(ACCEPT, "application/json")
            .send()
            .await
            .map_err(LookupError::Request)
    }
}

/// The error of a lookup answer other than 200 and 404.
fn status_lookup_error(response: &reqwest::Response) -> LookupError {
    match response.status() {
        StatusCode::TOO_MANY_REQUESTS => LookupError::RateLimited {
            retry_after: parse_retry_after(response.headers().get(RETRY_AFTER)),
        },
        s @ (StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) => LookupError::Unauthorized(s),
        s => LookupError::UnexpectedStatus(s),
    }
}

/// The body, at most [`MAX_BODY_BYTES`], in a zeroizing buffer.
async fn read_body(mut response: reqwest::Response) -> Result<Zeroizing<Vec<u8>>, LookupError> {
    // Full capacity up front so the buffer never reallocates and leaves an
    // unzeroized copy behind.
    let mut body = Zeroizing::new(Vec::with_capacity(MAX_BODY_BYTES));
    while let Some(chunk) = response.chunk().await.map_err(LookupError::Request)? {
        if body.len() + chunk.len() > MAX_BODY_BYTES {
            return Err(LookupError::BodyTooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}
