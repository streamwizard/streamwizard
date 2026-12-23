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

use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub const ISSUER: &str = "streamwizard-service-token";
pub const TTL_S: u64 = 60;

/// What one token may be used for (`SERVICE_SCOPES`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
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

/// Holds the key; `Debug` shows only the kid.
pub struct Signer {
    key: EncodingKey,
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
            key: EncodingKey::from_ed_der(&der),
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

    pub fn sign(&self, scope: Scope) -> Result<Zeroizing<String>, TokenError> {
        let iat = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let claims = Claims {
            iss: ISSUER.into(),
            aud: scope.audience().into(),
            sub: self.svc.clone(),
            iat,
            exp: iat + TTL_S,
            jti: uuid::Uuid::new_v4().to_string(),
            scope: scope.as_str().into(),
            env: self.env.clone(),
        };
        let mut header = Header::new(Algorithm::EdDSA);
        header.kid = Some(self.kid.clone());
        jsonwebtoken::encode(&header, &claims, &self.key)
            .map(Zeroizing::new)
            .map_err(|_| TokenError::Sign)
    }

    /// Checks a token against this key's public half, as ws-server would.
    pub fn verify(&self, token: &str, scope: Scope) -> Result<Claims, jsonwebtoken::errors::Error> {
        verify(&self.x, token, scope)
    }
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
}
