//! Registration, groups, links, timeouts and limits (SWIRL-467).
//!
//! [`Registry`] is the receiver's table of groups and links, without I/O.
//! The caller feeds it every datagram of the public port
//! ([`Registry::on_datagram`]) and calls [`Registry::poll`] now and then
//! for timeouts. Time comes in as [`Instant`], so tests use a fake clock.
//!
//! Rules (wire notes B1, B2, B5 to B7; design §4.2, §4.3, §4.6, §4.7):
//! - A link is its source address and port. Data carries no group id, so
//!   packets from an address that is not a link are dropped silently.
//! - Answers go only to REG1/REG2 of the exact length and to keepalives of
//!   registered links, and are never longer than the request.
//! - Groups are named by an internal [`GroupNum`]; the 256-byte id never
//!   leaves this module except in the REG2 answer.
//! - REG1 keeps no state: the receiver's half of the id is an HMAC cookie
//!   ([`cookie`]), and a group is made by the first REG2 whose cookie
//!   checks out (design §4.7 rule 3).

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::net::{IpAddr, SocketAddr};
use std::time::{Duration, Instant};

use crate::LinkId;
use crate::packet::{self, Datagram, GroupId, Message};

mod cookie;
mod register;
mod timeout;

#[cfg(test)]
mod tests;

/// Internal group number, for logs and for the caller's tables. Never the
/// group id itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct GroupNum(pub u64);

/// Limits and timeouts. Start values from design §4.1 and §4.3.
#[derive(Debug, Clone)]
pub struct Config {
    /// Groups in total, registered or not (`SWL_SRTLA_MAX_GROUPS`).
    pub max_groups: usize,
    /// Links per group (`SWL_SRTLA_MAX_LINKS`); one more gets REG_ERR.
    pub max_links: usize,
    /// Not yet authorized groups made by one source (IPv4 address, IPv6 /56).
    pub max_pending_per_source: usize,
    /// Not yet authorized groups, all sources. Below `max_groups`, so
    /// pending groups cannot crowd out authorized ones. At this cap, or at
    /// `max_groups`, a new group takes the place of a pending one that has
    /// not sent an SRT packet yet ([`Event::GroupCreated`]).
    pub max_pending_groups: usize,
    /// Group creations per source (IPv4 address, IPv6 /56): a token bucket
    /// of `create_burst` tokens, one back every `create_interval`.
    pub create_burst: u32,
    pub create_interval: Duration,
    /// A link this long silent is stale: replaceable at the link cap, and
    /// left out of [`Registry::fresh_links`] (SRT ACK fan-out).
    pub link_stale: Duration,
    /// A link this long silent is removed.
    pub link_timeout: Duration,
    /// A group not authorized this long after its first SRT packet is
    /// removed. Before its first SRT packet (a sender may register
    /// seconds before its handshake, wire notes B9) it is removed after
    /// this long without any packet, or `pending_max` after it was made.
    pub pending_timeout: Duration,
    /// Hard cap on a group's life without an SRT packet, from its creation.
    pub pending_max: Duration,
    /// A group with no packet on any link this long is removed.
    pub idle_timeout: Duration,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            max_groups: 200,
            max_links: 8,
            max_pending_per_source: 2,
            max_pending_groups: 100,
            create_burst: 4,
            create_interval: Duration::from_secs(1),
            link_stale: Duration::from_millis(2500),
            link_timeout: Duration::from_secs(10),
            pending_timeout: Duration::from_secs(5),
            // The longest real wait seen is 6 s (B9).
            pending_max: Duration::from_secs(15),
            idle_timeout: Duration::from_secs(10),
        }
    }
}

/// One registered link and its counters.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    pub id: LinkId,
    pub addr: SocketAddr,
    pub registered_at: Instant,
    /// Last packet of any kind.
    pub last_seen: Instant,
    /// Packets and bytes received on this link, registration included.
    pub packets: u64,
    pub bytes: u64,
}

struct Group {
    id: GroupId,
    /// The address that sent REG1 (from the cookie).
    creator: SocketAddr,
    created_at: Instant,
    last_seen: Instant,
    /// First SRT packet forwarded: starts the pending clock.
    first_srt: Option<Instant>,
    authorized: bool,
    /// Freshest first (last packet of any kind).
    links: Vec<Link>,
}

/// Bytes to send back to the address the datagram came from. `Debug`
/// shows only the length: a REG2 answer holds the group id.
#[derive(Clone, PartialEq, Eq)]
pub struct Reply(Vec<u8>);

impl Reply {
    pub fn as_bytes(&self) -> &[u8] {
        &self.0
    }
}

impl fmt::Debug for Reply {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Reply({} bytes)", self.0.len())
    }
}

/// A change in the tables that came with a reply.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// REG2 with a valid cookie made a new group; the REG2's address is
    /// its first link. At a cap a group without an SRT packet made room;
    /// it is in `replaced` and gone ([`Registry::poll`] does not return it).
    GroupCreated {
        group: GroupNum,
        link: LinkId,
        replaced: Option<GroupNum>,
    },
    /// REG2 added a link. At the link cap a stale link makes room; it is
    /// in `replaced` (the usual cause: the sender's address changed, §4.6).
    LinkAdded {
        group: GroupNum,
        link: LinkId,
        replaced: Option<Link>,
    },
}

/// Why a datagram was dropped, for stats.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DropReason {
    /// Too short or long, bad SRTLA length or unknown SRTLA type.
    Malformed,
    /// Not a registration and not from a registered link.
    UnknownAddress,
    /// An SRTLA message only a receiver sends (ACK, REG3, REG_ERR, ...).
    Unexpected,
}

/// What to do with one datagram.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Reply {
        reply: Reply,
        event: Option<Event>,
    },
    /// An SRT packet (data or control) for this group's SRT peer.
    Forward {
        group: GroupNum,
        link: LinkId,
    },
    Drop(DropReason),
}

/// Why a group went away.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GroupEnd {
    PendingTimeout,
    /// Made room for a new group ([`Event::GroupCreated`]).
    Replaced,
    Idle,
    /// The caller removed it ([`Registry::remove_group`]).
    Closed,
}

/// Something [`Registry::poll`] or [`Registry::remove_group`] removed.
/// A group's links come before the group itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Removed {
    Link { group: GroupNum, link: Link },
    Group { group: GroupNum, reason: GroupEnd },
}

/// Fills a buffer with random bytes (the cookie key and nonce).
pub type RandomFill = Box<dyn FnMut(&mut [u8]) + Send>;

/// The receiver's groups and links.
pub struct Registry {
    config: Config,
    random: RandomFill,
    cookies: cookie::Cookies,
    groups: BTreeMap<GroupNum, Group>,
    ids: HashMap<GroupId, GroupNum>,
    addrs: HashMap<SocketAddr, (GroupNum, LinkId)>,
    /// Per source: when its creation bucket is full again (GCRA).
    create_full_at: HashMap<IpAddr, Instant>,
    next_group: u64,
    next_link: u32,
}

impl Registry {
    /// `random` must come from a CSPRNG in production: it makes the cookie
    /// key, and the id is the only thing that keeps others out of a group.
    pub fn new(config: Config, random: impl FnMut(&mut [u8]) + Send + 'static) -> Self {
        let mut random: RandomFill = Box::new(random);
        Registry {
            config,
            cookies: cookie::Cookies::new(&mut random),
            random,
            groups: BTreeMap::new(),
            ids: HashMap::new(),
            addrs: HashMap::new(),
            create_full_at: HashMap::new(),
            next_group: 0,
            next_link: 0,
        }
    }

    /// Handles one datagram from `from`.
    pub fn on_datagram(&mut self, now: Instant, from: SocketAddr, bytes: &[u8]) -> Outcome {
        match packet::classify(bytes) {
            Datagram::Garbage => Outcome::Drop(DropReason::Malformed),
            Datagram::Srtla(Message::Reg1(id)) => self.on_reg1(now, from, id),
            Datagram::Srtla(Message::Reg2(id)) => self.on_reg2(now, from, &id, bytes.len()),
            Datagram::Srtla(Message::Keepalive) => {
                match self.touch(now, from, bytes.len(), false) {
                    Some(_) => reply(bytes.to_vec(), None),
                    None => Outcome::Drop(DropReason::UnknownAddress),
                }
            }
            Datagram::Srtla(_) => Outcome::Drop(DropReason::Unexpected),
            Datagram::SrtData | Datagram::SrtControl => {
                match self.touch(now, from, bytes.len(), true) {
                    Some((group, link)) => Outcome::Forward { group, link },
                    None => Outcome::Drop(DropReason::UnknownAddress),
                }
            }
        }
    }

    /// Marks a group as an authorized SRT session: it no longer times out
    /// as pending. False if the group is gone.
    pub fn authorize(&mut self, group: GroupNum) -> bool {
        self.groups
            .get_mut(&group)
            .map(|g| g.authorized = true)
            .is_some()
    }

    /// The group's SRT session ended: it is pending again, so the sender's
    /// SRT can reconnect through it (design §4.3). The pending clock
    /// restarts at `now`. False if the group is gone.
    pub fn deauthorize(&mut self, group: GroupNum, now: Instant) -> bool {
        self.groups
            .get_mut(&group)
            .map(|g| {
                g.authorized = false;
                g.first_srt = Some(now);
            })
            .is_some()
    }

    /// A new SRT session of a pending group started its authorize: the
    /// pending clock restarts at `now`, so a reconnect late in the window
    /// is not removed mid-authorize. No-op for an authorized group.
    pub fn restart_pending(&mut self, group: GroupNum, now: Instant) {
        if let Some(g) = self.groups.get_mut(&group).filter(|g| !g.authorized) {
            g.first_srt = Some(now);
        }
    }

    /// The address that sent the group's REG1, from the cookie. Only it
    /// received the receiver's half of the id, so it is the sender's own
    /// address.
    pub fn creator(&self, group: GroupNum) -> Option<SocketAddr> {
        self.groups.get(&group).map(|g| g.creator)
    }

    /// The group's links, freshest first (last packet of any kind); empty
    /// if the group is gone. This is the order [`crate::route`] expects.
    pub fn links(&self, group: GroupNum) -> &[Link] {
        self.groups.get(&group).map_or(&[], |g| &g.links)
    }

    /// The group's links heard within `link_stale`, freshest first: where
    /// SRT ACKs go ([`crate::route::Route::Fresh`]). A silent link
    /// drops out after `link_stale` (2.5 s).
    pub fn fresh_links(&self, group: GroupNum, now: Instant) -> &[Link] {
        let links = self.links(group);
        let stale = self.config.link_stale;
        &links[..links.partition_point(|l| now.saturating_duration_since(l.last_seen) < stale)]
    }

    /// The group and link of a source address, if it is a registered link.
    pub fn link_of(&self, addr: SocketAddr) -> Option<(GroupNum, LinkId)> {
        self.addrs.get(&addr).copied()
    }

    pub fn group_count(&self) -> usize {
        self.groups.len()
    }

    /// Counts a packet on a registered link and moves the link to the
    /// front; `None` if `from` is no link. `srt`: an SRT packet to forward.
    fn touch(
        &mut self,
        now: Instant,
        from: SocketAddr,
        len: usize,
        srt: bool,
    ) -> Option<(GroupNum, LinkId)> {
        let (num, id) = *self.addrs.get(&from)?;
        let group = self.groups.get_mut(&num)?;
        group.last_seen = now;
        if srt {
            group.first_srt.get_or_insert(now);
        }
        let i = group.links.iter().position(|l| l.id == id)?;
        group.links[..=i].rotate_right(1);
        let link = &mut group.links[0];
        link.last_seen = now;
        link.packets += 1;
        link.bytes += len as u64;
        Some((num, id))
    }
}

fn reply(bytes: Vec<u8>, event: Option<Event>) -> Outcome {
    Outcome::Reply {
        reply: Reply(bytes),
        event,
    }
}

/// The source a per-source cap counts on: the IPv4 address or the IPv6 /56
/// (the smallest prefix many ISPs hand a customer).
fn source_key(ip: IpAddr) -> IpAddr {
    match ip.to_canonical() {
        IpAddr::V6(v6) => IpAddr::V6((u128::from(v6) & (u128::MAX << 72)).into()),
        v4 => v4,
    }
}
