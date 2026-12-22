//! The privacy backup command's rounds (SWIRL-441): [`Sender::set_privacy`].
//! The 30 s also run while no link gets through (a tap in a tunnel), so a
//! reconnect after an outage sends the newest "on" again
//! ([`Privacy::rearm`]).

use protocol::PrivacyCmd;

use super::*;

/// After the first [`END_COPIES`] copies, one round this often ...
const REPEAT_US: u64 = 1_000_000;
/// ... until this long after the command could first go out.
const REPEAT_FOR_US: u64 = 30_000_000;

/// The command being repeated, and when its rounds are due.
#[derive(Debug, Default)]
pub(super) struct Privacy {
    /// The last `change` handed out (0: none yet).
    change: u32,
    /// The newest command, also after its rounds ended.
    cmd: Option<PrivacyCmd>,
    /// Its rounds still go on.
    active: bool,
    /// When the command could first go out; `None` while it waits for the
    /// first round (e.g. still connecting).
    since_us: Option<u64>,
    next_us: u64,
    rounds: u8,
}

impl Privacy {
    /// A new call: replaces the command still being repeated.
    pub(super) fn set(&mut self, scene: Option<[u8; 16]>) {
        // An "off" before any "on" has nothing to undo.
        if scene.is_none() && self.change == 0 {
            return;
        }
        self.change = self.change.saturating_add(1);
        self.cmd = Some(PrivacyCmd {
            change: self.change,
            scene,
        });
        self.active = true;
        self.since_us = None;
        self.rounds = 0;
    }

    /// Back from an outage: the newest command, if an "on" that went out
    /// before, gets a new `change` (the ingest drops the old one as seen)
    /// and new rounds.
    pub(super) fn rearm(&mut self) {
        if self.since_us.is_some()
            && let Some(cmd) = self.cmd.filter(|c| c.scene.is_some())
        {
            self.set(cmd.scene);
        }
    }

    /// The command if a round is due at `now`, and schedules the next one.
    /// Call it only when the command can go out.
    pub(super) fn due(&mut self, now: u64) -> Option<PrivacyCmd> {
        let cmd = self.cmd.filter(|_| self.active)?;
        let since = *self.since_us.get_or_insert(now);
        if self.rounds > 0 && now < self.next_us {
            return None;
        }
        self.rounds = self.rounds.saturating_add(1);
        self.next_us = now
            + if self.rounds < END_COPIES {
                END_SPACING.as_micros() as u64
            } else {
                REPEAT_US
            };
        if self.next_us > since + REPEAT_FOR_US {
            self.active = false;
        }
        Some(cmd)
    }

    /// When the next round is due (`0`: at once); `None` when there is
    /// none.
    pub(super) fn next_us(&self) -> Option<u64> {
        self.active
            .then_some(if self.rounds == 0 { 0 } else { self.next_us })
    }
}

impl Core {
    /// The due round of `CMD_PRIVACY` on every link that is not a silent
    /// standby link, each sealed afresh.
    pub(super) fn send_privacy(&mut self, now: u64) {
        let Some(cmd) = self.privacy.due(now) else {
            return;
        };
        for i in 0..self.links.len() {
            let id = self.links[i].id;
            if self.uplink.link_dormant(id) {
                continue;
            }
            match self.uplink.privacy_on(id, &cmd) {
                Ok(Some(o)) => self.out.push(o),
                Ok(None) => {}
                Err(_) => return,
            }
        }
        self.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: u64 = 1_000_000;
    const MS: u64 = 1_000;

    /// Round times from `start` until the command is done.
    fn rounds(p: &mut Privacy, start: u64) -> Vec<u64> {
        let mut out = Vec::new();
        let mut t = start;
        while let Some(next) = p.next_us() {
            t = t.max(next);
            if p.due(t).is_some() {
                out.push(t - start);
            }
        }
        out
    }

    #[test]
    fn off_first_sends_nothing() {
        let mut p = Privacy::default();
        p.set(None);
        assert_eq!(p.next_us(), None);
        assert_eq!(p.due(0), None);
    }

    #[test]
    fn three_copies_then_each_second_for_30_s() {
        let mut p = Privacy::default();
        p.set(Some([7; 16]));
        let r = rounds(&mut p, 5 * S);
        assert_eq!(r[..4], [0, 20 * MS, 40 * MS, 40 * MS + S]);
        assert_eq!(r.len(), 3 + 29, "{r:?}");
        assert!(*r.last().unwrap() <= 30 * S);
        assert_eq!(p.due(100 * S), None);
    }

    #[test]
    fn counted_from_when_it_can_go_out() {
        let mut p = Privacy::default();
        p.set(Some([7; 16]));
        // Connecting for a minute: the first round is still due at once.
        assert_eq!(p.next_us(), Some(0));
        let cmd = p.due(60 * S).unwrap();
        assert_eq!(cmd.change, 1);
        assert_eq!(cmd.scene, Some([7; 16]));
        assert_eq!(p.due(60 * S + 20 * MS), Some(cmd));
    }

    #[test]
    fn newer_call_replaces_older() {
        let mut p = Privacy::default();
        p.set(Some([7; 16]));
        for t in [0, 20 * MS, 40 * MS] {
            p.due(t).unwrap();
        }
        p.set(None);
        assert_eq!(p.next_us(), Some(0));
        let off = p.due(50 * MS).unwrap();
        assert_eq!((off.change, off.scene), (2, None));
        // The off now gets its own copies and 30 s; the on is gone.
        let r = rounds(&mut p, 50 * MS);
        assert_eq!(r.len(), 2 + 29, "{r:?}");
        p.set(Some([8; 16]));
        assert_eq!(p.due(40 * S).unwrap().change, 3);
    }

    #[test]
    fn rearm_after_an_outage_longer_than_30_s() {
        let mut p = Privacy::default();
        // Nothing went out yet: nothing to rearm.
        p.rearm();
        assert_eq!(p.next_us(), None);
        p.set(Some([7; 16]));
        p.rearm();
        assert_eq!(p.due(0).unwrap().change, 1, "not sent before: same change");
        // A tap in a tunnel: every round of 30 s went nowhere.
        rounds(&mut p, 0);
        assert_eq!(p.next_us(), None);
        // 35 s later the link is back: a new change, a fresh 30 s.
        p.rearm();
        let cmd = p.due(35 * S).unwrap();
        assert_eq!((cmd.change, cmd.scene), (2, Some([7; 16])));
        assert_eq!(rounds(&mut p, 35 * S).len(), 2 + 29);
        // An "off" is never sent again.
        p.set(None);
        rounds(&mut p, 70 * S);
        p.rearm();
        assert_eq!(p.next_us(), None);
    }
}
