//! The front's tables and per-datagram work, under the front's one lock.

use std::net::Ipv4Addr;
use std::sync::atomic::AtomicU64;

use srtla::ack::AckBatch;
use srtla::packet::encode_ack;
use srtla::registry::{DropReason, Event, GroupEnd, Link, Outcome, Removed};
use srtla::reorder::{Pushed, ReorderBuffer};
use srtla::route::{ReturnPath, Route};
use srtla::{LinkId, srt};

use tracing::debug;

use super::*;
use crate::ratelimit::{InvalidLimiter, RateLimit};
use crate::server::{StatsSnapshot, inc};

mod session;

/// Packets per second forwarded for a group that is not yet an authorized
/// session and not yet claimed (§4.7 rule 5; a handshake needs four).
const PENDING_PPS: u32 = 200;
/// Registry timeouts, gauges and the drop summary.
const POLL_EVERY: Duration = Duration::from_secs(1);
const SUMMARY_EVERY: Duration = Duration::from_secs(10);
/// Budget per source for datagrams that are not from a registered link
/// (§4.7 rule 4).
const UNKNOWN_LIMIT: RateLimit = RateLimit {
    burst: 20,
    per_second: 5.0,
};
const SRT_HANDSHAKE: u16 = 0;

/// INFO for an authorized group, DEBUG for a pending one: anyone can make
/// pending groups, so their churn stays out of the default log.
macro_rules! group_log {
    ($authorized:expr, $($t:tt)*) => {
        if $authorized { info!($($t)*) } else { debug!($($t)*) }
    };
}

pub(super) struct Group {
    socket: Arc<UdpSocket>,
    port: u16,
    task: Option<AbortHandle>,
    /// Authorized sessions of the group: a reconnect can be authorized
    /// before the old session ended. 0: pending.
    authorized_sessions: u32,
    pub(super) created: Instant,
    pub(super) reorder: Option<ReorderBuffer>,
    route: ReturnPath,
    acks: HashMap<LinkId, AckBatch>,
    /// Initial sequence number of the last handshake seen.
    isn: Option<u32>,
    /// Start and count of the pending-forwarding window.
    window: (Instant, u32),
    /// Newest [`FrontGroup`] of the group; 0: none since the last session
    /// ended, so the pending rate cap applies.
    claim: u64,
    /// Link packets and bytes at the last report.
    pub(super) reported: HashMap<LinkId, (u64, u64)>,
}

pub(super) struct State {
    me: Weak<SrtlaFront>,
    public: Arc<UdpSocket>,
    target: Option<SocketAddr>,
    pub(super) registry: Registry,
    pub(super) link_stale: Duration,
    pub(super) groups: HashMap<GroupNum, Group>,
    pub(super) ports: HashMap<u16, GroupNum>,
    /// After [`Self::clear`]: no new group, no new reader task.
    stopped: bool,
    log: LogLimiter,
    limiter: InvalidLimiter,
    /// SRT latency for the reorder buffers; `None`: reorder off.
    reorder: Option<Duration>,
    timer_at: Instant,
    next_poll: Instant,
    summary: (Instant, StatsSnapshot),
    next_claim: u64,
    stats: Arc<ServerStats>,
}

impl State {
    pub(super) fn new(
        me: Weak<SrtlaFront>,
        public: Arc<UdpSocket>,
        registry: Registry,
        reorder: Option<Duration>,
        stats: Arc<ServerStats>,
    ) -> Self {
        let now = Instant::now();
        Self {
            me,
            public,
            target: None,
            registry,
            link_stale: Config::default().link_stale,
            groups: HashMap::new(),
            ports: HashMap::new(),
            stopped: false,
            log: LogLimiter::new(1),
            limiter: InvalidLimiter::new(UNKNOWN_LIMIT, 65_536, now),
            reorder,
            timer_at: now + POLL_EVERY,
            next_poll: now + POLL_EVERY,
            summary: (now, StatsSnapshot::default()),
            next_claim: 0,
            stats,
        }
    }

    pub(super) fn set_target(&mut self, target: SocketAddr) {
        self.target = Some(target);
    }

    pub(super) fn timer_at(&self) -> Instant {
        self.timer_at
    }

    pub(super) fn clear(&mut self) {
        self.stopped = true;
        for (_, g) in self.groups.drain() {
            if let Some(t) = g.task {
                t.abort();
            }
        }
        self.ports.clear();
    }

    /// One datagram on the public socket. True when the timer task must
    /// wake for an earlier reorder deadline.
    pub(super) fn on_public(&mut self, now: Instant, from: SocketAddr, bytes: &[u8]) -> bool {
        if self.stopped {
            return false;
        }
        inc(&self.stats.srtla_datagrams_in);
        if self.registry.link_of(from).is_none() {
            if !self.limiter.allows(from.ip(), now) {
                inc(&self.stats.srtla_rate_limited);
                return false;
            }
            self.limiter.charge(from.ip(), now);
        }
        match self.registry.on_datagram(now, from, bytes) {
            Outcome::Reply { reply, event } => {
                send(&self.stats, self.public.try_send_to(reply.as_bytes(), from));
                match event {
                    Some(Event::GroupCreated {
                        group,
                        link,
                        replaced,
                    }) => {
                        debug!(group = group.0, link = link.0, addr = %from, replaced = ?replaced.map(|g| g.0), "SRTLA: group registered");
                        // It never sent an SRT packet, so it has no entry
                        // in `groups`.
                        if replaced.is_some() {
                            inc(&self.stats.srtla_pending_replaced);
                        }
                    }
                    Some(Event::LinkAdded {
                        group,
                        link,
                        replaced,
                    }) => {
                        group_log!(self.authorized(group), group = group.0, link = link.0, addr = %from, "SRTLA: link added");
                        if let Some(old) = replaced {
                            self.link_gone(group, &old, "replaced");
                        }
                    }
                    None => {}
                }
                false
            }
            Outcome::Forward { group, link } => self.forward(now, group, link, from, bytes),
            Outcome::Drop(r) => {
                inc(match r {
                    DropReason::Malformed => &self.stats.srtla_malformed,
                    DropReason::UnknownAddress => &self.stats.srtla_unknown_address,
                    DropReason::Unexpected => &self.stats.srtla_unexpected,
                });
                false
            }
        }
    }

    /// An SRT packet from `link` of `group`: per-link ACK, return path,
    /// reorder buffer, then the group's local socket.
    fn forward(
        &mut self,
        now: Instant,
        group: GroupNum,
        link: LinkId,
        from: SocketAddr,
        bytes: &[u8],
    ) -> bool {
        if !self.groups.contains_key(&group) && !self.open_group(group, now) {
            return false;
        }
        let stats = &self.stats;
        let Some(g) = self.groups.get_mut(&group) else {
            return false;
        };
        if g.authorized_sessions == 0 && g.claim == 0 {
            if now.saturating_duration_since(g.window.0) >= Duration::from_secs(1) {
                g.window = (now, 0);
            }
            g.window.1 += 1;
            if g.window.1 > PENDING_PPS {
                inc(&stats.srtla_pending_capped);
                return false;
            }
        }
        if let Some(seqs) = g.acks.entry(link).or_default().on_arrival(bytes) {
            send(stats, self.public.try_send_to(&encode_ack(&seqs), from));
        }
        g.route.on_incoming(link, bytes);
        if srt::control_type(bytes) == Some(SRT_HANDSHAKE) {
            let isn = handshake_isn(bytes);
            if isn.is_some() && isn != g.isn {
                g.isn = isn;
                if let Some(r) = g.reorder.as_mut() {
                    r.reset(isn);
                }
            }
        }
        let Some(r) = g.reorder.as_mut() else {
            to_libsrt(stats, &g.socket, bytes);
            return false;
        };
        if let Pushed::PassThrough(p) = r.push(now, link, bytes.to_vec()) {
            to_libsrt(stats, &g.socket, &p);
        }
        for p in r.pop_ready(now) {
            to_libsrt(stats, &g.socket, &p);
        }
        match r.next_deadline() {
            Some(d) if d < self.timer_at => {
                self.timer_at = d;
                true
            }
            _ => false,
        }
    }

    /// The group's local socket and its reader, at its first SRT packet.
    fn open_group(&mut self, group: GroupNum, now: Instant) -> bool {
        let (Some(target), Some(front)) = (self.target, self.me.upgrade()) else {
            return false;
        };
        let socket = match local_socket(target) {
            Ok(s) => Arc::new(s),
            Err(e) => {
                // Out of sockets (EMFILE): the group goes rather than retry
                // per packet; the sender registers again.
                if self.log.allow(now) {
                    warn!(group = group.0, error = %e, "SRTLA: no local socket for the group; group removed");
                }
                let removed = self.registry.remove_group(group);
                self.removed(removed);
                self.gauges();
                return false;
            }
        };
        let port = socket.local_addr().map_or(0, |a| a.port());
        let task = Some(front.spawn_reader(group, socket.clone()));
        self.ports.insert(port, group);
        self.groups.insert(
            group,
            Group {
                socket,
                port,
                task,
                authorized_sessions: 0,
                created: now,
                // Small until authorized (§4.2), then the full bound.
                reorder: self
                    .reorder
                    .map(|l| ReorderBuffer::new(ReorderConfig::pending(l))),
                route: ReturnPath::default(),
                acks: HashMap::new(),
                isn: None,
                window: (now, 0),
                claim: 0,
                reported: HashMap::new(),
            },
        );
        true
    }

    /// A packet from libsrt on `group`'s local socket: to the link(s) the
    /// return path picks.
    pub(super) fn on_local(&mut self, now: Instant, group: GroupNum, bytes: &[u8]) {
        let Some(g) = self.groups.get(&group) else {
            return;
        };
        let links = self.registry.links(group);
        let to: &[Link] = match g.route.route(bytes, links) {
            Route::Fresh => self.registry.fresh_links(group, now),
            Route::One(id) => match links.iter().position(|l| l.id == id) {
                Some(i) => &links[i..=i],
                None => &[],
            },
            Route::None => &[],
        };
        for l in to {
            inc(&self.stats.srtla_returned);
            send(&self.stats, self.public.try_send_to(bytes, l.addr));
        }
    }

    /// Reorder deadlines that passed, and once a second the registry's
    /// timeouts, the gauges and the drop summary.
    pub(super) fn on_timer(&mut self, now: Instant) {
        for g in self.groups.values_mut() {
            if let Some(r) = g.reorder.as_mut()
                && r.next_deadline().is_some_and(|d| d <= now)
            {
                for p in r.pop_ready(now) {
                    to_libsrt(&self.stats, &g.socket, &p);
                }
            }
        }
        if now >= self.next_poll {
            self.next_poll = now + POLL_EVERY;
            let removed = self.registry.poll(now);
            self.removed(removed);
            self.limiter.prune(now);
            self.gauges();
            self.summary(now);
        }
        let deadlines = self
            .groups
            .values()
            .filter_map(|g| g.reorder.as_ref()?.next_deadline());
        // Never in the past: a deadline that did not move would spin.
        self.timer_at = deadlines
            .fold(self.next_poll, Instant::min)
            .max(now + Duration::from_millis(1));
    }

    /// `(group, REG1 creator)` of a caller of the internal listener.
    pub(super) fn lookup(&self, peer: SocketAddr) -> Option<(GroupNum, Option<SocketAddr>)> {
        if !peer.ip().to_canonical().is_loopback() {
            return None;
        }
        let group = *self.ports.get(&peer.port())?;
        self.groups
            .contains_key(&group)
            .then(|| (group, self.registry.creator(group)))
    }

    fn authorized(&self, group: GroupNum) -> bool {
        self.groups
            .get(&group)
            .is_some_and(|g| g.authorized_sessions > 0)
    }

    fn removed(&mut self, removed: Vec<Removed>) {
        for r in removed {
            match r {
                Removed::Link { group, link } => self.link_gone(group, &link, "removed"),
                Removed::Group { group, reason } => self.drop_group(group, reason),
            }
        }
    }

    fn link_gone(&mut self, group: GroupNum, link: &Link, why: &'static str) {
        group_log!(self.authorized(group), group = group.0, link = link.id.0, addr = %link.addr, why, "SRTLA: link gone");
        if let Some(g) = self.groups.get_mut(&group) {
            g.acks.remove(&link.id);
            g.reported.remove(&link.id);
            if let Some(r) = g.reorder.as_mut() {
                r.remove_link(link.id);
            }
        }
    }

    fn drop_group(&mut self, group: GroupNum, reason: GroupEnd) {
        let Some(g) = self.groups.remove(&group) else {
            debug!(group = group.0, reason = ?reason, "SRTLA: group removed before any SRT packet");
            return;
        };
        if let Some(t) = g.task {
            t.abort();
        }
        self.ports.remove(&g.port);
        info!(group = group.0, reason = ?reason, lifetime_s = g.created.elapsed().as_secs(), "SRTLA: group removed");
    }

    fn gauges(&self) {
        let total = self.registry.group_count() as u64;
        let authorized = self
            .groups
            .values()
            .filter(|g| g.authorized_sessions > 0)
            .count() as u64;
        set(&self.stats.srtla_groups, total);
        set(
            &self.stats.srtla_groups_pending,
            total.saturating_sub(authorized),
        );
    }

    /// One line per 10 s when something was dropped.
    fn summary(&mut self, now: Instant) {
        let (since, prev) = self.summary;
        if now.saturating_duration_since(since) < SUMMARY_EVERY {
            return;
        }
        let cur = self.stats.snapshot();
        let d = |f: fn(&StatsSnapshot) -> u64| f(&cur).saturating_sub(f(&prev));
        let dropped = d(|s| s.srtla_rate_limited)
            + d(|s| s.srtla_malformed)
            + d(|s| s.srtla_unknown_address)
            + d(|s| s.srtla_unexpected)
            + d(|s| s.srtla_pending_capped)
            + d(|s| s.srtla_send_failed);
        if dropped > 0 {
            info!(
                groups = cur.srtla_groups,
                groups_pending = cur.srtla_groups_pending,
                rate_limited = d(|s| s.srtla_rate_limited),
                malformed = d(|s| s.srtla_malformed),
                unknown_address = d(|s| s.srtla_unknown_address),
                unexpected = d(|s| s.srtla_unexpected),
                pending_capped = d(|s| s.srtla_pending_capped),
                send_failed = d(|s| s.srtla_send_failed),
                "SRTLA front: dropped datagrams in the last 10 s"
            );
        }
        self.summary = (now, cur);
    }
}

fn set(c: &AtomicU64, v: u64) {
    c.store(v, Ordering::Relaxed);
}

fn send(stats: &ServerStats, r: io::Result<usize>) {
    if r.is_err() {
        inc(&stats.srtla_send_failed);
    }
}

fn to_libsrt(stats: &ServerStats, socket: &UdpSocket, p: &[u8]) {
    inc(&stats.srtla_forwarded);
    // Straight on the non-blocking fd: tokio's `try_send` answers
    // WouldBlock until the reactor saw the new socket writable, which
    // dropped every group's first handshake packet.
    send(stats, socket2::SockRef::from(socket).send(p));
}

/// A group's socket on 127.0.0.1, connected to the internal listener.
/// Called from a task of the front (it needs the runtime).
fn local_socket(target: SocketAddr) -> io::Result<UdpSocket> {
    let s = std::net::UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))?;
    s.connect(target)?;
    s.set_nonblocking(true)?;
    UdpSocket::from_std(s)
}

/// The initial sequence number of an SRT handshake (CIF offset 8,
/// SRT-draft §3.2.1). The front reads nothing after it: the stream id
/// comes later (§4.8).
pub(super) fn handshake_isn(pkt: &[u8]) -> Option<u32> {
    let b: [u8; 4] = pkt.get(24..28)?.try_into().ok()?;
    Some(u32::from_be_bytes(b) & srt::SEQ_MASK)
}
