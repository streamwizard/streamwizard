use super::*;

/// What the session side did with one caller's queue, for the caller's
/// stats line and close line (its sender thread reads them). Atomics only:
/// the session task never waits for the thread.
#[derive(Debug, Default)]
pub(super) struct QueueCounters {
    /// Messages put in the queue.
    pub(super) queued: AtomicU64,
    /// Messages the full queue refused.
    pub(super) dropped_full: AtomicU64,
    /// A [`CloseReason`], set before the session drops the queue.
    pub(super) close_reason: AtomicU8,
}

impl QueueCounters {
    pub(super) fn set_close_reason(&self, reason: CloseReason) {
        self.close_reason.store(reason as u8, Ordering::Release);
    }

    pub(super) fn close_reason(&self) -> CloseReason {
        match self.close_reason.load(Ordering::Acquire) {
            1 => CloseReason::VideoOutage,
            2 => CloseReason::KeyMoved,
            3 => CloseReason::CodecChanged,
            4 => CloseReason::RelayFallback,
            5 => CloseReason::KeyRemoved,
            6 => CloseReason::StreamEnded,
            _ => CloseReason::SessionEnded,
        }
    }
}

/// One caller of a session: a sender thread and its queue.
#[derive(Debug)]
pub(super) struct Subscriber {
    pub(super) tx: SyncSender<Arc<[u8]>>,
    pub(super) peer: Option<SocketAddr>,
    pub(super) key: CallerKey,
    /// Receives from its entry point on (set there).
    pub(super) started: bool,
    /// Since when it waits for an entry point (attach, or the last drop).
    pub(super) waiting_since: Instant,
    pub(super) dropped: u64,
    pub(super) counters: Arc<QueueCounters>,
    /// Muxed output (SWIRL-185): the caller started at a keyframe and gets
    /// audio from the first PES with a PTS at or after this one (33 bits);
    /// `None` once it does.
    pub(super) audio_from: Option<u64>,
    /// The audio PES in progress is left out.
    pub(super) audio_dropping: bool,
}

/// A caller's lead (module docs): the messages from its first one on are
/// held until the first one is `lead` old, then sent at
/// [`LEAD_SEND_SPEED`] times real time (a message received `d` after the
/// first goes `d / speed` after the lead is up) until the sending has
/// caught up with the queue, `lead * speed / (speed - 1)` after the first
/// message. Then the hold ends and the caller is sent to as it comes.
#[derive(Debug)]
pub(super) struct LeadHold {
    pub(super) lead: Duration,
    /// Bytes held at most; more sends all held ones at once.
    pub(super) cap: usize,
    /// When the first message came (`None` before it).
    pub(super) since: Option<Instant>,
    /// Messages not sent yet, with the time they came.
    pub(super) held: VecDeque<(Instant, Arc<[u8]>)>,
    pub(super) bytes: usize,
    /// Most bytes held at once.
    pub(super) peak: usize,
    /// The cap was reached: everything goes at once.
    pub(super) rushed: bool,
}

/// How fast a caller's held stream goes out (module docs): fast enough to
/// catch up a 400 ms lead in 133 ms, no burst larger than the stream's own
/// (a keyframe comes from the muxer at once anyway).
pub(super) const LEAD_SEND_SPEED: u32 = 4;
/// Held messages that are due go out at most this many per
/// [`LEAD_DRAIN_GAP`] (about 170 Mbit/s): a whole held megabyte in one go
/// (the cap, or messages that were queued in one instant) overran the
/// receiver's UDP buffer under load, and what libsrt could not repair
/// within its latency was lost for good.
const LEAD_DRAIN_BATCH: usize = 16;
const LEAD_DRAIN_GAP: Duration = Duration::from_millis(1);

impl LeadHold {
    /// `None` for no lead.
    pub(super) fn new(lead: Duration) -> Option<Self> {
        (!lead.is_zero()).then(|| Self {
            lead,
            cap: Self::cap_for(lead),
            since: None,
            held: VecDeque::new(),
            bytes: 0,
            peak: 0,
            rushed: false,
        })
    }

    /// When the lead is up (`None` before the first message).
    pub(super) fn until(&self) -> Option<Instant> {
        self.since.map(|t| t + self.lead)
    }

    /// The lead at 20 Mbit/s, at least [`LEAD_CAP_MIN_BYTES`].
    pub(super) fn cap_for(lead: Duration) -> usize {
        let bytes = lead.as_millis() as u64 * LEAD_CAP_BYTES_PER_SEC / 1000;
        usize::try_from(bytes)
            .unwrap_or(usize::MAX)
            .max(LEAD_CAP_MIN_BYTES)
    }

    /// Holds `msg`, received at `now`. True when the cap is reached for the
    /// first time: from now on every held message is due at once.
    pub(super) fn hold(&mut self, msg: Arc<[u8]>, now: Instant) -> bool {
        self.since.get_or_insert(now);
        self.bytes += msg.len();
        self.peak = self.peak.max(self.bytes);
        self.held.push_back((now, msg));
        let rush = !self.rushed && self.bytes >= self.cap;
        self.rushed |= rush;
        rush
    }

    /// When the oldest held message is due (`None`: nothing held).
    pub(super) fn next_due(&self) -> Option<Instant> {
        let (since, until) = (self.since?, self.until()?);
        let &(at, _) = self.held.front()?;
        if self.rushed {
            return Some(at);
        }
        Some(until + at.saturating_duration_since(since) / LEAD_SEND_SPEED)
    }

    /// The oldest held message if it is due at `now`.
    pub(super) fn pop_due(&mut self, now: Instant) -> Option<Arc<[u8]>> {
        if self.next_due()? > now {
            return None;
        }
        let (_, msg) = self.held.pop_front()?;
        self.bytes -= msg.len();
        Some(msg)
    }

    /// Whether the lead is up (`now`) or the cap was reached.
    pub(super) fn sending(&self, now: Instant) -> bool {
        self.rushed || self.until().is_some_and(|t| now >= t)
    }
}

/// Sends one message; false when the caller is gone. A send timeout drops
/// the message (counted).
fn send_one(
    socket: &SrtSocket,
    msg: &[u8],
    stats: &ServerStats,
    (sent, timeouts): (&mut u64, &mut u64),
) -> bool {
    match socket.send(msg) {
        Ok(_) => {
            *sent += 1;
            inc(&stats.srt_messages_out);
            true
        }
        Err(e) if e.kind() == ErrorKind::Timeout => {
            *timeouts += 1;
            inc(&stats.srt_messages_dropped);
            true
        }
        Err(_) => false,
    }
}

/// libsrt drops what is unsent or undelivered when a live socket closes:
/// at a session end (the last of the stream, SWIRL-137) wait until the
/// caller has ACKed it, then its receive latency and [`PLAYOUT_SLACK`].
/// Bounded by that latency plus [`FLUSH_SLACK`], at most [`FLUSH_MAX`];
/// nothing when the caller is gone.
fn flush_before_close(socket: &SrtSocket) {
    let Ok(settings) = socket.settings() else {
        return;
    };
    let latency = settings.peer_latency;
    let until = Instant::now() + (latency + FLUSH_SLACK).min(FLUSH_MAX);
    loop {
        match socket.stats(false) {
            Ok(s) if s.pkt_snd_buf == 0 => break,
            Ok(_) if Instant::now() < until => std::thread::sleep(Duration::from_millis(5)),
            Ok(_) => return,
            // The caller is gone: nothing more to deliver.
            Err(_) => return,
        }
    }
    let playout = latency + PLAYOUT_SLACK;
    std::thread::sleep(playout.min(until.saturating_duration_since(Instant::now())));
}

/// How much later than its latency a caller may still hand the last message
/// to its reader. Its clock starts when it handled the handshake: late on a
/// busy machine, by 40 ms in a test, and by as much for every message after.
const PLAYOUT_SLACK: Duration = Duration::from_millis(250);
const FLUSH_SLACK: Duration = Duration::from_millis(500);
const FLUSH_MAX: Duration = Duration::from_secs(3);

/// Sends what the lead still holds at a session end at its usual pace
/// (faster than real time, in [`LEAD_DRAIN_BATCH`]es); false when the
/// caller went away.
fn send_held_tail(
    socket: &SrtSocket,
    h: &mut LeadHold,
    stats: &ServerStats,
    counts: (&mut u64, &mut u64),
) -> bool {
    let (sent, timeouts) = counts;
    let mut batch = 0;
    while let Some(due) = h.next_due() {
        std::thread::sleep(due.saturating_duration_since(Instant::now()));
        let Some(m) = h.pop_due(Instant::now()) else {
            break;
        };
        if !send_one(socket, &m, stats, (&mut *sent, &mut *timeouts)) {
            return false;
        }
        batch += 1;
        if batch == LEAD_DRAIN_BATCH {
            batch = 0;
            std::thread::sleep(LEAD_DRAIN_GAP);
        }
    }
    true
}

/// The sender thread of one caller: sends what the session queues until
/// the session drops the queue or the caller goes away, the first `lead`
/// of it held and then sent faster than real time until it has caught up
/// ([`LeadHold`]), and logs its stats every `stats_every` while it sends
/// (see the module docs). Returns why it ended (the session's
/// [`CloseReason`] when it dropped the queue). The socket closes when the
/// caller's thread ends.
pub(super) fn send_loop(
    socket: &SrtSocket,
    rx: &Receiver<Arc<[u8]>>,
    counters: &QueueCounters,
    (session, peer, stats): (RouteOwner, Option<SocketAddr>, &ServerStats),
    stats_every: Duration,
    lead: Duration,
) -> (&'static str, u64) {
    let (mut sent, mut taken, mut timeouts) = (0u64, 0u64, 0u64);
    let mut next_log = Instant::now() + stats_every;
    // Queued and taken at the last stats line: no line while idle.
    let mut logged = (0u64, 0u64);
    let mut hold = LeadHold::new(lead);
    let lead_ms = lead.as_millis() as u64;
    // The next batch of held messages may go out from here.
    let mut drain_from = Instant::now();
    loop {
        let now = Instant::now();
        let mut wait = next_log.saturating_duration_since(now).min(STATE_POLL);
        if let Some(due) = hold.as_ref().and_then(LeadHold::next_due) {
            wait = wait.min(due.max(drain_from).saturating_duration_since(now));
        }
        match rx.recv_timeout(wait) {
            Ok(msg) => {
                taken += 1;
                match &mut hold {
                    Some(h) => {
                        if h.hold(msg, Instant::now()) {
                            warn!(session = %session, peer = ?peer, lead_ms, cap_bytes = h.cap, "SRT output: caller lead buffer full; sending the held stream at once");
                        }
                    }
                    None => {
                        if !send_one(socket, &msg, stats, (&mut sent, &mut timeouts)) {
                            return ("caller disconnected", sent);
                        }
                    }
                }
            }
            // A caller waiting for a keyframe sends nothing: a closed or
            // vanished one would hold its cap slot until the next one.
            Err(RecvTimeoutError::Timeout) if socket.state() != SocketState::Connected => {
                return ("caller disconnected", sent);
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                let reason = counters.close_reason();
                // The phone stopped the stream (SWIRL-137): the held lead
                // is its end, send it before closing.
                if reason == CloseReason::StreamEnded
                    && let Some(h) = &mut hold
                    && !send_held_tail(socket, h, stats, (&mut sent, &mut timeouts))
                {
                    return ("caller disconnected", sent);
                }
                if reason == CloseReason::StreamEnded && sent > 0 {
                    flush_before_close(socket);
                }
                return (reason.as_str(), sent);
            }
        }
        let now = Instant::now();
        if let Some(h) = &mut hold {
            let mut batch = 0;
            while now >= drain_from && batch < LEAD_DRAIN_BATCH {
                let Some(m) = h.pop_due(now) else { break };
                if !send_one(socket, &m, stats, (&mut sent, &mut timeouts)) {
                    return ("caller disconnected", sent);
                }
                batch += 1;
            }
            if batch == LEAD_DRAIN_BATCH {
                drain_from = now + LEAD_DRAIN_GAP;
            }
            if h.sending(now) && h.held.is_empty() {
                let since = h.since.unwrap_or(now);
                info!(
                    session = %session,
                    peer = ?peer,
                    lead_ms,
                    held_peak_bytes = h.peak,
                    caught_up_ms = now.saturating_duration_since(since).as_millis() as u64,
                    messages = sent,
                    "SRT output: caller lead sent, live from here"
                );
                hold = None;
            }
        }
        if now < next_log {
            continue;
        }
        next_log = now + stats_every;
        let queued = counters.queued.load(Ordering::Relaxed);
        if (queued, taken) == logged
            || !tracing::enabled!(target: CALLER_STATS_TARGET, tracing::Level::DEBUG)
        {
            continue;
        }
        logged = (queued, taken);
        // Instantaneous buffer figures; the window counters (drops,
        // retransmits) cover the time since the last line.
        let srt = socket.stats(true).ok();
        let s = srt.unwrap_or_default();
        debug!(
            target: CALLER_STATS_TARGET,
            session = %session,
            peer = ?peer,
            queued,
            sent,
            dropped_queue_full = counters.dropped_full.load(Ordering::Relaxed),
            dropped_send_timeout = timeouts,
            queue_depth = queued.saturating_sub(taken),
            lead_held = hold.as_ref().map_or(0, |h| h.held.len()),
            srt_stats = srt.is_some(),
            snd_buf_pkts = s.pkt_snd_buf,
            snd_buf_bytes = s.byte_snd_buf,
            snd_buf_ms = s.ms_snd_buf,
            snd_drop_pkts = s.pkt_snd_drop,
            snd_drop_total = s.pkt_snd_drop_total,
            retrans_pkts = s.pkt_retrans,
            flight_pkts = s.pkt_flight_size,
            rtt_ms = s.ms_rtt,
            send_mbps = s.mbps_send_rate,
            "SRT output: caller stats"
        );
    }
}
