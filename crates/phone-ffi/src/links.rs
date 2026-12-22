//! The JNI-free part of the link calls (SWIRL-35): one stream over several
//! networks at once (Wi-Fi and cellular), each a link of the sender
//! ([`sender::Sender::add_link`]).
//!
//! # Binding a socket to a network
//!
//! Kotlin passes `android.net.Network.getNetworkHandle()` (a `long`) per
//! link. Every socket of the link (the first one and the ones after each
//! rebind) is bound to that network by the link's [`SocketSetup`] with the
//! NDK's `android_setsocknetwork(net_handle_t, int fd)` from
//! `<android/multinetwork.h>` (libandroid, API 23+; the equivalent of
//! `Network.bindSocket`). The handle lives in a [`NetBinding`] the setup
//! reads, so moving a link to a new `Network` object of the same transport
//! is "store the new handle, rebind the link". Handle 0
//! (`NETWORK_UNSPECIFIED`) leaves the socket unbound: it follows the
//! default network, as before SWIRL-35. Off Android the binding is a no-op
//! (host tests).

use std::collections::BTreeMap;
use std::io;
use std::net::{SocketAddr, ToSocketAddrs, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use jni::sys::{jint, jlong};
use protocol::LinkKind;
use sender::{LinkConfig, LinkStats, SocketSetup};

/// `nativeAddLink` results (the README lists them for Kotlin).
pub const ADD_OK: jint = 0;
pub const ADD_EXISTS: jint = 1;
pub const ADD_TOO_MANY: jint = 2;
/// Binding the socket (or `android_setsocknetwork`) failed, e.g. the
/// network is gone already.
pub const ADD_SOCKET: jint = 3;
/// The sender has stopped, or the handle is unknown.
pub const ADD_STOPPED: jint = 4;
/// The link's own ingest host did not resolve.
pub const ADD_RESOLVE: jint = 5;
pub const ADD_SPAWN: jint = 6;
/// The socket setup was refused with EPERM: a VPN covers the app and does
/// not allow bypassing it, so no socket can be bound to another network
/// (SWIRL-210).
pub const ADD_VPN_BLOCKED: jint = 7;

/// A link's network handle (`Network.getNetworkHandle()`, 0 = none),
/// shared with its [`SocketSetup`].
pub type NetBinding = Arc<AtomicU64>;

/// Wrong link arguments from Kotlin (an `IllegalArgumentException`). The
/// messages never contain a host or address.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkArgError {
    LinkId(jint),
    Kind(jint),
    Port(jint),
    Resolve,
}

impl std::fmt::Display for LinkArgError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            LinkArgError::LinkId(id) => write!(f, "link id {id} is outside 0..=255"),
            LinkArgError::Kind(k) => write!(f, "unknown link kind {k}"),
            LinkArgError::Port(p) => write!(f, "link port {p} is outside 1..=65535"),
            LinkArgError::Resolve => write!(f, "cannot resolve the link's ingest host"),
        }
    }
}

/// The link id from Kotlin (`0..=255`).
pub fn link_id(value: jint) -> Result<u8, LinkArgError> {
    u8::try_from(value).map_err(|_| LinkArgError::LinkId(value))
}

/// The `nativeSetLinkShares` arguments (SWIRL-212): one share per link id,
/// ids `0..=255` without repeats, shares `0..=`[`sender::MAX_SHARE`].
/// `None` for arrays of different lengths or any value out of range;
/// empty arrays are `Some(empty)` (back to the automatic split).
pub fn link_shares(ids: &[jint], shares: &[jint]) -> Option<Vec<(u8, u8)>> {
    if ids.len() != shares.len() {
        return None;
    }
    let mut out: Vec<(u8, u8)> = Vec::with_capacity(ids.len());
    for (&id, &share) in ids.iter().zip(shares) {
        let id = u8::try_from(id).ok()?;
        let share = u8::try_from(share)
            .ok()
            .filter(|&s| s <= sender::MAX_SHARE)?;
        if out.iter().any(|&(i, _)| i == id) {
            return None;
        }
        out.push((id, share));
    }
    Some(out)
}

/// The `nativeSetLinkLimits` arguments (SWIRL-37): one limit per link id,
/// ids `0..=255` without repeats, limits `0..=100` %, and the
/// [`sender::WhenAlone`] code (0 use fully, 1 keep the limit). `None` for
/// arrays of different lengths or any value out of range; empty arrays are
/// `Some` (no limits).
pub fn link_limits(
    ids: &[jint],
    limits: &[jint],
    when_alone: jint,
) -> Option<(Vec<(u8, u8)>, sender::WhenAlone)> {
    let when = u8::try_from(when_alone)
        .ok()
        .and_then(sender::WhenAlone::from_code)?;
    if ids.len() != limits.len() {
        return None;
    }
    let mut out: Vec<(u8, u8)> = Vec::with_capacity(ids.len());
    for (&id, &limit) in ids.iter().zip(limits) {
        let id = u8::try_from(id).ok()?;
        let limit = u8::try_from(limit).ok().filter(|&l| l <= 100)?;
        if out.iter().any(|&(i, _)| i == id) {
            return None;
        }
        out.push((id, limit));
    }
    Some((out, when))
}

/// `LinkKind` wire value (1 Wi-Fi, 2 cellular, 3 Ethernet, 4 relay, 255
/// other).
pub fn link_kind(value: jint) -> Result<LinkKind, LinkArgError> {
    u8::try_from(value)
        .ok()
        .and_then(|v| LinkKind::try_from(v).ok())
        .ok_or(LinkArgError::Kind(value))
}

/// Resolves `host:port` (blocking DNS for a name), IPv4 first.
pub fn resolve(host: &str, port: u16) -> Option<SocketAddr> {
    let addrs: Vec<SocketAddr> = (host, port).to_socket_addrs().ok()?.collect();
    addrs
        .iter()
        .find(|a| a.is_ipv4())
        .or_else(|| addrs.first())
        .copied()
}

/// A link's own ingest address: `None` (the session's) for a null or empty
/// host, else `host:port` resolved.
pub fn link_remote(host: Option<&str>, port: jint) -> Result<Option<SocketAddr>, LinkArgError> {
    let Some(host) = host.filter(|h| !h.is_empty()) else {
        return Ok(None);
    };
    let port = u16::try_from(port)
        .ok()
        .filter(|&p| p != 0)
        .ok_or(LinkArgError::Port(port))?;
    resolve(host, port).map(Some).ok_or(LinkArgError::Resolve)
}

/// Binds one socket to a network handle (0: leaves it as it is).
pub type BindFn = fn(u64, &UdpSocket) -> io::Result<()>;

/// `android_setsocknetwork` on the socket's fd (Android), no-op elsewhere.
pub fn bind_to_network(net: u64, socket: &UdpSocket) -> io::Result<()> {
    if net == 0 {
        return Ok(());
    }
    platform::set_sock_network(net, socket)
}

#[cfg(target_os = "android")]
mod platform {
    use std::io;
    use std::net::UdpSocket;
    use std::os::fd::AsRawFd;
    use std::os::raw::c_int;

    #[link(name = "android")]
    unsafe extern "C" {
        /// `<android/multinetwork.h>`, API 23+: 0 or -1 with errno.
        fn android_setsocknetwork(network: u64, fd: c_int) -> c_int;
    }

    pub fn set_sock_network(net: u64, socket: &UdpSocket) -> io::Result<()> {
        // SAFETY: plain C call on a live fd that `socket` owns for the
        // whole call; the function only sets a socket option on it.
        let rc = unsafe { android_setsocknetwork(net, socket.as_raw_fd()) };
        if rc == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }
}

#[cfg(not(target_os = "android"))]
mod platform {
    use std::io;
    use std::net::UdpSocket;

    pub fn set_sock_network(_net: u64, _socket: &UdpSocket) -> io::Result<()> {
        Ok(())
    }
}

/// The [`SocketSetup`] of a link: binds each new socket to the network in
/// `binding` at that moment.
pub fn socket_setup(binding: NetBinding, bind: BindFn) -> SocketSetup {
    Arc::new(move |socket: &UdpSocket| bind(binding.load(Ordering::Acquire), socket))
}

/// One warning line (the native log on Android).
pub type WarnFn = fn(&str);

/// The [`SocketSetup`] of a new sender's first link: as [`socket_setup`],
/// except that when binding the sender's very first socket to a network
/// fails, that socket stays unbound (the default network, as before
/// SWIRL-35): `warn` gets one line (no address), the binding is set to 0
/// and the start goes on. That is the "retry unbound" for the first link,
/// done inside the one `Sender::start`, so the session secret is used by
/// one sender only. A failed bind leaves the socket as it was (unbound),
/// so no new socket is needed. Later sockets of the link (rebinds) fail as
/// usual: the sender then keeps its old socket.
pub fn first_link_setup(binding: NetBinding, bind: BindFn, warn: WarnFn) -> SocketSetup {
    let first = AtomicBool::new(true);
    Arc::new(move |socket: &UdpSocket| {
        let net = binding.load(Ordering::Acquire);
        let result = bind(net, socket);
        if first.swap(false, Ordering::AcqRel)
            && net != 0
            && let Err(e) = &result
        {
            warn(&format!(
                "first link: cannot bind its socket to the network ({e}); unbound on the default network"
            ));
            binding.store(0, Ordering::Release);
            return Ok(());
        }
        result
    })
}

/// Java `long` network handle as `net_handle_t` (the NDK documents the
/// plain cast).
pub fn net_handle(value: jlong) -> u64 {
    value as u64
}

/// The network handles of one sender's links, by link id.
#[derive(Default)]
pub struct LinkNets {
    map: Mutex<BTreeMap<u8, NetBinding>>,
}

impl LinkNets {
    fn map(&self) -> std::sync::MutexGuard<'_, BTreeMap<u8, NetBinding>> {
        self.map.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A new binding for `link_id` holding `net` (replacing an old one:
    /// a link removed and added again).
    pub fn insert(&self, link_id: u8, net: u64) -> NetBinding {
        let b: NetBinding = Arc::new(AtomicU64::new(net));
        self.map().insert(link_id, Arc::clone(&b));
        b
    }

    /// Stores a new network for `link_id`; false if the link has none.
    pub fn set(&self, link_id: u8, net: u64) -> bool {
        match self.map().get(&link_id) {
            Some(b) => {
                b.store(net, Ordering::Release);
                true
            }
            None => false,
        }
    }

    pub fn remove(&self, link_id: u8) {
        self.map().remove(&link_id);
    }

    pub fn get(&self, link_id: u8) -> Option<u64> {
        self.map().get(&link_id).map(|b| b.load(Ordering::Acquire))
    }
}

/// A [`LinkConfig`] whose sockets bind to the network in its new binding.
pub fn link_config(
    nets: &LinkNets,
    link_id: u8,
    kind: LinkKind,
    net: u64,
    remote: Option<SocketAddr>,
    bind: BindFn,
) -> LinkConfig {
    let mut c = LinkConfig::new(link_id, kind);
    c.remote = remote;
    c.socket_setup = Some(socket_setup(nets.insert(link_id, net), bind));
    c
}

/// Names of the per-link values of `nativeLinkStats` / `onLinkStats`, in
/// order; the array holds [`LINK_STATS_LEN`] values per link.
pub const LINK_STATS_FIELDS: &[&str] = &[
    "link_id",
    "kind",
    "alive",
    "primary",
    "srtt_us",
    "rtt_samples",
    "last_rx_age_us",
    "data_sent",
    "video_sent",
    "retransmits",
    "nacked",
    "loss_permille",
    "video_share_permille",
    "received",
    "ingest_rtt_us",
    "ingest_loss_permyriad",
    "ingest_recv_kbps",
    "datagrams_sent",
    "bytes_sent",
    "send_errors",
    "rebinds",
    "rttvar_us",
    "inflight_packets",
    "inflight_bytes",
    "delivered_kbps",
    "ingest_age_us",
    "limit_percent",
    "limit_state",
    "probes_sent",
    "keepalives_sent",
    "audio_copies",
    "fec_repairs",
    "send_syscalls",
    "rx_wakes",
    "rx_datagrams",
];
pub const LINK_STATS_LEN: usize = LINK_STATS_FIELDS.len();

/// The links' numbers as Java longs (saturating), [`LINK_STATS_LEN`] per
/// link, links in the sender's order.
pub fn link_stats_values(links: &[LinkStats]) -> Vec<jlong> {
    let sat = |v: u64| jlong::try_from(v).unwrap_or(jlong::MAX);
    let mut out = Vec::with_capacity(links.len() * LINK_STATS_LEN);
    for l in links {
        let row: [u64; LINK_STATS_LEN] = [
            u64::from(l.link_id),
            l.kind as u64,
            u64::from(l.alive),
            u64::from(l.primary),
            l.srtt_us,
            l.rtt_samples,
            l.last_rx_age_us,
            l.data_sent,
            l.video_sent,
            l.retransmits,
            l.nacked,
            u64::from(l.loss_permille),
            u64::from(l.video_share_permille),
            l.received,
            u64::from(l.ingest_rtt_us),
            u64::from(l.ingest_loss_permyriad),
            u64::from(l.ingest_recv_kbps),
            l.datagrams_sent,
            l.bytes_sent,
            l.send_errors,
            l.rebinds,
            l.rttvar_us,
            l.inflight_packets,
            l.inflight_bytes,
            u64::from(l.delivered_kbps),
            l.ingest_age_us,
            u64::from(l.limit_percent),
            l.limit_state as u64,
            l.probes_sent,
            l.keepalives_sent,
            l.audio_copies,
            l.fec_repairs,
            l.send_syscalls,
            l.rx_wakes,
            l.rx_datagrams,
        ];
        out.extend(row.iter().map(|&v| sat(v)));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    mod args;
    mod setup;

    /// The README's link stats table (rows `L<index>`) is in sync.
    #[test]
    fn readme_documents_the_link_stats_layout() {
        let readme = include_str!("../README.md");
        let rows: Vec<(usize, &str)> = readme
            .lines()
            .filter_map(|l| {
                let mut cells = l.split('|').map(str::trim).filter(|c| !c.is_empty());
                let index = cells.next()?.strip_prefix('L')?.parse().ok()?;
                Some((index, cells.next()?))
            })
            .collect();
        let want: Vec<(usize, &str)> = LINK_STATS_FIELDS.iter().copied().enumerate().collect();
        assert_eq!(rows, want);
    }
}
