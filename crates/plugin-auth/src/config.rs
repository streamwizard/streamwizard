// SPDX-License-Identifier: MIT
//! Settings of the exchange client. All environment reading is in
//! [`Config::from_env`]; everything else takes values, so tests never set
//! environment variables.

use std::fmt;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use crate::error::Error;

/// The rest-api base URL, e.g. `https://api.example`. No built-in default
/// (the home plugin's address is on hold): unset gives
/// [`Error::NotConfigured`].
pub const ENV_API_URL: &str = "SWL_API_URL";
/// `1` allows plain `http://` to a host that is not a literal loopback IP
/// (local container), with a warning.
pub const ENV_ALLOW_HTTP: &str = "SWL_PLUGIN_ALLOW_HTTP";
/// The cloud token file (plan §8).
pub const ENV_TOKEN_FILE: &str = "SWL_PLUGIN_TOKEN_FILE";

pub const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
pub const DEFAULT_TOTAL_TIMEOUT: Duration = Duration::from_secs(10);

/// Gets the client's warnings: fixed texts only. Part 2 connects it to the
/// core's log callback.
pub type WarnHook = Arc<dyn Fn(&'static str) + Send + Sync>;

pub(crate) const WARN_PLAIN_HTTP: &str = "plain http to the rest-api is allowed by \
     SWL_PLUGIN_ALLOW_HTTP=1: the plugin token and the session secret travel unencrypted";

/// Settings of a [`Client`](crate::Client). `Debug` never shows the URL (it
/// is not validated yet and could carry userinfo).
#[derive(Clone)]
pub struct Config {
    pub(crate) api_url: Option<String>,
    pub(crate) allow_http: bool,
    pub(crate) token_file: Option<PathBuf>,
    pub(crate) connect_timeout: Duration,
    pub(crate) total_timeout: Duration,
    pub(crate) warn: Option<WarnHook>,
}

impl Config {
    /// The settings from their values (no environment reading). Empty
    /// strings count as unset.
    pub fn new(api_url: Option<&str>, allow_http: bool, token_file: Option<&Path>) -> Self {
        Self {
            api_url: api_url.filter(|s| !s.is_empty()).map(str::to_owned),
            allow_http,
            token_file: token_file
                .filter(|p| !p.as_os_str().is_empty())
                .map(Path::to_path_buf),
            connect_timeout: DEFAULT_CONNECT_TIMEOUT,
            total_timeout: DEFAULT_TOTAL_TIMEOUT,
            warn: None,
        }
    }

    /// The settings from `SWL_API_URL`, `SWL_PLUGIN_ALLOW_HTTP` (exactly
    /// `1`) and `SWL_PLUGIN_TOKEN_FILE`. The only place that reads the
    /// environment. A URL that is not UTF-8 is kept in a lossy form, so it
    /// is refused as [`Error::BadUrl`] rather than taken as unset.
    pub fn from_env() -> Self {
        let api_url = std::env::var_os(ENV_API_URL).map(|v| v.to_string_lossy().into_owned());
        let allow_http = std::env::var_os(ENV_ALLOW_HTTP).is_some_and(|v| v == "1");
        let token_file = std::env::var_os(ENV_TOKEN_FILE).map(PathBuf::from);
        Self::new(api_url.as_deref(), allow_http, token_file.as_deref())
    }

    /// Connect and total timeouts (defaults 3 s and 10 s).
    pub fn with_timeouts(mut self, connect: Duration, total: Duration) -> Self {
        self.connect_timeout = connect;
        self.total_timeout = total;
        self
    }

    /// Where warnings go (default: nowhere).
    pub fn with_warn_hook(mut self, hook: WarnHook) -> Self {
        self.warn = Some(hook);
        self
    }

    pub fn token_file(&self) -> Option<&Path> {
        self.token_file.as_deref()
    }
}

impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Config")
            .field("api_url_set", &self.api_url.is_some())
            .field("allow_http", &self.allow_http)
            .field("token_file_set", &self.token_file.is_some())
            .field("connect_timeout", &self.connect_timeout)
            .field("total_timeout", &self.total_timeout)
            .field("warn_hook", &self.warn.is_some())
            .finish()
    }
}

/// A checked base URL: `scheme://authority[/path]`, no trailing `/`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BaseUrl {
    pub(crate) prefix: String,
    pub(crate) plain_http: bool,
    /// Plain http to a host that is not a literal loopback IP (only with
    /// the allow flag).
    pub(crate) needs_warning: bool,
}

const MAX_URL_LEN: usize = 2048;

/// Checks the base URL: `http(s)://host[:port][/path]`, printable ASCII,
/// no userinfo, query or fragment. Plain http only to 127.0.0.0/8 or
/// `[::1]`, or with `allow_http`.
pub(crate) fn parse_base_url(url: &str, allow_http: bool) -> Result<BaseUrl, Error> {
    if url.is_empty()
        || url.len() > MAX_URL_LEN
        || !url.bytes().all(|b| b.is_ascii_graphic())
        || url.contains(['?', '#'])
    {
        return Err(Error::BadUrl);
    }
    let (scheme, rest) = url.split_once("://").ok_or(Error::BadUrl)?;
    let plain_http = if scheme.eq_ignore_ascii_case("https") {
        false
    } else if scheme.eq_ignore_ascii_case("http") {
        true
    } else {
        return Err(Error::BadUrl);
    };
    let (authority, path) = match rest.find('/') {
        Some(i) => rest.split_at(i),
        None => (rest, ""),
    };
    if authority.contains('@') {
        return Err(Error::BadUrl);
    }
    let host = split_host(authority).ok_or(Error::BadUrl)?;
    let path = path.trim_end_matches('/');
    let scheme = if plain_http { "http" } else { "https" };
    let prefix = format!("{scheme}://{authority}{path}");
    // The same parser ureq uses must accept it, with a route appended.
    if format!("{prefix}/api").parse::<ureq::http::Uri>().is_err() {
        return Err(Error::BadUrl);
    }
    let loopback = is_loopback_literal(host);
    if plain_http && !loopback && !allow_http {
        return Err(Error::InsecureUrl);
    }
    Ok(BaseUrl {
        prefix,
        plain_http,
        needs_warning: plain_http && !loopback,
    })
}

/// The host of `host[:port]` or `[v6][:port]`; `None` for an empty or odd
/// host or a bad port. A name or IPv4 address is letters, digits, `.`, `-`
/// and `_`; a bracketed host must be an IPv6 address.
fn split_host(authority: &str) -> Option<&str> {
    let (host, port) = if let Some(rest) = authority.strip_prefix('[') {
        let (h, after) = rest.split_once(']')?;
        h.parse::<Ipv6Addr>().ok()?;
        let port = match after {
            "" => None,
            p => Some(p.strip_prefix(':')?),
        };
        (h, port)
    } else {
        let (h, port) = match authority.split_once(':') {
            Some((h, p)) => (h, Some(p)),
            None => (authority, None),
        };
        let name_ok = !h.is_empty()
            && h.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'));
        if !name_ok {
            return None;
        }
        (h, port)
    };
    if let Some(p) = port {
        if p.is_empty() || p.len() > 5 || !p.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        if !(1..=65535).contains(&p.parse::<u32>().ok()?) {
            return None;
        }
    }
    Some(host)
}

/// 127.0.0.0/8 or `::1` written as a literal (not a name like `localhost`,
/// which a resolver could send elsewhere).
fn is_loopback_literal(host: &str) -> bool {
    host.parse::<Ipv4Addr>().is_ok_and(|a| a.is_loopback())
        || host
            .parse::<Ipv6Addr>()
            .is_ok_and(|a| a == Ipv6Addr::LOCALHOST)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(url: &str, allow: bool) -> BaseUrl {
        parse_base_url(url, allow).unwrap_or_else(|e| panic!("{url}: {e:?}"))
    }

    #[test]
    fn accepts_good_urls() {
        let b = ok("https://api.example", false);
        assert_eq!(
            (b.prefix.as_str(), b.plain_http),
            ("https://api.example", false)
        );
        assert_eq!(
            ok("HTTPS://api.example/", false).prefix,
            "https://api.example"
        );
        assert_eq!(
            ok("https://api.example:8443/rest/v1//", false).prefix,
            "https://api.example:8443/rest/v1"
        );
        assert_eq!(
            ok("https://[2001:db8::1]:443", false).prefix,
            "https://[2001:db8::1]:443"
        );
        for url in [
            "http://127.0.0.1",
            "http://127.0.0.1:7100",
            "http://127.1.2.3:80/x",
            "http://[::1]:7100",
            "http://[::1]",
        ] {
            let b = ok(url, false);
            assert!(b.plain_http && !b.needs_warning, "{url}");
        }
    }

    #[test]
    fn plain_http_needs_loopback_or_the_flag() {
        for url in [
            "http://192.0.2.1",
            "http://192.0.2.1:7100/api",
            "http://localhost:7100",
            "http://[::ffff:127.0.0.1]",
            "http://[2001:db8::1]",
            "http://127.0.0.1.example",
            "http://0.0.0.0",
        ] {
            assert_eq!(parse_base_url(url, false), Err(Error::InsecureUrl), "{url}");
            let b = ok(url, true);
            assert!(b.plain_http && b.needs_warning, "{url}");
        }
    }

    #[test]
    fn refuses_bad_urls() {
        for url in [
            "",
            "api.example",
            "ftp://api.example",
            "https://",
            "https:///path",
            "https://user:pw@api.example",
            "https://user@api.example",
            "https://api.example/?q=1",
            "https://api.example?q=1",
            "https://api.example/#frag",
            "https://api.example/a b",
            "https://api.example/\n",
            "https://api.exämple",
            "https://api.example:",
            "https://api.example:0",
            "https://api.example:65536",
            "https://api.example:+1",
            "https://api.example:80:80",
            "https://[::1",
            "https://[::1]x",
            "https://[]:80",
            "https://::1",
        ] {
            assert_eq!(parse_base_url(url, true), Err(Error::BadUrl), "{url:?}");
        }
    }

    #[test]
    fn config_debug_hides_the_url() {
        let c = Config::new(
            Some("https://user:hunter2@api.example"),
            false,
            Some(Path::new("/run/secret/x")),
        );
        let d = format!("{c:?}");
        assert!(!d.contains("hunter2") && !d.contains("api.example"), "{d}");
        assert_eq!(c.connect_timeout, DEFAULT_CONNECT_TIMEOUT);
        assert_eq!(c.total_timeout, DEFAULT_TOTAL_TIMEOUT);
        assert_eq!(
            (
                DEFAULT_CONNECT_TIMEOUT.as_secs(),
                DEFAULT_TOTAL_TIMEOUT.as_secs()
            ),
            (3, 10)
        );
        // Empty values count as unset.
        let c = Config::new(Some(""), false, Some(Path::new("")));
        assert!(c.api_url.is_none() && c.token_file.is_none());
    }
}
