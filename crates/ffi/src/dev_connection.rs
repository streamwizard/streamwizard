// SPDX-License-Identifier: MIT
//! The OBS plugin's dev connection file (`dev-connection.json` in the
//! plugin's config dir, written by `scripts/obs-plugin/plugin-test-stack.sh
//! session`; architecture §11.2, local only):
//!
//! ```json
//! {"ingest": "127.0.0.1:7001", "session_id": "<16 hex>", "secret": "<base64url>",
//!  "latency_ms": 300}
//! ```
//!
//! A flat JSON object of strings and non-negative integers; other fields
//! are ignored. `latency_ms` (optional, 100..=2000, SWIRL-133) is the
//! connection's latency budget: the harness writes the same value into the
//! ingest's dev sessions file, so both ends use one budget. The real
//! credential exchange (SWIRL-146) will carry it the same way. Parsed here
//! (no JSON dependency in the core) into zeroizing memory. Errors never
//! carry any part of the file.

use zeroize::Zeroizing;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DevConnectionError {
    Json,
    Missing(&'static str),
    Ingest,
    SessionId,
    Secret,
    Latency,
}

impl DevConnectionError {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Json => "not a flat JSON object of strings and integers",
            Self::Missing("ingest") => "no \"ingest\"",
            Self::Missing("session_id") => "no \"session_id\"",
            Self::Missing(_) => "no \"secret\"",
            Self::Ingest => "\"ingest\" must be HOST:PORT",
            Self::SessionId => "\"session_id\" must be 16 lowercase hex characters, not all zero",
            Self::Secret => "\"secret\" must be 32 bytes as base64url without padding",
            Self::Latency => "\"latency_ms\" must be 100..=2000",
        }
    }
}

pub(crate) struct DevConnection {
    pub host: String,
    pub port: u16,
    pub session_id: u64,
    pub secret: Zeroizing<[u8; 32]>,
    /// The connection's latency budget, if the file states one.
    pub latency_ms: Option<u32>,
    /// Fault injection (tests only, SWIRL-130): `"fault_fail_after_ms"`,
    /// decimal. Builds without the feature ignore the field like any other.
    #[cfg(any(test, feature = "fault-injection"))]
    pub fault_fail_after_ms: Option<u64>,
}

pub(crate) fn parse(text: &str) -> Result<DevConnection, DevConnectionError> {
    let fields = flat_object(text).ok_or(DevConnectionError::Json)?;
    let get = |name: &'static str| {
        fields
            .iter()
            .find(|(k, _)| k.as_str() == name)
            .map(|(_, v)| v)
            .ok_or(DevConnectionError::Missing(name))
    };
    let ingest = get("ingest")?;
    let (host, port) = ingest.rsplit_once(':').ok_or(DevConnectionError::Ingest)?;
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let port: u16 = port.parse().map_err(|_| DevConnectionError::Ingest)?;
    if host.is_empty() || port == 0 {
        return Err(DevConnectionError::Ingest);
    }
    let sid = get("session_id")?;
    let session_id = (sid.len() == 16
        && sid.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
    .then(|| u64::from_str_radix(sid, 16).ok())
    .flatten()
    .filter(|&v| v != 0)
    .ok_or(DevConnectionError::SessionId)?;
    let secret = decode_secret(get("secret")?).ok_or(DevConnectionError::Secret)?;
    let latency_ms = match get("latency_ms") {
        Err(_) => None,
        Ok(v) => Some(
            v.parse::<u32>()
                .ok()
                .filter(|ms| (100..=2000).contains(ms))
                .ok_or(DevConnectionError::Latency)?,
        ),
    };
    Ok(DevConnection {
        host: host.to_owned(),
        port,
        session_id,
        secret,
        latency_ms,
        #[cfg(any(test, feature = "fault-injection"))]
        fault_fail_after_ms: get("fault_fail_after_ms").ok().and_then(|v| v.parse().ok()),
    })
}

/// base64url without padding, exactly 32 bytes (43 characters).
fn decode_secret(s: &str) -> Option<Zeroizing<[u8; 32]>> {
    if s.len() != 43 {
        return None;
    }
    let mut out = Zeroizing::new([0u8; 32]);
    let mut acc: u32 = 0;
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
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out[n] = (acc >> bits) as u8;
            n += 1;
            acc &= (1 << bits) - 1;
        }
    }
    // 43 × 6 = 258 bits: 32 bytes and 2 bits that must be zero.
    (n == 32 && acc == 0).then_some(out)
}

/// `{"k": "v", "n": 123, ...}` with string or non-negative integer values
/// (an integer is kept as its digits). Keys and values are kept in
/// zeroizing strings.
fn flat_object(text: &str) -> Option<Vec<(Zeroizing<String>, Zeroizing<String>)>> {
    let mut p = Parser {
        s: text.as_bytes(),
        i: 0,
    };
    let mut out = Vec::new();
    p.ws();
    p.eat(b'{')?;
    p.ws();
    if p.peek() == Some(b'}') {
        p.i += 1;
    } else {
        loop {
            p.ws();
            let k = p.string()?;
            p.ws();
            p.eat(b':')?;
            p.ws();
            let v = if p.peek().is_some_and(|c| c.is_ascii_digit()) {
                p.digits()?
            } else {
                p.string()?
            };
            out.push((k, v));
            p.ws();
            match p.next()? {
                b',' => continue,
                b'}' => break,
                _ => return None,
            }
        }
    }
    p.ws();
    (p.i == p.s.len()).then_some(out)
}

struct Parser<'a> {
    s: &'a [u8],
    i: usize,
}

impl Parser<'_> {
    fn peek(&self) -> Option<u8> {
        self.s.get(self.i).copied()
    }

    fn next(&mut self) -> Option<u8> {
        let c = self.peek()?;
        self.i += 1;
        Some(c)
    }

    fn eat(&mut self, c: u8) -> Option<()> {
        (self.next()? == c).then_some(())
    }

    fn ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            self.i += 1;
        }
    }

    /// A JSON integer without sign, fraction or exponent, at most 19
    /// digits.
    fn digits(&mut self) -> Option<Zeroizing<String>> {
        let mut out = Zeroizing::new(String::new());
        while let Some(c) = self.peek().filter(u8::is_ascii_digit) {
            out.push(char::from(c));
            self.i += 1;
        }
        let leading_zero = out.len() > 1 && out.starts_with('0');
        (!out.is_empty() && out.len() <= 19 && !leading_zero).then_some(out)
    }

    fn string(&mut self) -> Option<Zeroizing<String>> {
        self.eat(b'"')?;
        let mut out = Zeroizing::new(String::new());
        loop {
            match self.next()? {
                b'"' => return Some(out),
                b'\\' => {
                    let c = match self.next()? {
                        b'"' => '"',
                        b'\\' => '\\',
                        b'/' => '/',
                        b'n' => '\n',
                        b't' => '\t',
                        b'r' => '\r',
                        _ => return None,
                    };
                    out.push(c);
                }
                c if c < 0x20 => return None,
                c if c.is_ascii() => out.push(char::from(c)),
                // Non-ASCII: none of our fields have any.
                _ => return None,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

    #[test]
    fn parses_the_harness_file() {
        let text = format!(
            "{{\n  \"ingest\": \"127.0.0.1:7001\",\n  \"session_id\": \"00000000000000a1\",\n  \"secret\": \"{SECRET}\",\n  \"note\": \"x\"\n}}\n"
        );
        let c = parse(&text).unwrap();
        assert_eq!(
            (c.host.as_str(), c.port, c.session_id),
            ("127.0.0.1", 7001, 0xa1)
        );
        let want: Vec<u8> = (0..32).collect();
        assert_eq!(&c.secret[..], &want[..]);
        assert_eq!(c.latency_ms, None);
        let c = parse(&text.replace("127.0.0.1:7001", "[::1]:7001")).unwrap();
        assert_eq!(c.host, "::1");
        assert_eq!(c.fault_fail_after_ms, None);
        // The harness writes latency_ms as a JSON number; a string works too.
        let c = parse(&text.replace("\"note\": \"x\"", "\"latency_ms\": 150")).unwrap();
        assert_eq!(c.latency_ms, Some(150));
        let c = parse(&text.replace("\"note\": \"x\"", "\"latency_ms\": \"2000\"")).unwrap();
        assert_eq!(c.latency_ms, Some(2000));
        let c =
            parse(&text.replace("\"note\"", "\"fault_fail_after_ms\": \"250\", \"x\"")).unwrap();
        assert_eq!(c.fault_fail_after_ms, Some(250));
    }

    #[test]
    fn rejects_bad_files() {
        let ok =
            format!(r#"{{"ingest":"h:1","session_id":"00000000000000a1","secret":"{SECRET}"}}"#);
        assert!(parse(&ok).is_ok());
        for (text, want) in [
            ("".to_owned(), DevConnectionError::Json),
            ("[]".to_owned(), DevConnectionError::Json),
            (ok.replace('}', "} x"), DevConnectionError::Json),
            // A number is read as its digits: not HOST:PORT.
            (ok.replace("\"h:1\"", "7001"), DevConnectionError::Ingest),
            (ok.replace("h:1", "h"), DevConnectionError::Ingest),
            (ok.replace("h:1", "h:0"), DevConnectionError::Ingest),
            (ok.replace("h:1", ":1"), DevConnectionError::Ingest),
            (
                ok.replace("00000000000000a1", "0000000000000000"),
                DevConnectionError::SessionId,
            ),
            (
                ok.replace("00000000000000a1", "00000000000000A1"),
                DevConnectionError::SessionId,
            ),
            (ok.replace(SECRET, "c2VjcmV0"), DevConnectionError::Secret),
            (
                ok.replace(SECRET, &SECRET.replace('A', "+")),
                DevConnectionError::Secret,
            ),
            (
                ok.replace("\"secret\"", "\"other\""),
                DevConnectionError::Missing("secret"),
            ),
            (
                ok.replace('}', ",\"latency_ms\":99}"),
                DevConnectionError::Latency,
            ),
            (
                ok.replace('}', ",\"latency_ms\":2001}"),
                DevConnectionError::Latency,
            ),
            (
                ok.replace('}', ",\"latency_ms\":\"fast\"}"),
                DevConnectionError::Latency,
            ),
            (
                ok.replace('}', ",\"latency_ms\":-300}"),
                DevConnectionError::Json,
            ),
            (
                ok.replace('}', ",\"latency_ms\":300.5}"),
                DevConnectionError::Json,
            ),
            (
                ok.replace('}', ",\"latency_ms\":0300}"),
                DevConnectionError::Json,
            ),
        ] {
            assert_eq!(parse(&text).err(), Some(want), "{text}");
            assert!(!want.as_str().contains(SECRET));
        }
        // The last 2 bits of 43 characters must be zero.
        assert!(decode_secret(&format!("{}B", &SECRET[..42])).is_none());
    }
}
