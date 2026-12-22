//! The group's part of a session's 1 s stats post (design §5).

use serde::Serialize;

use super::state::State;
use super::*;

/// The `srtla` object of a session's stats sample. Windowed fields cover
/// the time since the previous sample; `_total` fields the group's life.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SrtlaReport {
    /// Links not stale (a packet in the last 2.5 s), and all links.
    pub links_active: usize,
    pub links_total: usize,
    /// Reorder hold now, ms; absent with `SWL_SRTLA_REORDER=0`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hold_ms: Option<f64>,
    /// Original data packets in the reorder buffer now.
    pub pkt_held: u64,
    /// Original data packets that had to wait for a gap.
    pub pkt_reordered_total: u64,
    /// Sequence numbers given up (gaps libsrt then reports).
    pub gaps_given_up_total: u64,
    pub pkt_duplicate_total: u64,
    /// Original packets that arrived after their gap was given up.
    pub pkt_late_total: u64,
    pub links: Vec<LinkReport>,
}

/// One link of [`SrtlaReport`]. It carries no address.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LinkReport {
    /// Stable while the link lives.
    pub id: u32,
    /// `active` or `stale`.
    pub state: &'static str,
    pub age_ms: u64,
    pub last_seen_ms: u64,
    /// Packets and bytes of any kind received on the link this window.
    pub pkt_recv: u64,
    pub byte_recv: u64,
    /// This link's part of the group's packets this window, 0 to 1.
    pub share: f64,
}

impl State {
    pub(super) fn report(&mut self, group: GroupNum, now: Instant) -> Option<SrtlaReport> {
        let g = self.groups.get_mut(&group)?;
        let links = self.registry.links(group);
        let deltas: Vec<(u64, u64)> = links
            .iter()
            .map(|l| {
                let (p, b) = g
                    .reported
                    .insert(l.id, (l.packets, l.bytes))
                    .unwrap_or((0, 0));
                (l.packets.saturating_sub(p), l.bytes.saturating_sub(b))
            })
            .collect();
        let sum: u64 = deltas.iter().map(|d| d.0).sum();
        let ms = |d: Duration| d.as_millis() as u64;
        let links: Vec<LinkReport> = links
            .iter()
            .zip(deltas)
            .map(|(l, (pkt, bytes))| {
                let silent = now.saturating_duration_since(l.last_seen);
                LinkReport {
                    id: l.id.0,
                    state: if silent >= self.link_stale {
                        "stale"
                    } else {
                        "active"
                    },
                    age_ms: ms(now.saturating_duration_since(l.registered_at)),
                    last_seen_ms: ms(silent),
                    pkt_recv: pkt,
                    byte_recv: bytes,
                    share: if sum == 0 {
                        0.0
                    } else {
                        pkt as f64 / sum as f64
                    },
                }
            })
            .collect();
        let r = g.reorder.as_ref().map(|r| r.stats()).unwrap_or_default();
        Some(SrtlaReport {
            links_active: links.iter().filter(|l| l.state == "active").count(),
            links_total: links.len(),
            hold_ms: g.reorder.as_ref().map(|_| r.hold.as_secs_f64() * 1000.0),
            pkt_held: r.held_now as u64,
            pkt_reordered_total: r.held,
            gaps_given_up_total: r.skipped,
            pkt_duplicate_total: r.duplicates,
            pkt_late_total: r.late,
            links,
        })
    }
}
