use super::*;

/// Video outage tracking of a relayed output for one message (SWIRL-164,
/// module docs), by arrival time: SRT delivers the messages with the
/// sender's timing (TSBPD), and the arrival time needs no PES parsing of
/// every packet and has no timestamp wraps or discontinuities to handle.
///
/// An outage starts when payload of another elementary stream (audio) has
/// kept arriving for more than the threshold without payload on the video
/// PID: measured from the first such message after the last video payload,
/// so a stall of everything (this thread, or the network) followed by a
/// burst is not one. Never for a program without video, before the first
/// video payload, or on messages that are not whole TS packets. Both modes
/// log and count it; `close` closes every caller. It ends with the next
/// video payload. Returns whether waiting callers must keep waiting (in
/// an outage in `close` mode).
pub(super) fn relay_outage(
    p: &mut Passthrough,
    outage: &mut VideoOutage,
    subscribers: &mut Vec<Subscriber>,
    session: RouteOwner,
    scan: &crate::ts_gate::Scan,
    now: Instant,
) -> bool {
    let mode = outage.config.mode;
    let o = &mut p.outage;
    if !scan.aligned || p.gate.audio_only() {
        // Nothing to measure: the join rules for such streams apply.
        if o.since.take().is_some() {
            info!(
                session = %session,
                mode = mode.as_str(),
                "SRT output: video outage ends, the stream has no video PID to wait for"
            );
        }
        *o = RelayOutage::default();
        return false;
    }
    if scan.video_payload {
        if let Some(since) = o.since.take() {
            info!(
                session = %session,
                outage_ms = now.saturating_duration_since(since).as_millis() as u64,
                keyframe = scan.rai.is_some(),
                mode = mode.as_str(),
                callers = subscribers.len(),
                "SRT output: video is back"
            );
            if mode.closes_relayed() {
                // Their wait for a random access point starts now: the
                // gate's bound must not run out on the outage.
                for s in subscribers.iter_mut().filter(|s| !s.started) {
                    s.waiting_since = s.waiting_since.max(now);
                }
            }
        }
        o.last_video = Some(now);
        o.audio_since = None;
        return false;
    }
    if o.since.is_some() {
        return mode.closes_relayed();
    }
    let Some(last) = o.last_video else {
        return false;
    };
    if !scan.other_payload {
        return false;
    }
    let from = *o.audio_since.get_or_insert(now);
    if now.saturating_duration_since(from) <= outage.config.threshold {
        return false;
    }
    o.since = Some(last);
    outage.count += 1;
    info!(
        session = %session,
        without_video_ms = now.saturating_duration_since(last).as_millis() as u64,
        mode = mode.as_str(),
        callers = subscribers.len(),
        "SRT output: video outage, audio goes on without video"
    );
    if mode.closes_relayed() {
        // Dropping a subscriber's queue ends its sender thread, which
        // closes the socket.
        for s in subscribers.drain(..) {
            s.counters.set_close_reason(CloseReason::VideoOutage);
        }
        return true;
    }
    false
}

/// PTS and PCR base are 33 bits on the wire.
pub(super) const PTS_MASK: u64 = (1 << 33) - 1;

/// `msgs` without the audio PES before the caller's [`Subscriber::audio_from`]
/// (whole PES: their packets go, PSI, video and PCR-only packets stay; the
/// audio PID's continuity counter starts at the first one the caller gets).
/// Clears `audio_from` at the first audio PES it keeps.
fn audio_start(s: &mut Subscriber, msgs: &[Arc<[u8]>]) -> Vec<Arc<[u8]>> {
    let mut kept: Vec<u8> = Vec::with_capacity(msgs.iter().map(|m| m.len()).sum());
    for m in msgs {
        for p in m.chunks(TS_PACKET_LEN) {
            let pid = p
                .get(1..3)
                .map(|b| (u16::from(b[0] & 0x1f) << 8) | u16::from(b[1]));
            if pid != Some(PID_AUDIO) || s.audio_from.is_none() {
                kept.extend_from_slice(p);
                continue;
            }
            if p[1] & 0x40 != 0 {
                let from = s.audio_from.unwrap_or(0);
                // At or after `from`, modulo 2^33.
                s.audio_dropping =
                    pes_pts(p).is_some_and(|pts| (pts.wrapping_sub(from) & PTS_MASK) >= 1 << 32);
                if !s.audio_dropping {
                    s.audio_from = None;
                    kept.extend_from_slice(p);
                }
            } else if !s.audio_dropping {
                kept.extend_from_slice(p);
            }
        }
    }
    kept.chunks(MESSAGE_LEN).map(Arc::from).collect()
}

/// The PTS of the PES that starts in TS packet `p`.
pub(super) fn pes_pts(p: &[u8]) -> Option<u64> {
    let mut pos = 4;
    if p.get(3)? & 0x20 != 0 {
        pos += 1 + usize::from(*p.get(4)?);
    }
    let h = p.get(pos..pos + 14)?;
    if h[..3] != [0, 0, 1] || h[7] & 0x80 == 0 {
        return None;
    }
    let b = &h[9..14];
    Some(
        (u64::from(b[0] >> 1) & 0x07) << 30
            | u64::from(b[1]) << 22
            | u64::from(b[2] >> 1) << 15
            | u64::from(b[3]) << 7
            | u64::from(b[4] >> 1),
    )
}

/// Queues `chunks` for every started caller; waiting callers start as
/// `join` says. A caller whose queue is full loses the rest of the message
/// and waits for the next entry point again, so it never decodes a broken
/// GOP. Returns (callers started by `Join::Here`, callers started because
/// their wait passed `Join::WaitUpTo`).
pub(super) fn fan_out(
    subscribers: &mut Vec<Subscriber>,
    chunks: &[Arc<[u8]>],
    join: Join<'_>,
    now: Instant,
    (session, stats, drop_log): (RouteOwner, &ServerStats, &mut LogLimiter),
) -> (u64, u64) {
    let (mut joined, mut timed_out) = (0, 0);
    subscribers.retain_mut(|s| {
        let msgs = if s.started {
            chunks
        } else {
            match join {
                Join::Here(first, audio_from) => {
                    joined += 1;
                    s.audio_from = audio_from;
                    s.audio_dropping = false;
                    first
                }
                Join::WaitUpTo(bound) if now.saturating_duration_since(s.waiting_since) >= bound => {
                    timed_out += 1;
                    chunks
                }
                _ => return true,
            }
        };
        s.started = true;
        let filtered;
        let msgs = if s.audio_from.is_some() {
            filtered = audio_start(s, msgs);
            &filtered[..]
        } else {
            msgs
        };
        for c in msgs {
            match s.tx.try_send(c.clone()) {
                Ok(()) => {
                    s.counters.queued.fetch_add(1, Ordering::Relaxed);
                }
                Err(TrySendError::Full(_)) => {
                    s.counters.dropped_full.fetch_add(1, Ordering::Relaxed);
                    s.started = false;
                    s.waiting_since = now;
                    s.dropped += 1;
                    add(&stats.srt_messages_dropped, 1);
                    if drop_log.allow(now) {
                        warn!(session = %session, peer = ?s.peer, dropped = s.dropped, "SRT output: caller too slow, queue full; waiting for the next keyframe");
                    }
                    break;
                }
                Err(TrySendError::Disconnected(_)) => return false,
            }
        }
        true
    });
    (joined, timed_out)
}
