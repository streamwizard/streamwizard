//! Service tokens in `@repo/service-token`'s format: a 60 s EdDSA JWT,
//! signed with the Ed25519 private JWK in `WS_SERVICE_SIGNING_JWK`
//! (`kty` OKP, `crv` Ed25519, `d`, `x`, `kid`, `svc`). One fresh token per
//! socket dial and per rest-api call, for exactly one scope. On staging and in
//! production it also names that environment.
//!
//! Signing is `jsonwebtoken` on aws-lc-rs. The seed `d` goes in as the
//! fixed RFC 8410 PKCS#8 v1 framing (encoding, not crypto). At load the
//! key signs one token and checks it against `x`, so a JWK whose halves do
//! not match fails at start, not at ws-server.
//!
//! The key can also stay in Infisical KMS ([`crate::kms`]), which then signs.
//! Such a token is used for 30 s, so not every call waits for Infisical, and
//! for 50 s when Infisical doesn't answer.

use std::collections::HashMap;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jsonwebtoken::jwk::{
    AlgorithmParameters, CommonParameters, EllipticCurve, Jwk as PublicJwk, OctetKeyPairParameters,
    OctetKeyPairType, ThumbprintHash,
};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use zeroize::Zeroizing;

use crate::kms::{Kms, KmsError};

pub const ISSUER: &str = "streamwizard-service-token";
pub const TTL_S: u64 = 60;
/// A token KMS signed is used again until it is this old.
const REUSE: Duration = Duration::from_secs(30);
/// And until this when no new one can be made.
const USABLE: Duration = Duration::from_secs(50);
/// After a failure KMS is left alone for this long.
const PAUSE: Duration = Duration::from_secs(5);

/// What one token may be used for (`SERVICE_SCOPES`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Scope {
    /// The `role=consumer` socket.
    Consumer,
    /// The `role=bot` socket.
    Bot,
    /// rest-api's `/internal/auto-switcher/*`.
    AutoSwitcher,
}

impl Scope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Consumer => "consumer",
            Self::Bot => "bot",
            Self::AutoSwitcher => "auto-switcher",
        }
    }

    /// `audienceFor` in policy.ts.
    pub fn audience(self) -> &'static str {
        match self {
            Self::AutoSwitcher => "rest-api",
            _ => "ws-server",
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum TokenError {
    /// Never echoes the value: it holds the private key.
    #[error("WS_SERVICE_SIGNING_JWK must be an Ed25519 private JWK with a kid and an svc")]
    Jwk,
    #[error("WS_SERVICE_SIGNING_JWK: d and x are not one key pair")]
    Mismatch,
    #[error("signing failed")]
    Sign,
    #[error(transparent)]
    Kms(#[from] KmsError),
    #[error("Infisical KMS failed a moment ago")]
    Paused,
}

#[derive(Deserialize)]
struct Jwk {
    kty: String,
    crv: String,
    d: Zeroizing<String>,
    x: String,
    kid: String,
    svc: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Claims {
    pub iss: String,
    pub aud: String,
    pub sub: String,
    pub iat: u64,
    pub exp: u64,
    pub jti: String,
    pub scope: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<String>,
}

enum Key {
    Local(EncodingKey),
    Kms(Box<Kms>, Mutex<Made>),
}

/// The tokens KMS signed, and when it last failed.
#[derive(Default)]
struct Made {
    tokens: HashMap<Scope, (Zeroizing<String>, Instant)>,
    failed: Option<Instant>,
}

/// Holds the key; `Debug` shows only the kid.
pub struct Signer {
    key: Key,
    x: String,
    kid: String,
    svc: String,
    env: Option<String>,
}

impl std::fmt::Debug for Signer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Signer").field("kid", &self.kid).finish()
    }
}

/// RFC 8410: PKCS#8 v1 of an Ed25519 key is this prefix and the 32 byte seed.
const PKCS8_ED25519_PREFIX: [u8; 16] = [
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
];

impl Signer {
    pub fn from_jwk(raw: &str) -> Result<Self, TokenError> {
        let jwk: Jwk = serde_json::from_str(raw).map_err(|_| TokenError::Jwk)?;
        if jwk.kty != "OKP" || jwk.crv != "Ed25519" || jwk.kid.is_empty() || jwk.svc.is_empty() {
            return Err(TokenError::Jwk);
        }
        let seed = Zeroizing::new(
            URL_SAFE_NO_PAD
                .decode(jwk.d.as_bytes())
                .map_err(|_| TokenError::Jwk)?,
        );
        if seed.len() != 32 {
            return Err(TokenError::Jwk);
        }
        let mut der = Zeroizing::new(PKCS8_ED25519_PREFIX.to_vec());
        der.extend_from_slice(&seed);
        let signer = Self {
            key: Key::Local(EncodingKey::from_ed_der(&der)),
            x: jwk.x,
            kid: jwk.kid,
            svc: jwk.svc,
            env: None,
        };
        let token = signer.sign(Scope::Consumer)?;
        signer
            .verify(&token, Scope::Consumer)
            .map_err(|_| TokenError::Mismatch)?;
        Ok(signer)
    }

    /// A key in Infisical KMS. Asks Infisical for its public half and for one
    /// signature, so wrong settings fail at start.
    pub async fn from_kms(kms: Kms) -> Result<Self, TokenError> {
        let x = kms.public_key().await?;
        let signer = Self {
            kid: key_id(&x)?,
            x,
            svc: kms.service().to_owned(),
            env: None,
            key: Key::Kms(Box::new(kms), Mutex::default()),
        };
        // Not kept: `for_environment` comes after this.
        let Key::Kms(kms, _) = &signer.key else {
            unreachable!("made above")
        };
        let token = signer.sign_with(kms, Scope::Consumer).await?;
        signer
            .verify(&token, Scope::Consumer)
            .map_err(|_| TokenError::Sign)?;
        Ok(signer)
    }

    /// Names the environment in every token (`tokenEnvironment` in
    /// index.ts). Any other name than `staging` and `production` is left out.
    pub fn for_environment(mut self, name: &str) -> Self {
        self.env = matches!(name, "staging" | "production").then(|| name.to_owned());
        self
    }

    /// The service the key belongs to (`sub`).
    pub fn service(&self) -> &str {
        &self.svc
    }

    /// A token for one call.
    pub async fn token(&self, scope: Scope) -> Result<Zeroizing<String>, TokenError> {
        let Key::Kms(kms, made) = &self.key else {
            return self.sign(scope);
        };
        let mut made = made.lock().await;
        let last = made.tokens.get(&scope).cloned();
        let younger = |than: Duration| last.as_ref().filter(|(_, at)| at.elapsed() < than);
        if let Some((token, _)) = younger(REUSE) {
            return Ok(token.clone());
        }
        let result = if made.failed.is_some_and(|at| at.elapsed() < PAUSE) {
            Err(TokenError::Paused)
        } else {
            let at = Instant::now();
            let result = self.sign_with(kms, scope).await;
            made.failed = result.is_err().then(Instant::now);
            if let Ok(token) = &result {
                made.tokens.insert(scope, (token.clone(), at));
            }
            result
        };
        result.or_else(|e| younger(USABLE).map(|(t, _)| t.clone()).ok_or(e))
    }

    async fn sign_with(&self, kms: &Kms, scope: Scope) -> Result<Zeroizing<String>, TokenError> {
        let part = |v: serde_json::Result<Vec<u8>>| {
            v.map(|b| URL_SAFE_NO_PAD.encode(b))
                .map_err(|_| TokenError::Sign)
        };
        let unsigned = format!(
            "{}.{}",
            part(serde_json::to_vec(&self.header()))?,
            part(serde_json::to_vec(&self.claims(scope)))?
        );
        let signature = kms.sign(&unsigned).await?;
        Ok(Zeroizing::new(format!("{unsigned}.{signature}")))
    }

    /// Signs with a key this process holds.
    pub fn sign(&self, scope: Scope) -> Result<Zeroizing<String>, TokenError> {
        let Key::Local(key) = &self.key else {
            return Err(TokenError::Sign);
        };
        jsonwebtoken::encode(&self.header(), &self.claims(scope), key)
            .map(Zeroizing::new)
            .map_err(|_| TokenError::Sign)
    }

    fn header(&self) -> Header {
        let mut header = Header::new(Algorithm::EdDSA);
        header.kid = Some(self.kid.clone());
        header
    }

    fn claims(&self, scope: Scope) -> Claims {
        let iat = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        Claims {
            iss: ISSUER.into(),
            aud: scope.audience().into(),
            sub: self.svc.clone(),
            iat,
            exp: iat + TTL_S,
            jti: uuid::Uuid::new_v4().to_string(),
            scope: scope.as_str().into(),
            env: self.env.clone(),
        }
    }

    /// Checks a token against this key's public half, as ws-server would.
    pub fn verify(&self, token: &str, scope: Scope) -> Result<Claims, jsonwebtoken::errors::Error> {
        verify(&self.x, token, scope)
    }
}

/// The `kid` of a public key: its RFC 7638 thumbprint (`publicKeyId` in
/// `@repo/service-token`).
fn key_id(x: &str) -> Result<String, TokenError> {
    PublicJwk {
        common: CommonParameters::default(),
        algorithm: AlgorithmParameters::OctetKeyPair(OctetKeyPairParameters {
            key_type: OctetKeyPairType::OctetKeyPair,
            curve: EllipticCurve::Ed25519,
            x: x.to_owned(),
        }),
    }
    .thumbprint(ThumbprintHash::SHA256)
    .map_err(|_| TokenError::Sign)
}

/// Verifies `token` for `scope` with the public key `x` (tests, start check).
pub fn verify(x: &str, token: &str, scope: Scope) -> Result<Claims, jsonwebtoken::errors::Error> {
    let key = DecodingKey::from_ed_components(x)?;
    let mut v = Validation::new(Algorithm::EdDSA);
    v.set_issuer(&[ISSUER]);
    v.set_audience(&[scope.audience()]);
    v.set_required_spec_claims(&["exp", "iat", "sub", "iss", "aud"]);
    let claims = jsonwebtoken::decode::<Claims>(token, &key, &v)?.claims;
    if claims.scope != scope.as_str() {
        return Err(jsonwebtoken::errors::ErrorKind::InvalidToken.into());
    }
    Ok(claims)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RFC 8032 test 1: a public throwaway key pair, never a real one.
    const TEST_JWK: &str = r#"{"kty":"OKP","crv":"Ed25519","d":"nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A","x":"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo","kid":"test-kid","svc":"obs-auto-switcher"}"#;

    #[test]
    fn signs_the_service_token_format() {
        let s = Signer::from_jwk(TEST_JWK).unwrap();
        for scope in [Scope::Consumer, Scope::Bot, Scope::AutoSwitcher] {
            let t = s.sign(scope).unwrap();
            let h = jsonwebtoken::decode_header(t.as_str()).unwrap();
            assert_eq!(h.kid.as_deref(), Some("test-kid"));
            assert_eq!(h.typ.as_deref(), Some("JWT"));
            let c = s.verify(&t, scope).unwrap();
            assert_eq!((c.sub.as_str(), c.exp - c.iat), ("obs-auto-switcher", 60));
            assert_eq!(c.aud, scope.audience());
            assert_eq!(uuid::Uuid::parse_str(&c.jti).unwrap().get_version_num(), 4);
        }
        let t = s.sign(Scope::Bot).unwrap();
        assert!(s.verify(&t, Scope::Consumer).is_err(), "scope is checked");
        assert!(s.verify(&t, Scope::AutoSwitcher).is_err(), "audience too");
        assert_ne!(*s.sign(Scope::Bot).unwrap(), *t, "a new token per call");
    }

    #[test]
    fn names_staging_and_production_and_nothing_else() {
        let env_of = |name: &str| {
            let s = Signer::from_jwk(TEST_JWK).unwrap().for_environment(name);
            s.verify(&s.sign(Scope::Bot).unwrap(), Scope::Bot)
                .unwrap()
                .env
        };
        assert_eq!(env_of("staging").as_deref(), Some("staging"));
        assert_eq!(env_of("production").as_deref(), Some("production"));
        assert_eq!(env_of("development"), None);
        assert_eq!(env_of(""), None);
    }

    #[test]
    fn a_bad_or_mismatched_jwk_is_refused_without_echoing_it() {
        let wrong_x = TEST_JWK.replace("11qYAYKx", "21qYAYKx");
        assert!(matches!(
            Signer::from_jwk(&wrong_x),
            Err(TokenError::Mismatch)
        ));
        for bad in [
            "",
            "{}",
            &TEST_JWK.replace("OKP", "EC"),
            &TEST_JWK.replace("nWGx", "nW"),
        ] {
            let e = Signer::from_jwk(bad).unwrap_err().to_string();
            assert!(!e.contains("nWGx"), "{e}");
        }
        assert!(!format!("{:?}", Signer::from_jwk(TEST_JWK).unwrap()).contains("nWGx"));
    }

    const KEY: &str = "obs-auto-switcher.11111111-2222-4333-8444-555555555555";

    /// Infisical, as far as signing needs it, with RFC 8032's key.
    async fn infisical() -> wiremock::MockServer {
        use base64::engine::general_purpose::STANDARD;
        use wiremock::matchers::{header, method, path, path_regex};
        use wiremock::{Mock, Request, ResponseTemplate};
        let server = wiremock::MockServer::start().await;
        Mock::given(path("/api/v1/auth/universal-auth/login"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(
                    serde_json::json!({ "accessToken": "access", "expiresIn": 3600 }),
                ),
            )
            .mount(&server)
            .await;
        let jwk: Jwk = serde_json::from_str(TEST_JWK).unwrap();
        let mut spki = b"\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00".to_vec();
        spki.extend(URL_SAFE_NO_PAD.decode(&jwk.x).unwrap());
        Mock::given(method("GET"))
            .and(path_regex("/public-key$"))
            .and(header("authorization", "Bearer access"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(serde_json::json!({ "publicKey": STANDARD.encode(spki) })),
            )
            .mount(&server)
            .await;
        let mut der = PKCS8_ED25519_PREFIX.to_vec();
        der.extend(URL_SAFE_NO_PAD.decode(jwk.d.as_bytes()).unwrap());
        let key = EncodingKey::from_ed_der(&der);
        Mock::given(method("POST"))
            .and(path_regex("/sign$"))
            .and(header("authorization", "Bearer access"))
            .respond_with(move |req: &Request| {
                let body: serde_json::Value = req.body_json().unwrap();
                let data = STANDARD.decode(body["data"].as_str().unwrap()).unwrap();
                let sig = jsonwebtoken::crypto::sign(&data, &key, Algorithm::EdDSA).unwrap();
                let sig = STANDARD.encode(URL_SAFE_NO_PAD.decode(sig).unwrap());
                ResponseTemplate::new(200).set_body_json(serde_json::json!({ "signature": sig }))
            })
            .mount(&server)
            .await;
        server
    }

    fn kms(url: &str) -> Result<Kms, KmsError> {
        Kms::new(url, KEY, "client".into(), Zeroizing::new("hush".into()))
    }

    #[tokio::test]
    async fn a_key_in_kms_makes_the_same_token() {
        let server = infisical().await;
        let signer = Signer::from_kms(kms(&server.uri()).unwrap())
            .await
            .unwrap()
            .for_environment("staging");
        let token = signer.token(Scope::AutoSwitcher).await.unwrap();
        let c = signer.verify(&token, Scope::AutoSwitcher).unwrap();
        assert_eq!(c.sub, "obs-auto-switcher");
        assert_eq!(c.env.as_deref(), Some("staging"));
        // RFC 8037's thumbprint of this key.
        assert_eq!(
            jsonwebtoken::decode_header(token.as_str())
                .unwrap()
                .kid
                .as_deref(),
            Some("kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k")
        );
        let again = signer.token(Scope::AutoSwitcher).await.unwrap();
        assert_eq!(*token, *again, "used again");
        assert_ne!(*token, *signer.token(Scope::Bot).await.unwrap());
        assert!(!format!("{signer:?}").contains("hush"));
    }

    #[tokio::test]
    async fn without_infisical_the_last_token_works_until_it_is_too_old() {
        let server = infisical().await;
        let signer = Signer::from_kms(kms(&server.uri()).unwrap()).await.unwrap();
        let token = signer.token(Scope::Bot).await.unwrap();
        server.reset().await;
        let Key::Kms(_, made) = &signer.key else {
            unreachable!()
        };
        let age = async |s: u64| {
            let at = Instant::now().checked_sub(Duration::from_secs(s)).unwrap();
            made.lock().await.tokens.get_mut(&Scope::Bot).unwrap().1 = at;
        };
        age(40).await;
        assert_eq!(*signer.token(Scope::Bot).await.unwrap(), *token);
        age(55).await;
        assert!(matches!(
            signer.token(Scope::Bot).await,
            Err(TokenError::Paused)
        ));
        made.lock().await.failed = None;
        assert!(matches!(
            signer.token(Scope::Bot).await,
            Err(TokenError::Kms(KmsError::Refused("signing", 404)))
        ));
    }

    #[test]
    fn wrong_kms_settings_are_refused() {
        assert!(kms("https://infisical.example.org").is_ok());
        assert!(kms("http://infisical.example.org").is_err());
        assert!(kms("http://localhost.example.org").is_err());
        let secret = || Zeroizing::new("hush".to_owned());
        let url = "https://infisical.example.org";
        assert!(Kms::new(url, "no-dot", "c".into(), secret()).is_err());
        assert!(Kms::new(url, "a.../../x", "c".into(), secret()).is_err());
        assert!(Kms::new(url, KEY, String::new(), secret()).is_err());
    }
}
