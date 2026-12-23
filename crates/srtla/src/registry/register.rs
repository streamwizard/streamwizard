//! REG1 and REG2 handling (wire notes B1, B7; design §4.6, §4.7).

use std::cmp::Reverse;
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::time::Instant;

use super::{Event, Group, GroupEnd, GroupNum, Link, Outcome, Registry, reply, source_key};
use crate::LinkId;
use crate::packet::{GroupId, Message};

fn answer(m: Message) -> Outcome {
    reply(m.encode(), None)
}

/// Whether a new group fits under the caps.
enum Room {
    Free,
    /// Once this group is gone.
    Replacing(GroupNum),
    Refused,
}

impl Registry {
    /// REG1: answer REG2 with the full id; our half is a cookie, nothing is
    /// stored. REG_ERR when the address already is a link or made a group
    /// (B1).
    pub(super) fn on_reg1(&mut self, now: Instant, from: SocketAddr, mut id: GroupId) -> Outcome {
        // The creator is canonical (from the cookie); `from` may be
        // v4-mapped on a dual-stack socket.
        let me = SocketAddr::new(from.ip().to_canonical(), from.port());
        if self.addrs.contains_key(&from) || self.groups.values().any(|g| g.creator == me) {
            return answer(Message::RegErr);
        }
        self.cookies.issue(now, &mut self.random, &mut id, from);
        answer(Message::Reg2(id))
    }

    /// REG2: a known id adds the address as a link and gets REG3. An
    /// unknown id with a valid cookie makes the group first (any link may
    /// be the first); else REG_NGP. At the link cap the stalest link is
    /// replaced if it is stale, else REG_ERR.
    pub(super) fn on_reg2(
        &mut self,
        now: Instant,
        from: SocketAddr,
        id: &GroupId,
        len: usize,
    ) -> Outcome {
        let mut made_room = None;
        let (num, created) = match self.ids.get(id) {
            Some(&num) => (num, false),
            None => {
                let Some(creator) = self.cookies.check(now, &mut self.random, id) else {
                    return answer(Message::RegNgp);
                };
                // One socket is one link of one group.
                if self.addrs.contains_key(&from) {
                    return answer(Message::RegErr);
                }
                match self.room(now, creator) {
                    Room::Free => {}
                    Room::Replacing(old) => {
                        self.remove(old, GroupEnd::Replaced, &mut Vec::new());
                        made_room = Some(old);
                    }
                    Room::Refused => return answer(Message::RegErr),
                }
                (self.new_group(now, creator, id), true)
            }
        };
        if let Some(&(g, _)) = self.addrs.get(&from) {
            if g != num {
                // One socket is one link of one group; the old link times out.
                return answer(Message::RegErr);
            }
            self.touch(now, from, len, false);
            return answer(Message::Reg3);
        }
        let (stale, max_links) = (self.config.link_stale, self.config.max_links);
        let Some(group) = self.groups.get_mut(&num) else {
            return answer(Message::RegNgp);
        };
        let mut replaced = None;
        if group.links.len() >= max_links {
            // Links are freshest first: the last one is the stalest.
            let Some(old) = group
                .links
                .pop_if(|l| now.saturating_duration_since(l.last_seen) >= stale)
            else {
                return answer(Message::RegErr);
            };
            self.addrs.remove(&old.addr);
            replaced = Some(old);
        }
        let link = LinkId(self.next_link);
        self.next_link = self.next_link.wrapping_add(1);
        group.links.insert(
            0,
            Link {
                id: link,
                addr: from,
                registered_at: now,
                last_seen: now,
                packets: 1,
                bytes: len as u64,
            },
        );
        group.last_seen = now;
        self.addrs.insert(from, (num, link));
        let event = if created {
            Event::GroupCreated {
                group: num,
                link,
                replaced: made_room,
            }
        } else {
            Event::LinkAdded {
                group: num,
                link,
                replaced,
            }
        };
        reply(Message::Reg3.encode(), Some(event))
    }

    /// The caps of §4.7 rule 5 for a new group of `creator`; takes a token
    /// of its creation bucket unless it is refused. A full table still has
    /// room while a pending group has not sent an SRT packet; a sender whose
    /// handshake is on its way keeps its place.
    fn room(&mut self, now: Instant, creator: SocketAddr) -> Room {
        let src = source_key(creator.ip());
        let (mut pending, mut pending_here) = (0, 0);
        for g in self.groups.values().filter(|g| !g.authorized) {
            pending += 1;
            pending_here += usize::from(source_key(g.creator.ip()) == src);
        }
        let c = &self.config;
        if pending_here >= c.max_pending_per_source {
            return Room::Refused;
        }
        let full = self.groups.len() >= c.max_groups || pending >= c.max_pending_groups;
        let room = match self.silent_group().filter(|_| full) {
            Some(old) => Room::Replacing(old),
            None if full => return Room::Refused,
            None => Room::Free,
        };
        if self.take_create_token(now, src) {
            room
        } else {
            Room::Refused
        }
    }

    /// The pending group that goes first when room is needed: of those
    /// without an SRT packet, the oldest of the source that holds most.
    fn silent_group(&self) -> Option<GroupNum> {
        let silent = || {
            self.groups
                .iter()
                .filter(|(_, g)| !g.authorized && g.first_srt.is_none())
                .map(|(&num, g)| (num, source_key(g.creator.ip())))
        };
        let mut held: HashMap<IpAddr, usize> = HashMap::new();
        for (_, src) in silent() {
            *held.entry(src).or_default() += 1;
        }
        // Group numbers count up, so the lowest is the oldest.
        silent()
            .max_by_key(|(num, src)| (held.get(src).copied(), Reverse(*num)))
            .map(|(num, _)| num)
    }

    fn new_group(&mut self, now: Instant, creator: SocketAddr, id: &GroupId) -> GroupNum {
        let num = GroupNum(self.next_group);
        self.next_group += 1;
        self.ids.insert(id.clone(), num);
        self.groups.insert(
            num,
            Group {
                id: id.clone(),
                creator,
                created_at: now,
                last_seen: now,
                first_srt: None,
                authorized: false,
                links: Vec::new(),
            },
        );
        num
    }
}

impl Registry {
    /// Takes one group-creation token of `src` (GCRA token bucket). Only
    /// called for a valid cookie once the caps passed, so the table grows
    /// only with created groups; [`Registry::poll`] drops full buckets.
    fn take_create_token(&mut self, now: Instant, src: IpAddr) -> bool {
        let (burst, every) = (self.config.create_burst, self.config.create_interval);
        let full_at = self.create_full_at.get(&src).copied().unwrap_or(now);
        let next = full_at.max(now) + every;
        if next.saturating_duration_since(now) > every * burst {
            return false;
        }
        self.create_full_at.insert(src, next);
        true
    }
}
