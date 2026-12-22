//! What the ingest sends a peer only when its build has it (architecture
//! §4.10, SWIRL-327): a new packet kind, trailing field or enum value that
//! an older peer would drop or reject. A peer's build is the phone's
//! `LINK_HELLO` `client_version` (the first of the session) or the
//! plugin's `client_build` from the plugin session lookup; unknown counts
//! as [`UNKNOWN_BUILD`], the oldest.

use protocol::ClientVersion;

// Each new gated addition bumps `[workspace.package] version` (and the
// app's `versionName` if the app changes) in the same commit, and its
// constant gets that bumped version, never an older one (§4.10).

/// A build that is not known (no hello yet, no or an unreadable
/// `client_build`).
pub const UNKNOWN_BUILD: ClientVersion = build(0, 0, 0);

/// Phone: `FEEDBACK`'s `fec_parity_pct` (SWIRL-281). Below it the ingest
/// never turns FEC on, so `FEEDBACK` keeps the v1 layout.
pub const FEC_FEEDBACK_FIELD: ClientVersion = build(0, 1, 0);

/// Phone: `FEEDBACK`'s `latency_ms`, the current delay budget with
/// auto-grow on (SWIRL-391). Below it `FEEDBACK` keeps the layout without it.
pub const LATENCY_FEEDBACK_FIELD: ClientVersion = build(0, 1, 1);

/// Plugin: `FEED_STATE` states 4..=6 (`Degraded`, `Down`, `Recovering`,
/// SWIRL-40). Below it they go out as `Live`.
pub const FEED_STATE_OUTAGE: ClientVersion = build(0, 1, 0);

const fn build(major: u16, minor: u16, patch: u16) -> ClientVersion {
    ClientVersion {
        major,
        minor,
        patch,
    }
}

/// `"x.y.z"` (decimal, each part a `u16`), else `None`.
pub fn parse_build(s: &str) -> Option<ClientVersion> {
    let mut parts = s.split('.').map(|p| {
        // `u16::from_str` takes a leading `+`; a build number does not.
        p.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| p.parse::<u16>().ok())
            .flatten()
    });
    let v = build(parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(v)
}

/// This ingest's own build: what the dev plugin sessions, which the ingest
/// makes itself, count as.
pub fn own_build() -> ClientVersion {
    parse_build(env!("CARGO_PKG_VERSION")).expect("the crate version is x.y.z")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_x_y_z() {
        assert_eq!(parse_build("0.1.0"), Some(build(0, 1, 0)));
        assert_eq!(parse_build("12.3.65535"), Some(build(12, 3, 65535)));
        for bad in [
            "",
            "0.1",
            "0.1.0.0",
            "0.1.x",
            "v0.1.0",
            "0.1.0-rc1",
            "+0.1.0",
            "0..1",
            "0.1.65536",
            " 0.1.0",
        ] {
            assert_eq!(parse_build(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn builds_order_by_major_minor_patch() {
        assert!(build(0, 0, 1) < FEC_FEEDBACK_FIELD);
        assert!(build(0, 1, 0) >= FEC_FEEDBACK_FIELD);
        assert!(build(0, 0, 65535) < build(0, 1, 0));
        assert!(build(0, 65535, 0) < build(1, 0, 0));
        assert!(UNKNOWN_BUILD < FEED_STATE_OUTAGE);
        assert!(own_build() >= FEC_FEEDBACK_FIELD.max(FEED_STATE_OUTAGE));
        assert!(own_build() >= LATENCY_FEEDBACK_FIELD);
    }
}
