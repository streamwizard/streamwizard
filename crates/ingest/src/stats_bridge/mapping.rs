use super::*;

// ---------------------------------------------------------------------------
// Mapping

/// Counters of one live session at one moment, from its task. Totals since
/// the session task started.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct SwlCounters {
    /// Payload bytes of authentic `DATA` packets.
    pub data_bytes: u64,
    /// Authentic `DATA` packets (originals, retransmits and duplicates).
    pub data_packets: u64,
    /// Seqs seen missing (gaps, before repair).
    pub missing: u64,
    /// Seqs given up: not there in time for their frame's release.
    pub given_up: u64,
    /// Missing seqs that arrived in time (retransmits and late originals).
    pub recovered: u64,
    /// Of `recovered`: originals that filled a gap (reordering).
    pub reorder_fills: u64,
    /// Packets that arrived after their frame's release time.
    pub too_late: u64,
    /// Datagrams for the session that failed authentication.
    pub auth_failed: u64,
    /// Feed 0's video frames shown and lost ([`crate::video_meter`]).
    pub video_frames: u64,
    pub video_lost: u64,
}

/// What the session task knows besides its counters, at the sample time.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(crate) struct SwlGauges {
    /// Smoothed RTT, ms; `None` before the first probe reply.
    pub srtt_ms: Option<f64>,
    /// Media held in the jitter buffer: time until the newest media that
    /// arrived is released, ms; `None` before the playout clock starts.
    pub buffered_ms: Option<f64>,
    /// The session's latency budget in use, ms.
    pub latency_ms: u64,
    /// The start budget, ms, only when the budget may grow (SWIRL-375).
    pub latency_start_ms: Option<u64>,
    /// The feed's outage state (SWIRL-40); `None` before the first video.
    pub feed_state: Option<&'static str>,
    /// Longest time without a new picture in the window, ms; `None`
    /// before the first picture (then fps and frames lost are left out
    /// too).
    pub freeze_ms: Option<u64>,
    /// The bitrate controller's target and floor, kbit/s; `None` while it
    /// sends no target.
    pub target_kbps: Option<u64>,
    pub floor_kbps: Option<u64>,
    pub links: Option<u64>,
    pub links_alive: Option<u64>,
}

/// A window shorter than this gives no frame rate (the last sample of a
/// stopped session may follow the previous one by milliseconds).
pub(crate) const MIN_RATE_WINDOW: Duration = Duration::from_millis(250);

/// `v` rounded to `decimals` places.
fn round_to(v: f64, decimals: i32) -> f64 {
    let scale = 10f64.powi(decimals);
    (v * scale).round() / scale
}

/// One sample of a live session in ingest-media's names: `prev` and `now`
/// are the counters at the start and end of a `window` (architecture §5.4
/// has the table of what each field means here).
pub(crate) fn swl_stats(
    prev: &SwlCounters,
    now: &SwlCounters,
    window: Duration,
    gauges: SwlGauges,
) -> StatsReport {
    let d = |f: fn(&SwlCounters) -> u64| f(now).saturating_sub(f(prev));
    let secs = window.as_secs_f64();
    let kbps = if secs > 0.0 {
        d(|c| c.data_bytes) as f64 * 8.0 / 1000.0 / secs
    } else {
        0.0
    };
    let repaired = d(|c| c.recovered).saturating_sub(d(|c| c.reorder_fills));
    StatsReport {
        kbps: Some(kbps.round()),
        mbps_recv_rate: Some(round_to(kbps / 1000.0, 3)),
        mbps_bandwidth: None,
        mbps_max_bw: None,
        rtt_ms: gauges.srtt_ms.map(|ms| round_to(ms, 1)),
        pkt_recv: Some(d(|c| c.data_packets)),
        pkt_recv_loss: Some(d(|c| c.missing)),
        pkt_recv_drop: Some(d(|c| c.given_up)),
        pkt_recv_retrans: Some(repaired),
        pkt_recv_belated: Some(d(|c| c.too_late)),
        pkt_recv_undecrypt: Some(d(|c| c.auth_failed)),
        pkt_reorder_distance: None,
        ms_rcv_buf: gauges.buffered_ms.map(|ms| ms.max(0.0).round()),
        byte_rcv_buf: None,
        pkt_flight_size: None,
        pkt_recv_loss_total: Some(now.missing),
        pkt_recv_drop_total: Some(now.given_up),
        pkt_recv_undecrypt_total: Some(now.auth_failed),
        byte_recv_total: Some(now.data_bytes),
        latency_ms: Some(gauges.latency_ms),
        latency_start_ms: gauges.latency_start_ms,
        feed_state: gauges.feed_state,
        fps: gauges
            .freeze_ms
            .filter(|_| window >= MIN_RATE_WINDOW)
            .map(|_| round_to(d(|c| c.video_frames) as f64 / secs, 1)),
        frames_lost: gauges.freeze_ms.map(|_| d(|c| c.video_lost)),
        freeze_ms: gauges.freeze_ms,
        target_kbps: gauges.target_kbps,
        floor_kbps: gauges.floor_kbps,
        links: gauges.links,
        links_alive: gauges.links_alive,
        // No incoming skew to read: the TS is built from capture times.
        av_skew_ms: None,
        av_skew_raw_ms: None,
        av_audio_pes_interval_ms: None,
        av_skew_raw_ms_min: None,
        av_skew_raw_ms_max: None,
        av_skew_samples: None,
        video_pes_count: None,
        audio_pes_count: None,
        srtla: None,
    }
}

/// One sample of an SRT input session (SWIRL-87), field for field what
/// ingest-media posts (`stream_relay.py` `_report_stats` with
/// `libsrt.py:get_stats`): `kbps` from the bytes the relay read in the
/// window (rounded), the rest straight from `srt_bstats` with the window
/// counters cleared at each sample. Plus `latency_ms`, the connection's
/// negotiated receive latency (new, see [`StatsReport::latency_ms`]).
/// The A/V skew fields (`av_*`, `*_pes_count`) come from the SRT input's
/// `AvSync` (SWIRL-90), added by the caller.
pub(crate) fn srt_stats(
    window_bytes: u64,
    window: Duration,
    s: Option<&srt::Stats>,
    latency: Duration,
) -> StatsReport {
    let secs = window.as_secs_f64();
    let kbps = if secs > 0.0 {
        window_bytes as f64 * 8.0 / 1000.0 / secs
    } else {
        0.0
    };
    let mut r = StatsReport {
        kbps: Some(kbps.round()),
        latency_ms: Some(latency.as_millis() as u64),
        ..StatsReport::default()
    };
    // ingest-media: stats only with `kbps` when `srt_bstats` fails.
    let Some(s) = s else {
        return r;
    };
    let n = |v: i64| Some(v.max(0) as u64);
    r.mbps_recv_rate = Some(s.mbps_recv_rate);
    r.mbps_bandwidth = Some(s.mbps_bandwidth);
    r.mbps_max_bw = Some(s.mbps_max_bw);
    r.rtt_ms = Some(s.ms_rtt);
    r.pkt_recv = n(s.pkt_recv);
    r.pkt_recv_loss = n(s.pkt_rcv_loss);
    r.pkt_recv_drop = n(s.pkt_rcv_drop);
    r.pkt_recv_retrans = n(s.pkt_rcv_retrans);
    r.pkt_recv_belated = n(s.pkt_rcv_belated);
    r.pkt_recv_undecrypt = n(s.pkt_rcv_undecrypt);
    r.pkt_reorder_distance = n(s.pkt_reorder_distance);
    r.ms_rcv_buf = Some(s.ms_rcv_buf as f64);
    r.byte_rcv_buf = n(s.byte_rcv_buf);
    r.pkt_flight_size = n(s.pkt_flight_size);
    r.pkt_recv_loss_total = n(s.pkt_rcv_loss_total);
    r.pkt_recv_drop_total = n(s.pkt_rcv_drop_total);
    r.pkt_recv_undecrypt_total = n(s.pkt_rcv_undecrypt_total);
    r.byte_recv_total = Some(s.byte_recv_total);
    // NaN or infinity would not serialize as a JSON number.
    for f in [
        &mut r.mbps_recv_rate,
        &mut r.mbps_bandwidth,
        &mut r.mbps_max_bw,
        &mut r.rtt_ms,
        &mut r.ms_rcv_buf,
    ] {
        if f.is_some_and(|v| !v.is_finite()) {
            *f = None;
        }
    }
    r
}

/// `last_bitrate_kbps` of a session end: media bytes over `span`
/// (ingest-media: bytes relayed over the session's life).
pub(crate) fn average_kbps(bytes: u64, span: Duration) -> Option<u32> {
    let secs = span.as_secs_f64();
    (secs > 0.0).then(|| {
        (bytes as f64 * 8.0 / 1000.0 / secs)
            .round()
            .min(f64::from(u32::MAX)) as u32
    })
}
