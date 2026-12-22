use super::*;

impl LinkStats {
    pub(crate) fn new(link_id: u8, kind: LinkKind) -> Self {
        Self {
            link_id,
            kind,
            alive: false,
            primary: false,
            srtt_us: 0,
            rtt_samples: 0,
            last_rx_age_us: u64::MAX,
            data_sent: 0,
            video_sent: 0,
            retransmits: 0,
            nacked: 0,
            loss_permille: 0,
            video_share_permille: 0,
            received: 0,
            ingest_rtt_us: 0,
            ingest_loss_permyriad: 0,
            ingest_recv_kbps: 0,
            rttvar_us: 0,
            inflight_packets: 0,
            inflight_bytes: 0,
            delivered_kbps: 0,
            ingest_age_us: u64::MAX,
            limit_percent: 100,
            limit_state: LimitState::Free,
            datagrams_sent: 0,
            bytes_sent: 0,
            send_errors: 0,
            rebinds: 0,
            probes_sent: 0,
            keepalives_sent: 0,
            audio_copies: 0,
            fec_repairs: 0,
            send_syscalls: 0,
            rx_wakes: 0,
            rx_datagrams: 0,
        }
    }
}
