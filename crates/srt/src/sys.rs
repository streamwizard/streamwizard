//! Raw declarations of the libsrt C API, hand-written from `srt.h` of
//! libsrt 1.5 (checked against 1.5.3, `/usr/include/srt/srt.h` and
//! `access_control.h` from `libsrt-openssl-dev`). Only what this crate
//! uses is declared. libsrt only appends to its enums and structs within a
//! major version, so these values hold for every 1.5.x. Names and values
//! are libsrt's (Haivision, <https://github.com/Haivision/srt>, MPL-2.0).
//!
//! Functions that take only integers are declared `safe`: libsrt validates
//! socket ids and reports bad ones through its error state.

#![allow(non_camel_case_types, non_snake_case, dead_code)]

use std::ffi::{c_char, c_int, c_void};

/// `typedef int32_t SRTSOCKET`
pub type SRTSOCKET = i32;

pub const SRT_INVALID_SOCK: SRTSOCKET = -1;
pub const SRT_ERROR: c_int = -1;

// enum SRT_SOCKOPT (srt.h)
pub const SRTO_MSS: c_int = 0;
pub const SRTO_SNDSYN: c_int = 1;
pub const SRTO_RCVSYN: c_int = 2;
pub const SRTO_RCVBUF: c_int = 6;
/// int, bytes: the UDP socket's `SO_RCVBUF`. Before bind.
pub const SRTO_UDP_RCVBUF: c_int = 9;
pub const SRTO_SNDTIMEO: c_int = 13;
pub const SRTO_RCVTIMEO: c_int = 14;
pub const SRTO_REUSEADDR: c_int = 15;
pub const SRTO_STATE: c_int = 17;
/// int, packets in the receive buffer (read only).
pub const SRTO_RCVDATA: c_int = 20;
/// bool. Live default on.
pub const SRTO_TSBPDMODE: c_int = 22;
pub const SRTO_LATENCY: c_int = 23;
/// String, 10..=79 bytes: the AES key is derived from it (PBKDF2).
pub const SRTO_PASSPHRASE: c_int = 26;
/// bool: the receiver drops packets too late to play. Live default on.
pub const SRTO_TLPKTDROP: c_int = 31;
/// bool: periodic NAK reports. Live default on.
pub const SRTO_NAKREPORT: c_int = 33;
pub const SRTO_CONNTIMEO: c_int = 36;
/// int, packets: reorder tolerance before a loss report (default 0).
pub const SRTO_LOSSMAXTTL: c_int = 42;
pub const SRTO_RCVLATENCY: c_int = 43;
pub const SRTO_PEERLATENCY: c_int = 44;
pub const SRTO_STREAMID: c_int = 46;
pub const SRTO_PAYLOADSIZE: c_int = 49;
pub const SRTO_TRANSTYPE: c_int = 50;
/// int, ms: the connection breaks after this long without a packet from
/// the peer (default 5000).
pub const SRTO_PEERIDLETIMEO: c_int = 55;

// enum SRT_TRANSTYPE
pub const SRTT_LIVE: c_int = 0;

/// Default and recommended live payload: 7 TS packets.
pub const SRT_LIVE_DEF_PLSIZE: c_int = 1316;
/// Largest live payload (MTU 1500 minus UDP and SRT headers).
pub const SRT_LIVE_MAX_PLSIZE: c_int = 1456;
/// `SRTO_STREAMID` holds at most 512 bytes.
pub const SRT_STREAMID_MAX: usize = 512;

// enum SRT_SOCKSTATUS
pub const SRTS_INIT: c_int = 1;
pub const SRTS_OPENED: c_int = 2;
pub const SRTS_LISTENING: c_int = 3;
pub const SRTS_CONNECTING: c_int = 4;
pub const SRTS_CONNECTED: c_int = 5;
pub const SRTS_BROKEN: c_int = 6;
pub const SRTS_CLOSING: c_int = 7;
pub const SRTS_CLOSED: c_int = 8;
pub const SRTS_NONEXIST: c_int = 9;

// enum SRT_ERRNO (1000 * major + minor)
pub const SRT_SUCCESS: c_int = 0;
pub const SRT_EUNKNOWN: c_int = -1;
pub const SRT_ECONNSETUP: c_int = 1000;
pub const SRT_ENOSERVER: c_int = 1001;
pub const SRT_ECONNREJ: c_int = 1002;
pub const SRT_ESOCKFAIL: c_int = 1003;
pub const SRT_ESECFAIL: c_int = 1004;
pub const SRT_ESCLOSED: c_int = 1005;
pub const SRT_ECONNFAIL: c_int = 2000;
pub const SRT_ECONNLOST: c_int = 2001;
pub const SRT_ENOCONN: c_int = 2002;
pub const SRT_EINVPARAM: c_int = 5003;
pub const SRT_EINVSOCK: c_int = 5004;
pub const SRT_ELARGEMSG: c_int = 5012;
pub const SRT_EASYNCFAIL: c_int = 6000;
pub const SRT_EASYNCSND: c_int = 6001;
pub const SRT_EASYNCRCV: c_int = 6002;
pub const SRT_ETIMEOUT: c_int = 6003;
pub const SRT_ECONGEST: c_int = 6004;

// enum SRT_REJECT_REASON: values below 1000 are libsrt's own.
pub const SRT_REJ_UNKNOWN: c_int = 0;
pub const SRT_REJ_PEER: c_int = 2;
/// Wrong passphrase (enforced encryption).
pub const SRT_REJ_BADSECRET: c_int = 10;
/// One side has a passphrase, the other none (enforced encryption).
pub const SRT_REJ_UNSECURE: c_int = 11;
pub const SRT_REJ_TIMEOUT: c_int = 16;

// access_control.h: application reject codes (1000 and up are sent to the
// caller in the handshake).
pub const SRT_REJC_PREDEFINED: c_int = 1000;
pub const SRT_REJX_BAD_REQUEST: c_int = 1400;
pub const SRT_REJX_UNAUTHORIZED: c_int = 1401;
pub const SRT_REJX_OVERLOAD: c_int = 1402;
pub const SRT_REJX_FORBIDDEN: c_int = 1403;
pub const SRT_REJX_NOTFOUND: c_int = 1404;
pub const SRT_REJX_ISE: c_int = 1500;

// syslog levels for srt_setloglevel (logging_api.h uses <syslog.h>).
pub const LOG_CRIT: c_int = 2;
pub const LOG_ERR: c_int = 3;
pub const LOG_WARNING: c_int = 4;

/// `struct CBytePerfMon` (`SRT_TRACEBSTATS`), complete as of 1.5.0. libsrt
/// writes the whole struct, so every field must be here.
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct SRT_TRACEBSTATS {
    // global measurements
    pub msTimeStamp: i64,
    pub pktSentTotal: i64,
    pub pktRecvTotal: i64,
    pub pktSndLossTotal: c_int,
    pub pktRcvLossTotal: c_int,
    pub pktRetransTotal: c_int,
    pub pktSentACKTotal: c_int,
    pub pktRecvACKTotal: c_int,
    pub pktSentNAKTotal: c_int,
    pub pktRecvNAKTotal: c_int,
    pub usSndDurationTotal: i64,
    pub pktSndDropTotal: c_int,
    pub pktRcvDropTotal: c_int,
    pub pktRcvUndecryptTotal: c_int,
    pub byteSentTotal: u64,
    pub byteRecvTotal: u64,
    pub byteRcvLossTotal: u64,
    pub byteRetransTotal: u64,
    pub byteSndDropTotal: u64,
    pub byteRcvDropTotal: u64,
    pub byteRcvUndecryptTotal: u64,
    // local measurements
    pub pktSent: i64,
    pub pktRecv: i64,
    pub pktSndLoss: c_int,
    pub pktRcvLoss: c_int,
    pub pktRetrans: c_int,
    pub pktRcvRetrans: c_int,
    pub pktSentACK: c_int,
    pub pktRecvACK: c_int,
    pub pktSentNAK: c_int,
    pub pktRecvNAK: c_int,
    pub mbpsSendRate: f64,
    pub mbpsRecvRate: f64,
    pub usSndDuration: i64,
    pub pktReorderDistance: c_int,
    pub pktRcvAvgBelatedTime: f64,
    pub pktRcvBelated: i64,
    pub pktSndDrop: c_int,
    pub pktRcvDrop: c_int,
    pub pktRcvUndecrypt: c_int,
    pub byteSent: u64,
    pub byteRecv: u64,
    pub byteRcvLoss: u64,
    pub byteRetrans: u64,
    pub byteSndDrop: u64,
    pub byteRcvDrop: u64,
    pub byteRcvUndecrypt: u64,
    // instant measurements
    pub usPktSndPeriod: f64,
    pub pktFlowWindow: c_int,
    pub pktCongestionWindow: c_int,
    pub pktFlightSize: c_int,
    pub msRTT: f64,
    pub mbpsBandwidth: f64,
    pub byteAvailSndBuf: c_int,
    pub byteAvailRcvBuf: c_int,
    pub mbpsMaxBW: f64,
    pub byteMSS: c_int,
    pub pktSndBuf: c_int,
    pub byteSndBuf: c_int,
    pub msSndBuf: c_int,
    pub msSndTsbPdDelay: c_int,
    pub pktRcvBuf: c_int,
    pub byteRcvBuf: c_int,
    pub msRcvBuf: c_int,
    pub msRcvTsbPdDelay: c_int,
    pub pktSndFilterExtraTotal: c_int,
    pub pktRcvFilterExtraTotal: c_int,
    pub pktRcvFilterSupplyTotal: c_int,
    pub pktRcvFilterLossTotal: c_int,
    pub pktSndFilterExtra: c_int,
    pub pktRcvFilterExtra: c_int,
    pub pktRcvFilterSupply: c_int,
    pub pktRcvFilterLoss: c_int,
    pub pktReorderTolerance: c_int,
    // 1.5.0
    pub pktSentUniqueTotal: i64,
    pub pktRecvUniqueTotal: i64,
    pub byteSentUniqueTotal: u64,
    pub byteRecvUniqueTotal: u64,
    pub pktSentUnique: i64,
    pub pktRecvUnique: i64,
    pub byteSentUnique: u64,
    pub byteRecvUnique: u64,
}

/// `SRT_MSGCTRL` (`struct SRT_MsgCtrl_`), the layout of srt.h 1.5.3
/// (unchanged since 1.4.0, when `grpdata` was added). Sends pass a null
/// pointer (defaults); [`crate::SrtSocket::recv_with_time`] passes one to
/// read `srctime`. Initialize with [`srt_msgctrl_init`] before use.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct SRT_MSGCTRL {
    /// Left for future use.
    pub flags: c_int,
    /// TTL for a message (ms), default -1 (no limit).
    pub msgttl: c_int,
    /// Unused in live mode.
    pub inorder: c_int,
    /// 0 mid packet, 1 end of frame, 2 complete frame, 3 start of frame.
    pub boundary: c_int,
    /// Sending: source time (µs on the SRT clock), 0 = now. Receiving: the
    /// time the message was meant to be delivered to the application (the
    /// TSBPD play time: the sender's origin time on this side's SRT clock
    /// plus the receive latency), in µs since the SRT clock's epoch
    /// ([`srt_time_now`]).
    pub srctime: i64,
    /// Sequence number of the first packet of a received message.
    pub pktseq: i32,
    /// Message number.
    pub msgno: i32,
    /// `SRT_SOCKGROUPDATA*`, null without groups.
    pub grpdata: *mut c_void,
    pub grpdata_size: usize,
}

/// `SRT_EPOLL_EVENT`.
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct SRT_EPOLL_EVENT {
    pub fd: SRTSOCKET,
    pub events: c_int,
}

// enum SRT_EPOLL_OPT
pub const SRT_EPOLL_IN: c_int = 0x1;
pub const SRT_EPOLL_OUT: c_int = 0x4;
pub const SRT_EPOLL_ERR: c_int = 0x8;

/// `struct sockaddr`, opaque; see `crate::addr` for the concrete layouts.
#[repr(C)]
pub struct sockaddr {
    _private: [u8; 0],
}

/// `typedef int srt_listen_callback_fn(void* opaq, SRTSOCKET ns, int
/// hsversion, const struct sockaddr* peeraddr, const char* streamid)`.
/// Returning -1 rejects the connection.
pub type srt_listen_callback_fn = unsafe extern "C" fn(
    opaq: *mut c_void,
    ns: SRTSOCKET,
    hsversion: c_int,
    peeraddr: *const sockaddr,
    streamid: *const c_char,
) -> c_int;

unsafe extern "C" {
    pub safe fn srt_startup() -> c_int;
    pub safe fn srt_cleanup() -> c_int;
    pub safe fn srt_getversion() -> u32;
    pub safe fn srt_setloglevel(ll: c_int);

    pub safe fn srt_create_socket() -> SRTSOCKET;
    pub fn srt_bind(u: SRTSOCKET, name: *const sockaddr, namelen: c_int) -> c_int;
    pub safe fn srt_listen(u: SRTSOCKET, backlog: c_int) -> c_int;
    pub fn srt_accept(u: SRTSOCKET, addr: *mut sockaddr, addrlen: *mut c_int) -> SRTSOCKET;
    pub fn srt_listen_callback(
        lsn: SRTSOCKET,
        hook_fn: Option<srt_listen_callback_fn>,
        hook_opaque: *mut c_void,
    ) -> c_int;
    pub fn srt_connect(u: SRTSOCKET, name: *const sockaddr, namelen: c_int) -> c_int;
    pub safe fn srt_close(u: SRTSOCKET) -> c_int;
    pub fn srt_getpeername(u: SRTSOCKET, name: *mut sockaddr, namelen: *mut c_int) -> c_int;
    pub fn srt_getsockname(u: SRTSOCKET, name: *mut sockaddr, namelen: *mut c_int) -> c_int;
    pub fn srt_getsockflag(
        u: SRTSOCKET,
        opt: c_int,
        optval: *mut c_void,
        optlen: *mut c_int,
    ) -> c_int;
    pub fn srt_setsockflag(u: SRTSOCKET, opt: c_int, optval: *const c_void, optlen: c_int)
    -> c_int;

    // srt.h 1.5: `int srt_sendmsg(SRTSOCKET u, const char* buf, int len,
    // int ttl, int inorder)` takes five arguments. This crate sends
    // with `srt_sendmsg2` and a null `SRT_MSGCTRL` (ttl -1, inorder false, the documented defaults); the
    // five-argument form is declared here only so nobody re-adds a short one.
    pub fn srt_sendmsg(
        u: SRTSOCKET,
        buf: *const c_char,
        len: c_int,
        ttl: c_int,
        inorder: c_int,
    ) -> c_int;
    pub fn srt_send(u: SRTSOCKET, buf: *const c_char, len: c_int) -> c_int;
    pub fn srt_sendmsg2(
        u: SRTSOCKET,
        buf: *const c_char,
        len: c_int,
        mctrl: *mut SRT_MSGCTRL,
    ) -> c_int;
    pub fn srt_recvmsg2(
        u: SRTSOCKET,
        buf: *mut c_char,
        len: c_int,
        mctrl: *mut SRT_MSGCTRL,
    ) -> c_int;
    pub fn srt_msgctrl_init(mctrl: *mut SRT_MSGCTRL);
    /// µs on libsrt's steady clock, the base of a received `srctime`.
    pub safe fn srt_time_now() -> i64;

    pub fn srt_bstats(u: SRTSOCKET, perf: *mut SRT_TRACEBSTATS, clear: c_int) -> c_int;
    pub fn srt_bistats(
        u: SRTSOCKET,
        perf: *mut SRT_TRACEBSTATS,
        clear: c_int,
        instantaneous: c_int,
    ) -> c_int;
    pub safe fn srt_getsockstate(u: SRTSOCKET) -> c_int;

    pub safe fn srt_epoll_create() -> c_int;
    pub fn srt_epoll_add_usock(eid: c_int, u: SRTSOCKET, events: *const c_int) -> c_int;
    pub safe fn srt_epoll_remove_usock(eid: c_int, u: SRTSOCKET) -> c_int;
    pub fn srt_epoll_uwait(
        eid: c_int,
        fds_set: *mut SRT_EPOLL_EVENT,
        fds_size: c_int,
        ms_timeout: i64,
    ) -> c_int;
    pub safe fn srt_epoll_release(eid: c_int) -> c_int;

    pub safe fn srt_getlasterror_str() -> *const c_char;
    pub fn srt_getlasterror(errno_loc: *mut c_int) -> c_int;
    pub safe fn srt_clearlasterror();
    pub safe fn srt_getrejectreason(sock: SRTSOCKET) -> c_int;
    pub safe fn srt_setrejectreason(sock: SRTSOCKET, value: c_int) -> c_int;
    pub safe fn srt_rejectreason_str(id: c_int) -> *const c_char;
}
