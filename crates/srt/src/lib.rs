//! Minimal safe bindings to the system libsrt, live mode only.
//!
//! A small API surface: one listener accepts many callers, each with its
//! own `streamid`; messages go out with `srt_sendmsg2`. Raw declarations are in [`sys`], hand-written from
//! `srt.h` 1.5 (no bindgen).
//!
//! Credit: libsrt is Haivision's SRT library (<https://github.com/Haivision/srt>,
//! MPL-2.0); thanks to Haivision and the SRT Alliance for keeping it open.
//!
//! - [`SrtListener`]: bound and listening socket, optional
//!   [`AcceptFilter`] that accepts or rejects callers by `streamid` during
//!   the handshake, [`SrtListener::accept`] and
//!   [`SrtListener::accept_timeout`] (libsrt epoll).
//! - [`SrtSocket`]: a connected socket, either accepted or from
//!   [`SrtSocket::connect`]. Closed on drop. [`SrtSocket::settings`] reads
//!   the live-mode options back; [`SrtSocket::bstats`] samples statistics.
//!   Messages go out with
//!   `srt_sendmsg2`. [`SrtSocket::recv_with_time`] also returns a
//!   message's `srctime` (libsrt's delivery time, on [`time_now`]'s clock).
//!
//! Every call blocks the calling thread (libsrt has its own worker
//! threads); async code runs them on dedicated threads. libsrt's API is
//! thread-safe, so a socket may be used from several threads (for example
//! `send` on one, `stats` on another).
//!
//! libsrt is started on first use and never cleaned up (`srt_cleanup`
//! with live sockets on other threads would break them); the OS reclaims
//! everything at exit. Its own log output is limited to errors.

use std::ffi::{CStr, c_char, c_int, c_void};
use std::fmt;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use secrecy::ExposeSecret;
pub use secrecy::SecretString;

mod addr;
mod error;
mod socket;
pub mod sys;

use addr::Storage;
use sys::SRTSOCKET;

pub use error::{Error, ErrorKind, Result, reject_reason_str};
pub use socket::{Received, Settings, SocketState, SrtReceiver, SrtSocket, Stats, time_now};

/// Largest message in live mode with the default payload size: 7 MPEG-TS
/// packets.
pub const LIVE_PAYLOAD_SIZE: usize = sys::SRT_LIVE_DEF_PLSIZE as usize;
/// Longest `streamid` libsrt carries.
pub const MAX_STREAM_ID: usize = sys::SRT_STREAMID_MAX;

// ---------------------------------------------------------------------------
// Startup

fn startup() -> Result<()> {
    static STARTED: OnceLock<std::result::Result<(), Error>> = OnceLock::new();
    STARTED
        .get_or_init(|| {
            check_version()?;
            if sys::srt_startup() == sys::SRT_ERROR {
                return Err(Error::last("srt_startup"));
            }
            sys::srt_setloglevel(sys::LOG_ERR);
            Ok(())
        })
        .clone()
}

/// libsrt's version as `(major, minor, patch)`.
pub fn version() -> (u32, u32, u32) {
    let v = sys::srt_getversion();
    (v >> 16, (v >> 8) & 0xff, v & 0xff)
}

/// The libsrt series (`major.minor`) this crate supports. The struct
/// layouts in [`sys`] are hand-written from `srt.h` 1.5; a libsrt of
/// another series may lay them out differently, and `srt_bstats` would
/// then write past them.
pub const SUPPORTED_SERIES: (u32, u32) = (1, 5);

/// Checks that the loaded libsrt is of the [`SUPPORTED_SERIES`] and returns
/// its version. Every socket of this crate checks it on first use; a
/// server calls it at start to stop early and to log the version.
///
/// The version does not say whether a distribution's security fixes are
/// in: Debian's fix of CVE-2026-55869 is still `1.5.4` here. The package
/// version is checked where the image is built (`infra/docker/ingest/Dockerfile`,
/// SWIRL-203).
pub fn check_version() -> Result<(u32, u32, u32)> {
    let version = version();
    supported(version)?;
    Ok(version)
}

fn supported(version: (u32, u32, u32)) -> Result<()> {
    let (major, minor, patch) = version;
    if (major, minor) == SUPPORTED_SERIES {
        return Ok(());
    }
    let (want_major, want_minor) = SUPPORTED_SERIES;
    Err(Error {
        op: "srt_getversion",
        code: sys::SRT_EUNKNOWN,
        reject: None,
        message: format!(
            "libsrt {major}.{minor}.{patch} is not supported, \
             this build needs libsrt {want_major}.{want_minor}.x"
        ),
    })
}

// ---------------------------------------------------------------------------
// Options

/// Socket options, all live mode (`SRTT_LIVE`). Unset fields keep libsrt's
/// defaults. Set before connect or listen; accepted sockets inherit the
/// listener's.
#[derive(Clone, Default)]
pub struct Options {
    /// `SRTO_RCVLATENCY` and `SRTO_PEERLATENCY` (what `SRTO_LATENCY` sets).
    /// The connection uses the larger of both sides' values.
    pub latency: Option<Duration>,
    /// `SRTO_PAYLOADSIZE`, at most 1456. Live default 1316.
    pub payload_size: Option<usize>,
    /// `SRTO_STREAMID` (callers), at most [`MAX_STREAM_ID`] bytes. Never
    /// shown by `Debug`: it is often a key.
    pub stream_id: Option<String>,
    /// `SRTO_SNDTIMEO` for blocking sends.
    pub send_timeout: Option<Duration>,
    /// `SRTO_RCVTIMEO` for blocking receives.
    pub recv_timeout: Option<Duration>,
    /// `SRTO_CONNTIMEO` (caller default 3 s).
    pub connect_timeout: Option<Duration>,
    /// `SRTO_LOSSMAXTTL`: the maximum reorder tolerance, in packets.
    /// libsrt (1.5.3) starts each connection at this maximum, holds a
    /// gap's immediate loss report until that many more packets arrived,
    /// lowers the tolerance by one after 50 in-order packets and raises it
    /// again (up to the maximum) when an originally sent packet arrives
    /// out of order; the periodic NAK report is not held back. libsrt's
    /// default is 0 (report at once); the srtla README asks for 40 behind
    /// `srtla_rec`.
    pub loss_max_ttl: Option<u32>,
    /// `SRTO_TLPKTDROP`: drop packets too late to play (live default on).
    pub too_late_drop: Option<bool>,
    /// `SRTO_PEERIDLETIMEO`: break the connection after this long without
    /// a packet from the peer (libsrt default 5 s).
    pub peer_idle_timeout: Option<Duration>,
    /// `SRTO_UDP_RCVBUF`, bytes: the UDP socket's receive buffer (the
    /// kernel caps it at `net.core.rmem_max`). A listener's applies to
    /// every connection it accepts.
    pub udp_receive_buffer: Option<usize>,
    /// `SRTO_PASSPHRASE` (10..=79 bytes): the connection is AES-encrypted
    /// with a key derived from it. libsrt's `SRTO_ENFORCEDENCRYPTION` (on)
    /// refuses a peer whose side differs (none, or another passphrase).
    /// A listener's applies to every connection it accepts unless its
    /// [`AcceptFilter`] sets one per connection. Never shown by `Debug`.
    pub passphrase: Option<SecretString>,
}

impl fmt::Debug for Options {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Options")
            .field("latency", &self.latency)
            .field("payload_size", &self.payload_size)
            .field("stream_id", &self.stream_id.as_ref().map(|_| "[REDACTED]"))
            .field("send_timeout", &self.send_timeout)
            .field("recv_timeout", &self.recv_timeout)
            .field("connect_timeout", &self.connect_timeout)
            .field("loss_max_ttl", &self.loss_max_ttl)
            .field("too_late_drop", &self.too_late_drop)
            .field("peer_idle_timeout", &self.peer_idle_timeout)
            .field("udp_receive_buffer", &self.udp_receive_buffer)
            .field(
                "passphrase",
                &self.passphrase.as_ref().map(|_| "[REDACTED]"),
            )
            .finish()
    }
}

fn ms(d: Duration) -> c_int {
    d.as_millis().min(c_int::MAX as u128) as c_int
}

// ---------------------------------------------------------------------------
// Listener

/// A caller's connection request, as the [`AcceptFilter`] sees it.
#[derive(Clone, Copy)]
pub struct ConnectRequest<'a> {
    pub peer: Option<SocketAddr>,
    /// The caller's `streamid`; may be a key, so `Debug` hides it.
    pub stream_id: &'a str,
    /// libsrt's id of the socket this request becomes if accepted: the
    /// [`SrtSocket::id`] [`SrtListener::accept_timeout`] hands out later.
    pub socket: i32,
}

impl fmt::Debug for ConnectRequest<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ConnectRequest")
            .field("peer", &self.peer)
            .field("stream_id", &"[REDACTED]")
            .field("socket", &self.socket)
            .finish()
    }
}

/// Reject code sent to the caller in the handshake (access_control.h,
/// 1000 and up).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RejectCode(pub i32);

impl RejectCode {
    pub const BAD_REQUEST: Self = Self(sys::SRT_REJX_BAD_REQUEST);
    pub const UNAUTHORIZED: Self = Self(sys::SRT_REJX_UNAUTHORIZED);
    pub const OVERLOAD: Self = Self(sys::SRT_REJX_OVERLOAD);
    pub const FORBIDDEN: Self = Self(sys::SRT_REJX_FORBIDDEN);
    pub const NOT_FOUND: Self = Self(sys::SRT_REJX_NOTFOUND);
    pub const INTERNAL: Self = Self(sys::SRT_REJX_ISE);
}

/// Decides during the handshake whether a caller is accepted, and with
/// which `SRTO_PASSPHRASE` (`Some`: this connection's, set on the new
/// socket before libsrt checks the caller's key material; `None`: the
/// listener's [`Options::passphrase`]). Runs on a libsrt worker thread:
/// keep it short and non-blocking.
pub type AcceptFilter = Arc<
    dyn Fn(&ConnectRequest<'_>) -> std::result::Result<Option<SecretString>, RejectCode>
        + Send
        + Sync,
>;

/// Filters by listener id. The callback's opaque pointer carries the id
/// (not a pointer), so a callback racing the listener's drop finds no
/// entry and rejects instead of touching freed memory.
fn filters() -> &'static Mutex<std::collections::HashMap<SRTSOCKET, AcceptFilter>> {
    static FILTERS: OnceLock<Mutex<std::collections::HashMap<SRTSOCKET, AcceptFilter>>> =
        OnceLock::new();
    FILTERS.get_or_init(Default::default)
}

fn lock_filters()
-> std::sync::MutexGuard<'static, std::collections::HashMap<SRTSOCKET, AcceptFilter>> {
    filters().lock().unwrap_or_else(|e| e.into_inner())
}

/// `srt_listen_callback_fn`. Returns 0 to accept, -1 to reject (with the
/// filter's code as reject reason).
unsafe extern "C" fn listen_hook(
    opaque: *mut c_void,
    ns: SRTSOCKET,
    _hs_version: c_int,
    peer: *const sys::sockaddr,
    stream_id: *const c_char,
) -> c_int {
    let listener = opaque.addr() as u32 as SRTSOCKET;
    let verdict = std::panic::catch_unwind(|| {
        let Some(filter) = lock_filters().get(&listener).cloned() else {
            return Err(RejectCode::INTERNAL);
        };
        let sid = if stream_id.is_null() {
            ""
        } else {
            // SAFETY: libsrt passes the NUL-terminated streamid of the
            // handshake, valid for the duration of this call.
            match unsafe { CStr::from_ptr(stream_id) }.to_str() {
                Ok(s) => s,
                Err(_) => return Err(RejectCode::BAD_REQUEST),
            }
        };
        // SAFETY: libsrt passes the caller's address (sockaddr_in/in6) or
        // null.
        let peer = unsafe { Storage::read_raw(peer) };
        filter(&ConnectRequest {
            peer,
            stream_id: sid,
            socket: ns,
        })
    });
    match verdict {
        Ok(Ok(None)) => 0,
        Ok(Ok(Some(pass))) => {
            let p = pass.expose_secret();
            // SAFETY: optval points to p.len() readable bytes (libsrt
            // copies them); ns is the socket libsrt is accepting.
            let r = unsafe {
                sys::srt_setsockflag(
                    ns,
                    sys::SRTO_PASSPHRASE,
                    p.as_ptr().cast(),
                    p.len() as c_int,
                )
            };
            if r == sys::SRT_ERROR {
                sys::srt_setrejectreason(ns, sys::SRT_REJX_ISE);
                return -1;
            }
            0
        }
        Ok(Err(code)) => {
            sys::srt_setrejectreason(ns, code.0);
            -1
        }
        Err(_) => {
            sys::srt_setrejectreason(ns, sys::SRT_REJX_ISE);
            -1
        }
    }
}

/// A bound, listening SRT socket. Closed on drop.
#[derive(Debug)]
pub struct SrtListener {
    socket: SrtSocket,
    has_filter: bool,
    /// libsrt epoll with only this listener, for [`Self::accept_timeout`].
    epoll: c_int,
}

impl SrtListener {
    /// Binds `addr`, applies `options` (inherited by accepted sockets) and
    /// listens. With a `filter`, callers are accepted or rejected in the
    /// handshake.
    pub fn bind(
        addr: SocketAddr,
        options: &Options,
        backlog: u16,
        filter: Option<AcceptFilter>,
    ) -> Result<Self> {
        let socket = SrtSocket::create()?;
        socket.apply(options)?;
        // A non-blocking accept: a caller that is gone again between the
        // epoll wake and `srt_accept` (closed right after its handshake)
        // would otherwise block the accepting thread until the next one.
        // Accepted sockets inherit it; `accept_timeout` makes them
        // blocking again.
        socket.set_bool(sys::SRTO_RCVSYN, false, "SRTO_RCVSYN")?;
        let (sa, len) = Storage::from_std(&addr);
        // SAFETY: sa holds a valid sockaddr of length len.
        if unsafe { sys::srt_bind(socket.id, sa.as_ptr(), len) } == sys::SRT_ERROR {
            return Err(Error::last("srt_bind"));
        }
        let mut listener = Self {
            socket,
            has_filter: false,
            epoll: -1,
        };
        if let Some(f) = filter {
            let id = listener.socket.id;
            lock_filters().insert(id, f);
            listener.has_filter = true;
            let opaque = std::ptr::without_provenance_mut::<c_void>(id as u32 as usize);
            // SAFETY: listen_hook matches srt_listen_callback_fn and never
            // dereferences `opaque`.
            let r = unsafe { sys::srt_listen_callback(id, Some(listen_hook), opaque) };
            if r == sys::SRT_ERROR {
                return Err(Error::last("srt_listen_callback"));
            }
        }
        if sys::srt_listen(listener.socket.id, c_int::from(backlog)) == sys::SRT_ERROR {
            return Err(Error::last("srt_listen"));
        }
        let eid = sys::srt_epoll_create();
        if eid < 0 {
            return Err(Error::last("srt_epoll_create"));
        }
        listener.epoll = eid;
        let events = sys::SRT_EPOLL_IN | sys::SRT_EPOLL_ERR;
        // SAFETY: events points to a live c_int.
        if unsafe { sys::srt_epoll_add_usock(eid, listener.socket.id, &events) } == sys::SRT_ERROR {
            return Err(Error::last("srt_epoll_add_usock"));
        }
        Ok(listener)
    }

    /// Waits up to `timeout` for the next caller: `Ok(None)` when none
    /// came (or it was gone again before it could be taken). Accepted
    /// sockets are blocking, like a caller's.
    pub fn accept_timeout(
        &self,
        timeout: Duration,
    ) -> Result<Option<(SrtSocket, Option<SocketAddr>)>> {
        let mut ev = [sys::SRT_EPOLL_EVENT::default(); 1];
        let ms = timeout.as_millis().min(i64::MAX as u128) as i64;
        // SAFETY: fds_set points to one writable SRT_EPOLL_EVENT.
        let n = unsafe { sys::srt_epoll_uwait(self.epoll, ev.as_mut_ptr(), 1, ms) };
        if n == sys::SRT_ERROR {
            let e = Error::last("srt_epoll_uwait");
            return if e.kind() == ErrorKind::Timeout {
                Ok(None)
            } else {
                Err(e)
            };
        }
        if n == 0 {
            return Ok(None);
        }
        let mut s = Storage::zeroed();
        let mut len = Storage::capacity();
        // SAFETY: s is a writable sockaddr_storage of len bytes. The
        // listener is non-blocking, so this returns at once.
        let id = unsafe { sys::srt_accept(self.socket.id, s.as_mut_ptr(), &mut len) };
        if id == sys::SRT_INVALID_SOCK {
            let e = Error::last("srt_accept");
            return if e.kind() == ErrorKind::Timeout {
                Ok(None)
            } else {
                Err(e)
            };
        }
        let socket = SrtSocket { id };
        match socket.set_bool(sys::SRTO_RCVSYN, true, "SRTO_RCVSYN") {
            Ok(()) => {}
            // The caller closed right after it was taken.
            Err(e) if e.kind() == ErrorKind::Disconnected => return Ok(None),
            Err(e) => return Err(e),
        }
        Ok(Some((socket, s.to_std(len as usize))))
    }

    /// Waits for the next caller. Returns the socket and the peer address.
    pub fn accept(&self) -> Result<(SrtSocket, Option<SocketAddr>)> {
        loop {
            if let Some(c) = self.accept_timeout(Duration::from_secs(1))? {
                return Ok(c);
            }
        }
    }

    pub fn local_addr(&self) -> Result<SocketAddr> {
        self.socket.local_addr()
    }

    /// The listener's settings, which accepted sockets inherit.
    pub fn settings(&self) -> Result<Settings> {
        self.socket.settings()
    }
}

impl Drop for SrtListener {
    fn drop(&mut self) {
        if self.has_filter {
            lock_filters().remove(&self.socket.id);
        }
        if self.epoll >= 0 {
            sys::srt_epoll_release(self.epoll);
        }
        // The socket closes in its own drop.
    }
}

#[cfg(test)]
mod tests;
