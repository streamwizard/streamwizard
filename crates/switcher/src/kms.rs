//! Signs with a key that stays in Infisical KMS, as `kms.ts` in
//! `@repo/service-token` does. This process only holds a login that may use
//! the key, so there is no private key here to steal.

use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use reqwest::{Method, StatusCode, Url};
use serde_json::{Value, json};
use tokio::sync::Mutex;
use zeroize::Zeroizing;

/// For each request to Infisical.
const TIMEOUT: Duration = Duration::from_secs(2);
/// Log in again this long before the login ends.
const LOGIN_MARGIN: Duration = Duration::from_secs(60);
/// RFC 8410: the SPKI of an Ed25519 key is this prefix and the 32 byte key.
const SPKI_ED25519_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

#[derive(Debug, thiserror::Error)]
pub enum KmsError {
    /// Names the setting, never its value.
    #[error("{0}")]
    Setting(&'static str),
    #[error("Infisical KMS didn't answer the {0}")]
    NoAnswer(&'static str),
    /// The status only: a body can hold more than a log should.
    #[error("Infisical KMS refused the {0} ({1})")]
    Refused(&'static str, u16),
    #[error("Infisical KMS gave no usable answer to the {0}")]
    Body(&'static str),
}

struct Login {
    token: Zeroizing<String>,
    until: Instant,
}

/// One key in KMS and the login that may use it.
pub struct Kms {
    http: reqwest::Client,
    base: Url,
    service: String,
    key_id: String,
    client_id: String,
    client_secret: Zeroizing<String>,
    login: Mutex<Option<Login>>,
}

impl Kms {
    /// `key` is `<service>.<key id>` (`KMS_KEY_ID`).
    pub fn new(
        url: &str,
        key: &str,
        client_id: String,
        client_secret: Zeroizing<String>,
    ) -> Result<Self, KmsError> {
        let base: Url = url
            .parse()
            .map_err(|_| KmsError::Setting("INFISICAL_KMS_URL is not a URL"))?;
        // The login goes there: plain http only to this machine.
        let local = matches!(base.host_str(), Some("localhost" | "127.0.0.1"));
        if base.scheme() != "https" && !(base.scheme() == "http" && local) {
            return Err(KmsError::Setting(
                "INFISICAL_KMS_URL must start with https://",
            ));
        }
        let (service, key_id) = key
            .split_once('.')
            .filter(|(s, id)| !s.is_empty() && uuid::Uuid::parse_str(id).is_ok())
            .ok_or(KmsError::Setting("KMS_KEY_ID must be <service>.<key id>"))?;
        if client_id.is_empty() || client_secret.is_empty() {
            return Err(KmsError::Setting(
                "KMS_CLIENT_ID and KMS_CLIENT_SECRET must be set",
            ));
        }
        let http = reqwest::Client::builder()
            .timeout(TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("reqwest client with defaults");
        Ok(Self {
            http,
            base,
            service: service.to_owned(),
            key_id: key_id.to_owned(),
            client_id,
            client_secret,
            login: Mutex::new(None),
        })
    }

    pub fn service(&self) -> &str {
        &self.service
    }

    async fn send(
        &self,
        what: &'static str,
        method: Method,
        path: &str,
        body: Option<&Value>,
        token: Option<&str>,
    ) -> Result<Value, KmsError> {
        let url = self.base.join(path).map_err(|_| KmsError::Body(what))?;
        let mut req = self.http.request(method, url);
        if let Some(b) = body {
            req = req.json(b);
        }
        if let Some(t) = token {
            req = req.bearer_auth(t);
        }
        let res = req.send().await.map_err(|_| KmsError::NoAnswer(what))?;
        if !res.status().is_success() {
            return Err(KmsError::Refused(what, res.status().as_u16()));
        }
        res.json().await.map_err(|_| KmsError::Body(what))
    }

    async fn access_token(&self) -> Result<Zeroizing<String>, KmsError> {
        let mut login = self.login.lock().await;
        if let Some(l) = login.as_ref().filter(|l| l.until > Instant::now()) {
            return Ok(l.token.clone());
        }
        let body =
            json!({ "clientId": self.client_id, "clientSecret": self.client_secret.as_str() });
        let path = "/api/v1/auth/universal-auth/login";
        let v = self
            .send("login", Method::POST, path, Some(&body), None)
            .await?;
        let token = v["accessToken"].as_str().ok_or(KmsError::Body("login"))?;
        let lasts = v["expiresIn"].as_u64().ok_or(KmsError::Body("login"))?;
        let token = Zeroizing::new(token.to_owned());
        *login = Some(Login {
            token: token.clone(),
            until: Instant::now() + Duration::from_secs(lasts).saturating_sub(LOGIN_MARGIN),
        });
        Ok(token)
    }

    async fn request(
        &self,
        what: &'static str,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value, KmsError> {
        let token = self.access_token().await?;
        let first = self
            .send(what, method.clone(), path, body, Some(&token))
            .await;
        if !matches!(first, Err(KmsError::Refused(_, s)) if s == StatusCode::UNAUTHORIZED) {
            return first;
        }
        // The login can end early, for example when someone revokes it: try a
        // new one once.
        self.login.lock().await.take();
        let token = self.access_token().await?;
        self.send(what, method, path, body, Some(&token)).await
    }

    /// The public half of the key, base64url (`x` of its JWK).
    pub async fn public_key(&self) -> Result<String, KmsError> {
        const WHAT: &str = "public key";
        let path = format!("/api/v1/kms/keys/{}/public-key", self.key_id);
        let v = self.request(WHAT, Method::GET, &path, None).await?;
        let der = v["publicKey"]
            .as_str()
            .and_then(|s| STANDARD.decode(s).ok())
            .ok_or(KmsError::Body(WHAT))?;
        match der.strip_prefix(&SPKI_ED25519_PREFIX) {
            Some(key) if key.len() == 32 => Ok(URL_SAFE_NO_PAD.encode(key)),
            _ => Err(KmsError::Setting("the key in KMS is not an ED25519 key")),
        }
    }

    /// The signature of `data`, base64url.
    pub async fn sign(&self, data: &str) -> Result<String, KmsError> {
        const WHAT: &str = "signing";
        let path = format!("/api/v1/kms/keys/{}/sign", self.key_id);
        let body = json!({ "signingAlgorithm": "ED25519", "data": STANDARD.encode(data) });
        let v = self.request(WHAT, Method::POST, &path, Some(&body)).await?;
        v["signature"]
            .as_str()
            .and_then(|s| STANDARD.decode(s).ok())
            .filter(|sig| sig.len() == 64)
            .map(|sig| URL_SAFE_NO_PAD.encode(sig))
            .ok_or(KmsError::Body(WHAT))
    }
}
