// SPDX-License-Identifier: MIT
//! The rest-api's answers (architecture §11.2, encodings as §4.2), parsed
//! from the zeroizing body and checked. The secret is borrowed from the
//! body and decoded straight into a zeroizing array: no plain `String` copy
//! of it exists. Errors name the field, never its value.

use std::fmt;
use std::time::Duration;

use serde::Deserialize;
use zeroize::Zeroizing;

use crate::error::Error;

/// At most this many ingest endpoints in one answer.
pub(crate) const MAX_INGEST_ENDPOINTS: usize = 8;
const MAX_HOST_LEN: usize = 253;
const MAX_ID_LEN: usize = 128;
const MAX_NAME_LEN: usize = 256;
const MAX_EXPIRES_AT_LEN: usize = 64;
/// A session lives at most 24 h (§4.3, "Session renewal").
const MAX_EXPIRES_IN_S: u64 = 86_400;

/// A plugin session from `POST /api/obs-plugin/sessions`. The secret is
/// only reachable through [`Session::secret`]; `Debug` never prints it.
pub struct Session {
    /// The 64-bit wire id.
    pub session_id: u64,
    secret: Zeroizing<[u8; 32]>,
    pub protocol_version: u32,
    /// At least one, at most 8.
    pub ingest: Vec<IngestEndpoint>,
    /// RFC 3339, as the rest-api wrote it (not parsed here).
    pub expires_at: String,
    /// Time until `expires_at`, for timing the renewal on a monotonic
    /// clock.
    pub expires_in: Duration,
    /// The connection's latency budget, 100..=2000.
    pub latency_ms: u32,
    pub instance: Instance,
    pub account: Account,
}

impl Session {
    /// The 32-byte session secret (HKDF input, §4.3).
    pub fn secret(&self) -> &[u8; 32] {
        &self.secret
    }
}

impl fmt::Debug for Session {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Session")
            .field("session_id", &format_args!("{:016x}", self.session_id))
            .field("secret", &format_args!("<redacted>"))
            .field("protocol_version", &self.protocol_version)
            .field("ingest", &self.ingest)
            .field("expires_at", &self.expires_at)
            .field("expires_in", &self.expires_in)
            .field("latency_ms", &self.latency_ms)
            .field("instance", &self.instance)
            .field("account", &self.account)
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IngestEndpoint {
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Instance {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account {
    pub display_name: String,
}

/// One feed of `GET /api/obs-plugin/feeds` (SWIRL-229). The id is what the
/// plugin subscribes with in place of an output key, so it keeps the
/// output key rules: 1..=128 bytes of 0x21..=0x7E. Not a secret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Feed {
    pub id: String,
    pub name: String,
}

/// At most this many feeds in one answer.
pub const MAX_FEEDS: usize = 256;

/// The answer of `POST …/sessions/:id/renew`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Renewal {
    pub session_id: u64,
    pub expires_at: String,
    pub expires_in: Duration,
}

// Raw shapes. Every field is optional so a missing one gives a named
// error; unknown fields are ignored.

#[derive(Deserialize)]
struct RawSession<'a> {
    session_id: Option<String>,
    #[serde(borrow)]
    session_secret: Option<&'a str>,
    protocol_version: Option<u32>,
    ingest: Option<Vec<RawEndpoint>>,
    expires_at: Option<String>,
    expires_in: Option<u64>,
    latency_ms: Option<u32>,
    instance: Option<RawInstance>,
    account: Option<RawAccount>,
}

#[derive(Deserialize)]
struct RawEndpoint {
    host: Option<String>,
    port: Option<u16>,
}

#[derive(Deserialize)]
struct RawInstance {
    id: Option<String>,
    name: Option<String>,
}

#[derive(Deserialize)]
struct RawAccount {
    display_name: Option<String>,
}

#[derive(Deserialize)]
struct RawRenewal {
    session_id: Option<String>,
    expires_at: Option<String>,
    expires_in: Option<u64>,
}

#[derive(Deserialize)]
struct RawFeeds {
    feeds: Option<Vec<RawFeed>>,
}

#[derive(Deserialize)]
struct RawFeed {
    id: Option<String>,
    name: Option<String>,
}

fn json<'a, T: Deserialize<'a>>(body: &'a [u8]) -> Result<T, Error> {
    // serde_json's error text can quote the input: never kept.
    serde_json::from_slice(body).map_err(|_| Error::BadAnswer("json"))
}

fn need<T>(v: Option<T>, field: &'static str) -> Result<T, Error> {
    v.ok_or(Error::BadAnswer(field))
}

pub(crate) fn parse_session(body: &[u8]) -> Result<Session, Error> {
    let raw: RawSession<'_> = json(body)?;
    let session_id = parse_session_id(&need(raw.session_id, "session_id")?)
        .ok_or(Error::BadAnswer("session_id"))?;
    let secret = decode_secret(need(raw.session_secret, "session_secret")?)
        .ok_or(Error::BadAnswer("session_secret"))?;
    let protocol_version = need(raw.protocol_version, "protocol_version")?;
    let raw_ingest = need(raw.ingest, "ingest")?;
    if raw_ingest.is_empty() || raw_ingest.len() > MAX_INGEST_ENDPOINTS {
        return Err(Error::BadAnswer("ingest"));
    }
    let mut ingest = Vec::with_capacity(raw_ingest.len());
    for e in raw_ingest {
        let host = need(e.host, "ingest.host")?;
        if host.is_empty()
            || host.len() > MAX_HOST_LEN
            || !host.bytes().all(|b| b.is_ascii_graphic())
        {
            return Err(Error::BadAnswer("ingest.host"));
        }
        let port = need(e.port, "ingest.port")?;
        if port == 0 {
            return Err(Error::BadAnswer("ingest.port"));
        }
        ingest.push(IngestEndpoint { host, port });
    }
    let expires_at = check_expires_at(need(raw.expires_at, "expires_at")?)?;
    let expires_in = check_expires_in(need(raw.expires_in, "expires_in")?)?;
    let latency_ms = need(raw.latency_ms, "latency_ms")?;
    if !(100..=2000).contains(&latency_ms) {
        return Err(Error::BadAnswer("latency_ms"));
    }
    let instance = need(raw.instance, "instance")?;
    let id = need(instance.id, "instance.id")?;
    if id.is_empty() || id.len() > MAX_ID_LEN || !id.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(Error::BadAnswer("instance.id"));
    }
    let name = check_name(need(instance.name, "instance.name")?, "instance.name")?;
    let display_name = check_name(
        need(
            need(raw.account, "account")?.display_name,
            "account.display_name",
        )?,
        "account.display_name",
    )?;
    Ok(Session {
        session_id,
        secret,
        protocol_version,
        ingest,
        expires_at,
        expires_in,
        latency_ms,
        instance: Instance { id, name },
        account: Account { display_name },
    })
}

pub(crate) fn parse_renewal(body: &[u8], want_id: u64) -> Result<Renewal, Error> {
    let raw: RawRenewal = json(body)?;
    let session_id = parse_session_id(&need(raw.session_id, "session_id")?)
        .filter(|&id| id == want_id)
        .ok_or(Error::BadAnswer("session_id"))?;
    Ok(Renewal {
        session_id,
        expires_at: check_expires_at(need(raw.expires_at, "expires_at")?)?,
        expires_in: check_expires_in(need(raw.expires_in, "expires_in")?)?,
    })
}

pub(crate) fn parse_feeds(body: &[u8]) -> Result<Vec<Feed>, Error> {
    let raw: RawFeeds = json(body)?;
    let raw = need(raw.feeds, "feeds")?;
    if raw.len() > MAX_FEEDS {
        return Err(Error::BadAnswer("feeds"));
    }
    raw.into_iter()
        .map(|f| {
            let id = need(f.id, "feeds.id")?;
            if id.is_empty() || id.len() > MAX_ID_LEN || !id.bytes().all(|b| b.is_ascii_graphic()) {
                return Err(Error::BadAnswer("feeds.id"));
            }
            let name = check_name(need(f.name, "feeds.name")?, "feeds.name")?;
            Ok(Feed { id, name })
        })
        .collect()
}

/// 16 lowercase hex characters, not all zero.
fn parse_session_id(s: &str) -> Option<u64> {
    (s.len() == 16 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
        .then(|| u64::from_str_radix(s, 16).ok())
        .flatten()
        .filter(|&v| v != 0)
}

fn check_expires_at(s: String) -> Result<String, Error> {
    if s.is_empty() || s.len() > MAX_EXPIRES_AT_LEN || !s.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(Error::BadAnswer("expires_at"));
    }
    Ok(s)
}

fn check_expires_in(s: u64) -> Result<Duration, Error> {
    if !(1..=MAX_EXPIRES_IN_S).contains(&s) {
        return Err(Error::BadAnswer("expires_in"));
    }
    Ok(Duration::from_secs(s))
}

/// A display name: at most 256 characters, no control characters.
fn check_name(s: String, field: &'static str) -> Result<String, Error> {
    if s.chars().count() > MAX_NAME_LEN || s.chars().any(char::is_control) {
        return Err(Error::BadAnswer(field));
    }
    Ok(s)
}

/// base64url without padding, exactly 32 bytes (43 characters), decoded
/// straight into zeroizing memory. Same rules as the dev connection file
/// (`crates/ffi/src/dev_connection.rs`).
fn decode_secret(s: &str) -> Option<Zeroizing<[u8; 32]>> {
    if s.len() != 43 {
        return None;
    }
    let mut out = Zeroizing::new([0u8; 32]);
    let mut acc = Zeroizing::new(0u32);
    let mut bits = 0;
    let mut n = 0;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' => 62,
            b'_' => 63,
            _ => return None,
        };
        *acc = (*acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out[n] = (*acc >> bits) as u8;
            n += 1;
            *acc &= (1 << bits) - 1;
        }
    }
    // 43 × 6 = 258 bits: 32 bytes and 2 bits that must be zero.
    (n == 32 && *acc == 0).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

    #[test]
    fn decodes_the_secret() {
        let s = decode_secret(SECRET).unwrap();
        let want: Vec<u8> = (0..32).collect();
        assert_eq!(&s[..], &want[..]);
        assert!(decode_secret(&format!("{}B", &SECRET[..42])).is_none());
        assert!(decode_secret(&SECRET[..42]).is_none());
        assert!(decode_secret(&format!("{SECRET}A")).is_none());
        assert!(decode_secret(&SECRET.replace('A', "+")).is_none());
        assert!(decode_secret(&format!("{}=", &SECRET[..42])).is_none());
    }

    #[test]
    fn session_ids() {
        assert_eq!(parse_session_id("00000000000000a1"), Some(0xa1));
        assert_eq!(parse_session_id("ffffffffffffffff"), Some(u64::MAX));
        for bad in [
            "0000000000000000",
            "00000000000000A1",
            "a1",
            "000000000000000a1",
            "+000000000000a1",
        ] {
            assert_eq!(parse_session_id(bad), None, "{bad}");
        }
    }

    #[test]
    fn renewal_must_name_the_session() {
        let body = br#"{"session_id":"00000000000000a1","expires_at":"2026-11-27T10:00:00.000Z","expires_in":86400}"#;
        let r = parse_renewal(body, 0xa1).unwrap();
        assert_eq!(r.expires_in, Duration::from_secs(86_400));
        assert_eq!(
            parse_renewal(body, 0xa2).err(),
            Some(Error::BadAnswer("session_id"))
        );
    }
}
