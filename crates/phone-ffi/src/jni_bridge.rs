//! JNI exports for `com.streamwizard.irl.net.NativeSender` (Android).
//!
//! Kotlin hands encoded frames to the Rust [`Sender`], which owns the UDP
//! socket and the protocol state on its own thread and calls back into
//! Kotlin for state, stats and `FEEDBACK`. The exact Kotlin declarations
//! are in `crates/phone-ffi/README.md`.
//!
//! Rules every export follows:
//!
//! - No panic crosses JNI: each body runs in `catch_unwind`; a panic
//!   becomes an `IllegalStateException`.
//! - Errors are Java exceptions with messages that never contain the
//!   secret: `IllegalArgumentException` for bad frames,
//!   `IllegalStateException` for everything in `nativeCreate`.
//! - A handle is an id into a table ([`crate::handles`]), so a stale handle
//!   is harmless.

use std::net::{SocketAddr, ToSocketAddrs};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use jni::JNIEnv;
use jni::JavaVM;
use jni::objects::{
    GlobalRef, JByteArray, JByteBuffer, JClass, JIntArray, JMethodID, JObject, JString,
};
use jni::signature::{Primitive, ReturnType};
use jni::sys::{JNI_FALSE, JNI_TRUE, jboolean, jint, jlong, jlongArray, jvalue};
use protocol::{FrameType, ReliabilityConfig, SESSION_SECRET_LEN};
use sender::{
    AddLinkError, BitrateLimits, Callbacks, FrameTraceConfig, LinkKind, LinkStats, PowerConfig,
    SendError, Sender, SenderConfig, State, Stats,
};
use zeroize::Zeroizing;

use crate::handles::Handles;
use crate::links::{self, LinkNets};
use crate::log;

mod args;
mod create_call;
mod denoise_ops;
mod jni_callbacks;
mod link_ops;
mod net_test_ops;
mod panic_report;
mod plumbing;
mod privacy_ops;

pub use args::{
    CreateArgs, CreateError, MAX_BITRATE_KBPS, buffer_range, frame_type, parse_bitrate,
    parse_create, parse_power,
};
use create_call::{CreateCall, FirstLink, create};
use jni_callbacks::JniCallbacks;
pub use jni_callbacks::stats_values;
use link_ops::{add_link, int_array, rebind_link, remove_link, set_link_shares};
use plumbing::{Fail, get_string, guard, illegal_argument, illegal_state, take_secret};

/// A running sender and the network handles of its links (SWIRL-35).
pub struct SenderEntry {
    pub sender: Sender,
    pub nets: LinkNets,
}

static SENDERS: Handles<SenderEntry> = Handles::new();

/// `nativeSetFrameTraceDir`: senders created from now on write their frame
/// trace there (SWIRL-194); `None` (the default) is off.
static FRAME_TRACE_DIR: Mutex<Option<PathBuf>> = Mutex::new(None);

/// The directory set by `nativeSetFrameTraceDir`, if any.
pub fn frame_trace_dir() -> Option<PathBuf> {
    FRAME_TRACE_DIR
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

/// Sets (or with `None` clears) the frame trace directory for the senders
/// created from now on.
pub fn set_frame_trace_dir(dir: Option<PathBuf>) {
    *FRAME_TRACE_DIR
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = dir;
}

/// The frame trace part of a new sender's config, and logs where it goes
/// (once per sender, so the file can be found for `adb pull`).
fn frame_trace_for_new_sender() -> Option<FrameTraceConfig> {
    frame_trace_dir().map(FrameTraceConfig::new)
}

fn log_frame_trace(sender: &Sender) {
    if let Some(p) = sender.frame_trace_path() {
        log::warn(&format!("frame trace on: {}", p.display()));
    }
    if let Some(e) = sender.frame_trace_error() {
        log::warn(&format!("frame trace could not be created: {e}"));
    }
}

// ---------------------------------------------------------------------------
// Exports

/// `nativeCreate(sessionIdHex: String, secret: ByteArray, host: String,
/// port: Int, latencyMs: Int, startBitrateKbps: Int, minBitrateKbps: Int,
/// maxBitrateKbps: Int, callbacks: NativeSender.Callbacks): Long`
///
/// The bitrates are the video encoder's bitrate now (the start bitrate, or
/// the current one after a session switch), the floor and the streamer's
/// maximum, in kbit/s (`0 < min <= start <= max`). Targets reported through
/// `onBitrateTarget` stay within min and max.
///
/// Starts a sender and returns its handle (> 0), or 0 with an
/// `IllegalStateException` pending. The secret array is zero-filled before
/// this returns, also on error. Callbacks may start (`onState(0)`) before
/// it returns. Its one link is link 0, kind Wi-Fi, on the default network
/// (as before SWIRL-35); `nativeCreateLinked` names the first link.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeCreate<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    session_id_hex: JString<'l>,
    secret: JByteArray<'l>,
    host: JString<'l>,
    port: jint,
    latency_ms: jint,
    start_bitrate_kbps: jint,
    min_bitrate_kbps: jint,
    max_bitrate_kbps: jint,
    callbacks: JObject<'l>,
) -> jlong {
    let call = CreateCall {
        session_id_hex,
        secret,
        host,
        port,
        latency_ms,
        bitrate: (start_bitrate_kbps, min_bitrate_kbps, max_bitrate_kbps),
        first: FirstLink {
            id: 0,
            kind: LinkKind::Wifi as jint,
            net: 0,
        },
        power: (PowerConfig::default(), false),
        callbacks,
    };
    create(&mut env, call)
}

/// `nativeCreateLinked(sessionIdHex, secret, host, port, latencyMs,
/// startBitrateKbps, minBitrateKbps, maxBitrateKbps, linkId: Int,
/// linkKind: Int, networkHandle: Long, linkProbeIntervalMs: Int,
/// audioCopies: Boolean, wakeQuantumUs: Int, standbySilent: Boolean,
/// callbacks): Long` (SWIRL-35)
///
/// `nativeCreate` with the first link named: its id (0..=255), its
/// `LinkKind` wire value (1 Wi-Fi, 2 cellular, 3 Ethernet, 255 other) and
/// the `Network.getNetworkHandle()` its sockets bind to (0: unbound, the
/// default network). `host`/`port` are this link's ingest address and the
/// default of later links. A bad id or kind is an `IllegalStateException`
/// like every other create error.
///
/// The power test switches (SWIRL-476, [`PowerConfig`]; normal: 100,
/// true, 2000) are clamped to 100..=5000 ms and 0..=20000 µs, with one
/// warning if any was out of range. `standbySilent` (SWIRL-477 spike,
/// normal false): the standby links send nothing while the primary is
/// healthy.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeCreateLinked<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    session_id_hex: JString<'l>,
    secret: JByteArray<'l>,
    host: JString<'l>,
    port: jint,
    latency_ms: jint,
    start_bitrate_kbps: jint,
    min_bitrate_kbps: jint,
    max_bitrate_kbps: jint,
    link_id: jint,
    link_kind: jint,
    network_handle: jlong,
    link_probe_interval_ms: jint,
    audio_copies: jboolean,
    wake_quantum_us: jint,
    standby_silent: jboolean,
    callbacks: JObject<'l>,
) -> jlong {
    let call = CreateCall {
        session_id_hex,
        secret,
        host,
        port,
        latency_ms,
        bitrate: (start_bitrate_kbps, min_bitrate_kbps, max_bitrate_kbps),
        first: FirstLink {
            id: link_id,
            kind: link_kind,
            net: network_handle,
        },
        power: parse_power(
            link_probe_interval_ms,
            audio_copies != JNI_FALSE,
            wake_quantum_us,
            standby_silent != JNI_FALSE,
        ),
        callbacks,
    };
    create(&mut env, call)
}

/// `nativeSetFrameTraceDir(dir: String?)`: senders created after this call
/// write a per-frame timing trace into `dir` (an app-private directory;
/// created if missing), one file per sender; `null` turns it off for the
/// next ones. A sender already running keeps what it started with. Debug
/// tool (SWIRL-194): the file holds frame types, timestamps and sizes, no
/// media bytes and no secret. The path of each file is logged once
/// (logcat tag `swl-native`).
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeSetFrameTraceDir<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    dir: JString<'l>,
) {
    guard(&mut env, (), |env| {
        let dir = if dir.is_null() {
            None
        } else {
            let s = get_string(env, &dir, "dir")?;
            (!s.is_empty()).then(|| PathBuf::from(s))
        };
        set_frame_trace_dir(dir);
        Ok(())
    });
}

/// `nativeSendFrame(handle: Long, frameType: Int, captureTsUs: Long,
/// data: ByteBuffer, offset: Int, length: Int): Boolean`
///
/// Queues `length` bytes at `offset` of the **direct** buffer `data`
/// (offset relative to the buffer's start, i.e. pass `position()` and
/// `remaining()`). One copy, no JNI array copy. `true` when queued, `false`
/// when dropped (queue full, not connected yet, gated after a drop, stopped,
/// or an unknown handle). `IllegalArgumentException` for a non-direct
/// buffer, a bad range, an unknown frame type, a negative timestamp or an
/// empty or oversized frame.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeSendFrame<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
    frame_type_value: jint,
    capture_ts_us: jlong,
    data: JByteBuffer<'l>,
    offset: jint,
    length: jint,
) -> jboolean {
    guard(&mut env, JNI_FALSE, |env| {
        let Some(entry) = SENDERS.get(handle) else {
            return Ok(JNI_FALSE);
        };
        let sender = &entry.sender;
        let ft = frame_type(frame_type_value)
            .ok_or_else(|| illegal_argument(format!("unknown frame type {frame_type_value}")))?;
        let ts = u64::try_from(capture_ts_us)
            .map_err(|_| illegal_argument("captureTsUs must not be negative"))?;
        if data.is_null() {
            return Err(illegal_argument("data is null"));
        }
        let (addr, capacity) = match (
            env.get_direct_buffer_address(&data),
            env.get_direct_buffer_capacity(&data),
        ) {
            (Ok(a), Ok(c)) if !a.is_null() => (a, c),
            _ => return Err(illegal_argument("data must be a direct ByteBuffer")),
        };
        let (offset, length) = buffer_range(capacity, offset, length)
            .ok_or_else(|| illegal_argument("offset/length outside the buffer"))?;
        // SAFETY: `addr` is the start of the direct buffer's memory
        // (`capacity` bytes) and `offset + length <= capacity`. The local
        // ref `data` keeps the buffer reachable, so its memory stays
        // allocated for this call; the sender copies the bytes before
        // returning. The Kotlin contract (EncodedFrame) is that the bytes
        // are not modified while a sink reads them.
        let bytes = unsafe { std::slice::from_raw_parts(addr.add(offset), length) };
        match sender.send_frame(ft, ts, bytes) {
            Ok(outcome) => Ok(if outcome.is_queued() {
                JNI_TRUE
            } else {
                JNI_FALSE
            }),
            Err(e @ (SendError::Empty | SendError::TooLarge(_))) => {
                Err(illegal_argument(e.to_string()))
            }
        }
    })
}

/// `nativeStats(handle: Long): LongArray` in `Stats::FIELDS` order (see
/// the README). `IllegalStateException` for an unknown handle.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeStats<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
) -> jlongArray {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let entry = SENDERS
            .get(handle)
            .ok_or_else(|| illegal_state("unknown or destroyed sender handle"))?;
        let values = stats_values(&entry.sender.stats());
        let array = env.new_long_array(values.len() as jint)?;
        env.set_long_array_region(&array, 0, &values)?;
        Ok(array.into_raw())
    })
}

/// `nativeDestroy(handle: Long)`: stops the sender and joins its threads
/// (up to about 100 ms; the last callback is `onState(3)`), which detaches
/// the sender thread and deletes the callbacks' global ref. Unknown and
/// already destroyed handles are a no-op. From inside a callback it only
/// signals the stop.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeDestroy<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
) {
    guard(&mut env, (), |_| {
        if let Some(entry) = SENDERS.remove(handle) {
            entry.sender.stop();
        }
        Ok(())
    });
}

/// `nativeSkipEnd(handle: Long)` (SWIRL-137): no session-end message from
/// this sender, also not from `nativeDestroy` (a session switch: the next
/// session takes the output over). Unknown handles are a no-op.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeSkipEnd<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
) {
    guard(&mut env, (), |_| {
        if let Some(entry) = SENDERS.get(handle) {
            entry.sender.skip_end();
        }
        Ok(())
    });
}

/// `nativeEnd(handle: Long): Boolean` (SWIRL-137): tells the ingest the
/// stream ended (`Sender::end`) so it ends the session at once; the sender
/// keeps running until `nativeDestroy`. Never blocks; idempotent. False
/// for an unknown handle or a stopped sender.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeEnd<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
) -> jboolean {
    guard(&mut env, JNI_FALSE, |_| {
        Ok(match SENDERS.get(handle) {
            Some(entry) if entry.sender.end() => JNI_TRUE,
            _ => JNI_FALSE,
        })
    })
}

/// `nativeResetLatency(handle: Long): Boolean` (SWIRL-391): asks the
/// ingest to set the start delay again (`Sender::reset_latency`). Never
/// blocks. False for an unknown handle or a stopped sender.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeResetLatency<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
) -> jboolean {
    guard(&mut env, JNI_FALSE, |_| {
        Ok(match SENDERS.get(handle) {
            Some(entry) if entry.sender.reset_latency() => JNI_TRUE,
            _ => JNI_FALSE,
        })
    })
}

/// `nativeAddLink(handle: Long, linkId: Int, linkKind: Int,
/// networkHandle: Long, host: String?, port: Int): Int` (SWIRL-35)
///
/// Adds a link to a running sender: a new socket bound to the network
/// `networkHandle` (0: unbound, the default network), announced to the
/// ingest; it gets video only after its first probe round trip.
/// `host`/`port`: this link's own ingest address; a null or empty host =
/// the sender's. Blocks for DNS (a name) and the socket setup: call off
/// the main thread. Returns 0 added, 1 the id exists, 2 too many links
/// (8), 3 the socket could not be set up (e.g. the network is gone), 4 the
/// sender stopped or the handle is unknown, 5 the host did not resolve,
/// 6 no receive thread. `IllegalArgumentException` for an id outside
/// 0..=255, an unknown kind or a bad port. Never logs the host or address.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeAddLink<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
    link_id: jint,
    link_kind: jint,
    network_handle: jlong,
    host: JString<'l>,
    port: jint,
) -> jint {
    guard(&mut env, links::ADD_STOPPED, |env| {
        let id = links::link_id(link_id).map_err(|e| illegal_argument(e.to_string()))?;
        let kind = links::link_kind(link_kind).map_err(|e| illegal_argument(e.to_string()))?;
        let host = if host.is_null() {
            None
        } else {
            Some(get_string(env, &host, "host")?)
        };
        let remote = match links::link_remote(host.as_deref(), port) {
            Ok(r) => r,
            Err(links::LinkArgError::Resolve) => return Ok(links::ADD_RESOLVE),
            Err(e) => return Err(illegal_argument(e.to_string())),
        };
        let Some(entry) = SENDERS.get(handle) else {
            return Ok(links::ADD_STOPPED);
        };
        Ok(add_link(
            &entry,
            id,
            kind,
            links::net_handle(network_handle),
            remote,
            links::bind_to_network,
        ))
    })
}

/// `nativeRemoveLink(handle: Long, linkId: Int): Boolean` (SWIRL-35):
/// removes a link (its socket closes). False for an unknown handle or
/// link, and for the last link (a sender always keeps one).
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeRemoveLink<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
    link_id: jint,
) -> jboolean {
    guard(&mut env, JNI_FALSE, |_| {
        let (Some(entry), Ok(id)) = (SENDERS.get(handle), links::link_id(link_id)) else {
            return Ok(JNI_FALSE);
        };
        Ok(if remove_link(&entry, id) {
            JNI_TRUE
        } else {
            JNI_FALSE
        })
    })
}

/// `nativeRebindLink(handle: Long, linkId: Int, networkHandle: Long):
/// Boolean` (SWIRL-35): moves a link to a new socket bound to
/// `networkHandle` (e.g. a new `Network` object of the same transport; 0 =
/// unbound) and announces it from there. Asynchronous; if the new socket
/// cannot be set up the link keeps its old one. False for an unknown
/// handle or link.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeRebindLink<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
    link_id: jint,
    network_handle: jlong,
) -> jboolean {
    guard(&mut env, JNI_FALSE, |_| {
        let (Some(entry), Ok(id)) = (SENDERS.get(handle), links::link_id(link_id)) else {
            return Ok(JNI_FALSE);
        };
        Ok(
            if rebind_link(&entry, id, links::net_handle(network_handle)) {
                JNI_TRUE
            } else {
                JNI_FALSE
            },
        )
    })
}

/// `nativeSetLinkShares(handle: Long, linkIds: IntArray, shares: IntArray):
/// Boolean` (SWIRL-212): manual link shares, `shares[i]` (0..=100, only the
/// ratio counts) for `linkIds[i]` (0..=255, each once): the video is split
/// per packet by the shares of the alive links; an id without a share, or
/// share 0, gets no video; with no alive link with a share the failover
/// rule holds. Empty arrays: back to the automatic split (SWIRL-37). Applies from the next
/// packets on, also to links added later (shares go by id); never blocks.
/// False (no exception) for a null array, arrays of different lengths, an
/// id or share out of range, an id twice, an unknown handle or a stopped
/// sender.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeSetLinkShares<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
    link_ids: JIntArray<'l>,
    shares: JIntArray<'l>,
) -> jboolean {
    guard(&mut env, JNI_FALSE, |env| {
        let (Some(ids), Some(values)) = (int_array(env, &link_ids)?, int_array(env, &shares)?)
        else {
            return Ok(JNI_FALSE);
        };
        let (Some(pairs), Some(entry)) = (links::link_shares(&ids, &values), SENDERS.get(handle))
        else {
            return Ok(JNI_FALSE);
        };
        Ok(if set_link_shares(&entry, &pairs) {
            JNI_TRUE
        } else {
            JNI_FALSE
        })
    })
}

/// `nativeSetLinkLimits(handle: Long, linkIds: IntArray, limits: IntArray,
/// whenAlone: Int): Boolean` (SWIRL-37): per-link limits, `limits[i]`
/// (0..=100 %, the most of the video bytes link `linkIds[i]` may carry
/// under the automatic split; 100: none; 0: no video) and `whenAlone`
/// (0 use fully, 1 keep the limit: the bitrate is capped while the alive
/// links' limits add up to less than 100 %). Empty arrays: no limits.
/// Applies from the next packets on, also to links added later (limits go
/// by id); never blocks. False (no exception) for a null array, arrays of
/// different lengths, a value out of range, an id twice, an unknown handle
/// or a stopped sender.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeSetLinkLimits<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
    link_ids: JIntArray<'l>,
    limits: JIntArray<'l>,
    when_alone: jint,
) -> jboolean {
    guard(&mut env, JNI_FALSE, |env| {
        let (Some(ids), Some(values)) = (int_array(env, &link_ids)?, int_array(env, &limits)?)
        else {
            return Ok(JNI_FALSE);
        };
        let (Some((pairs, when)), Some(entry)) = (
            links::link_limits(&ids, &values, when_alone),
            SENDERS.get(handle),
        ) else {
            return Ok(JNI_FALSE);
        };
        Ok(if entry.sender.set_link_limits(&pairs, when) {
            JNI_TRUE
        } else {
            JNI_FALSE
        })
    })
}

/// `nativeLinkStats(handle: Long): LongArray` (SWIRL-35): the per-link
/// numbers, `LINK_STATS_LEN` (35) values per link (README "Link stats
/// layout"), as `onLinkStats` delivers them. `IllegalStateException` for
/// an unknown handle.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeLinkStats<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
) -> jlongArray {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let entry = SENDERS
            .get(handle)
            .ok_or_else(|| illegal_state("unknown or destroyed sender handle"))?;
        let values = links::link_stats_values(&entry.sender.link_stats());
        let array = env.new_long_array(values.len() as jint)?;
        env.set_long_array_region(&array, 0, &values)?;
        Ok(array.into_raw())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    mod parse;
    mod running;

    /// The README's stats table (the contract for Kotlin) is in sync.
    #[test]
    fn readme_documents_the_stats_layout() {
        let readme = include_str!("../README.md");
        let rows: Vec<(usize, &str)> = readme
            .lines()
            .filter_map(|l| {
                let mut cells = l.split('|').map(str::trim).filter(|c| !c.is_empty());
                let index = cells.next()?.parse().ok()?;
                Some((index, cells.next()?))
            })
            .collect();
        let want: Vec<(usize, &str)> = Stats::FIELDS.iter().copied().enumerate().collect();
        assert_eq!(rows, want);
    }
}
