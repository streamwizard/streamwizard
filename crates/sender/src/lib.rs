//! Phone side of the StreamWizard Live protocol (architecture §4.5).
//!
//! - [`uplink`]: the sans-IO core: frames in, sealed datagrams out, and the
//!   ingest's `ACK`/`NACK`/`PROBE`/`FEEDBACK` back in.
//! - [`Sender`]: a blocking driver around it: one sender thread that owns
//!   the protocol state and the UDP socket, plus a receive thread. This is
//!   what the Android app runs through `crates/phone-ffi` (JNI) and what the
//!   ingest's fake phone runs in tests.
//! - [`pacer`]: the token bucket that spreads `DATA` out instead of sending
//!   each frame in one burst (SWIRL-135).
//! - [`clock`]: the capture clock (CLOCK_BOOTTIME on Android).
//! - [`recovery`]: when to ask rest-api for a new session because the
//!   ingest stopped answering (sans-IO; the caller does the request).
//! - [`renewal`]: when to renew the session at rest-api so a stream runs
//!   past its 24 h session lifetime (sans-IO; the caller does the request).
//! - [`bitrate`]: the phone's part of bitrate control: ingest targets in,
//!   clamped, and the local fallback when the return path goes quiet
//!   (sans-IO; the [`Sender`] drives it).
//! - [`links`]: several links in one session: per-link numbers and the
//!   scheduler that routes each packet (SWIRL-201; manual link shares,
//!   SWIRL-212; the automatic split and per-link limits, SWIRL-37).
//! - [`flight`]: per-link originals in flight and delivered rate, from the
//!   ingest's `ACK`s (SWIRL-36).
//! - [`frame_trace`]: the optional per-frame timing trace of the
//!   [`Sender`] (SWIRL-194).
//! - [`power`]: test switches for power measurements (SWIRL-476).
//!
//! No tokio, HTTP client or libsrt, so it builds for Android with
//! cargo-ndk and stays small.

pub mod bitrate;
pub mod clock;
mod driver;
pub mod flight;
pub mod frame_trace;
pub mod links;
pub mod pacer;
pub mod power;
pub mod recovery;
pub mod renewal;
pub mod uplink;

pub use bitrate::{
    BitrateControl, BitrateLimits, BitrateSource, RateMeter, encoder_kbps, encoder_share_moved,
};
pub use driver::{
    AddLinkError, Callbacks, DatagramInfo, FailReason, LinkConfig, NetTest, NoCallbacks, Outcome,
    RecvFilter, SendError, SendFilter, Sender, SenderConfig, SocketFull, SocketSetup, StartError,
    State, Stats,
};
pub use frame_trace::FrameTraceConfig;
pub use links::{
    Auto, Failover, LimitState, LinkSet, LinkStats, LinkView, MAX_LINKS, MAX_SHARE, PacketClass,
    Scheduler, Shares, WhenAlone,
};
pub use pacer::{Pacer, PacingConfig};
pub use power::PowerConfig;
pub use protocol::{FrameType, LinkKind, ReliabilityConfig, SESSION_SECRET_LEN};
pub use recovery::{Recovery, RecoveryConfig};
pub use renewal::{RenewTicket, Renewal, RenewalConfig};
pub use uplink::{
    DropReason, DroppedFrame, FrameMark, Incoming, LinkError, Outgoing, RxInfo, StallConfig,
    Uplink, UplinkError, UplinkStats,
};

/// Parses a session id in its JSON form (§4.2): exactly 16 lowercase hex
/// characters, not all zero.
pub fn parse_session_id(s: &str) -> Option<u64> {
    let ok = s.len() == 16 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if !ok {
        return None;
    }
    u64::from_str_radix(s, 16).ok().filter(|&v| v != 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_id_parsing() {
        assert_eq!(
            parse_session_id("1122334455667788"),
            Some(0x1122_3344_5566_7788)
        );
        assert_eq!(parse_session_id("00000000000000ff"), Some(0xff));
        assert_eq!(parse_session_id("0000000000000000"), None);
        assert_eq!(parse_session_id("112233445566778"), None);
        assert_eq!(parse_session_id("11223344556677889"), None);
        assert_eq!(parse_session_id("112233445566778A"), None);
        assert_eq!(parse_session_id("+122334455667788"), None);
        assert_eq!(parse_session_id(""), None);
    }

    #[test]
    fn stats_layout() {
        let names = Stats::FIELDS;
        assert_eq!(names.len(), Stats::LEN);
        assert_eq!(names[0], "state");
        assert_eq!(names[1], "fail_reason");
        let mut sorted = names.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), names.len(), "unique names");
        let s = Stats {
            state: State::Connected,
            fail_reason: FailReason::NoAnswer,
            frames_sent: 7,
            rebinds: 9,
            ..Stats::default()
        };
        let a = s.to_array();
        assert_eq!(a[0], 1);
        assert_eq!(a[1], 1);
        let at = |n: &str| names.iter().position(|&x| x == n).unwrap();
        assert_eq!(a[at("frames_sent")], 7);
        assert_eq!(a[at("rebinds")], 9);
    }
}
