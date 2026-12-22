use super::*;

fn view(slot: u8, alive: bool, srtt_ms: Option<u64>) -> LinkView {
    LinkView {
        slot,
        link_id: slot + 10,
        kind: LinkKind::Wifi,
        alive,
        srtt_us: srtt_ms.map(|m| m * 1000),
        rttvar_us: srtt_ms.map(|m| m * 250),
        loss_permille: 0,
        inflight_packets: 0,
        inflight_bytes: 0,
        delivered_kbps: 0,
        ingest_rtt_us: 0,
        ingest_recv_kbps: 0,
        ingest_loss_permyriad: 0,
        ingest_age_us: u64::MAX,
        rtt_latest_us: srtt_ms.map(|m| m * 1000),
        rtt_now_us: srtt_ms.map(|m| m * 1000),
        nacked_alone: 0,
        video_bytes: 0,
    }
}

const KEY: PacketClass = PacketClass::Original(FrameType::VideoKey);
const DELTA: PacketClass = PacketClass::Original(FrameType::VideoDelta);
const AUDIO: PacketClass = PacketClass::Original(FrameType::Audio);

/// Routes `n` video packets; the slot of each.
fn video(s: &mut Shares, links: &[LinkView], n: usize) -> Vec<u8> {
    (0..n)
        .map(|i| {
            let class = if i % 30 == 0 { KEY } else { DELTA };
            let set = s.route(class, links, i as u64);
            assert_eq!(set.len(), 1, "one link per video packet: {set:?}");
            set.iter().next().unwrap()
        })
        .collect()
}

fn count(picks: &[u8], slot: u8) -> usize {
    picks.iter().filter(|&&p| p == slot).count()
}

/// Every prefix of `picks` is within one packet of the ratio per slot.
fn close_to_ratio(picks: &[u8], weights: &[(u8, f64)]) {
    let total: f64 = weights.iter().map(|w| w.1).sum();
    for n in 1..=picks.len() {
        for &(slot, w) in weights {
            let want = n as f64 * w / total;
            let got = count(&picks[..n], slot) as f64;
            assert!(
                (got - want).abs() <= 1.0,
                "slot {slot} after {n}: {got} vs {want}"
            );
        }
    }
}

// -- Auto (SWIRL-37) ---------------------------------------------------

const MS: u64 = 1_000;
/// The default session latency budget.
const BUDGET: u64 = 2_000 * MS;

fn two() -> [LinkView; 2] {
    [view(0, true, Some(20)), view(1, true, Some(20))]
}

fn one_slot(set: LinkSet) -> u8 {
    assert_eq!(set.len(), 1, "{set:?}");
    set.iter().next().unwrap()
}

mod sched_auto;
mod sched_failover;
mod sched_shares;
