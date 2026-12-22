use super::*;

// ---------------------------------------------------------------------------
// Run and metrics

/// What one run measured.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Metrics {
    /// Longest interval between released audio frames (capture times),
    /// ms.
    pub audio_gap_ms: u64,
    /// Longest interval between decodable released pictures, ms.
    pub picture_gap_ms: u64,
    /// Frames lost or late at the ingest, by type of the frame sent.
    pub lost_video: u64,
    pub lost_audio: u64,
    pub lost_config: u64,
    /// Sender drops `(reason, type) -> count`.
    pub drops: BTreeMap<(DropKind, u8), u64>,
    /// From the stall start until the target is back at the maximum after
    /// a cut, ms (`None`: no cut; `Some(u64::MAX)`: not back by the end).
    pub recover_ms: Option<u64>,
    /// Lowest target after the stall start.
    pub min_target_kbps: u32,
    /// Target at the stall start.
    pub target_at_stall_kbps: u32,
    /// Longest wait in the cellular uplink path, ms.
    pub peak_queue_ms: u64,
    /// Most a video frame was released after its scheduled time, ms.
    pub video_release_lag_ms: u64,
    /// Times the phone entered the stall state.
    pub stalls: u64,
    pub keyframe_requests_local: u64,
    pub keyframe_requests_ingest: u64,
    /// The link carrying the video when the stall starts.
    pub video_link: u8,
    /// When the phone entered the stall state, ms after the stall start
    /// (negative: before).
    pub stall_entered_ms: Vec<i64>,
    /// Digest of every release and target (determinism check).
    pub digest: u64,
}

impl Metrics {
    pub fn drops_of(&self, kinds: &[DropKind], audio: Option<bool>) -> u64 {
        self.drops
            .iter()
            .filter(|((k, t), _)| {
                kinds.contains(k)
                    && audio.is_none_or(|a| {
                        a == (*t == FrameType::Audio as u8 || *t == FrameType::AudioConfig as u8)
                    })
            })
            .map(|(_, n)| n)
            .sum()
    }
}

fn longest_gap(mut times: Vec<u64>, from: u64, to: u64) -> u64 {
    times.retain(|&t| t >= from && t <= to);
    times.sort_unstable();
    times.dedup();
    let mut best = 0;
    for w in times.windows(2) {
        best = best.max(w[1] - w[0]);
    }
    // A run of the window without any frame at its edges.
    if let (Some(&a), Some(&b)) = (times.first(), times.last()) {
        best = best.max(a - from).max(to - b);
    } else {
        best = to - from;
    }
    best
}

fn fnv(h: &mut u64, v: u64) {
    for b in v.to_le_bytes() {
        *h ^= u64::from(b);
        *h = h.wrapping_mul(0x100_0000_01b3);
    }
}

pub fn run(sc: &Scenario, cand: &Candidate) -> Metrics {
    run_inner(sc, cand, None).metrics
}

/// A two-link run by `setup` (SWIRL-36): `sc` gives the duration, seed
/// and GOP phase; its variant, profile and stall settings are not used
/// (the paths are the setup's).
pub fn run_links(sc: &Scenario, setup: &LinkSetup) -> LinkRun {
    let sc = Scenario {
        two_links: true,
        downlink_dead: false,
        ..*sc
    };
    let cand = Candidate {
        name: "links",
        stall: StallConfig::default(),
        report_after_us: None,
    };
    run_inner(&sc, &cand, Some(setup))
}

fn run_inner(sc: &Scenario, cand: &Candidate, setup: Option<&LinkSetup>) -> LinkRun {
    let mut net = Net {
        up: BTreeMap::new(),
        down: BTreeMap::new(),
        ev: Events::default(),
    };
    let hold = match sc.variant {
        Variant::Hold => Some(HOLD_US),
        Variant::Ride => None,
    };
    net.up.insert(CELL, Path::new(cell_rates(sc.profile), hold));
    let mut cell_down = Path::new(vec![(0, LINK_BPS)], None);
    if sc.downlink_dead && sc.profile == Profile::Stall {
        cell_down
            .dead
            .push((STALL_AT_US, STALL_AT_US + STALL_ZERO_US));
    }
    net.down.insert(CELL, cell_down);
    if sc.two_links {
        net.up.insert(WIFI, Path::new(vec![(0, LINK_BPS)], None));
        net.down.insert(WIFI, Path::new(vec![(0, LINK_BPS)], None));
    }
    if let Some(setup) = setup {
        let seed = sc.seed.wrapping_mul(0x9E37_79B9);
        net.up.insert(
            CELL,
            Path::from_spec(&setup.cell_up, seed ^ 0xCE11, sc.duration_us),
        );
        net.up.insert(
            WIFI,
            Path::from_spec(&setup.wifi_up, seed ^ 0x3171, sc.duration_us),
        );
    }
    let mut phone = Phone::new(sc, cand);
    let mut ingest = Ingest::new(cand, sc.duration_us);
    let mut shares: VecDeque<(u64, Vec<(u8, u8)>)> =
        setup.map_or_else(VecDeque::new, |s| s.shares.iter().cloned().collect());
    let mut limits: VecDeque<LimitChange> =
        setup.map_or_else(VecDeque::new, |s| s.limits.iter().cloned().collect());
    let sample_us = setup.map_or(0, |s| s.sample_us);
    let mut next_sample = 0u64;
    let mut samples = Vec::new();

    // LINK_HELLO on every link at the start.
    let hello = phone.up.hello_on(CELL, pt(0)).expect("seal").expect("link");
    net.send_up(CELL, 0, hello.bytes);
    if sc.two_links {
        let hello = phone.up.hello_on(WIFI, pt(0)).expect("seal").expect("link");
        net.send_up(WIFI, 0, hello.bytes);
    }

    let mut t = 0u64;
    let mut phone_wake = 0u64;
    let mut ingest_wake = 0u64;
    while t <= sc.duration_us {
        phone.clock = t;
        while shares.front().is_some_and(|(from, _)| *from <= t) {
            if let Some((_, pairs)) = shares.pop_front() {
                phone.up.set_link_shares(&pairs);
            }
        }
        while limits.front().is_some_and(|(from, _, _)| *from <= t) {
            if let Some((_, pairs, when)) = limits.pop_front() {
                phone.up.set_link_limits(&pairs, when);
            }
        }
        if sample_us > 0 && t >= next_sample {
            next_sample = t - t % sample_us + sample_us;
            let mut phone_links = Vec::new();
            phone.up.link_stats(pt(t), &mut phone_links);
            let est = ingest.bc.estimator();
            let estimates = [CELL, WIFI]
                .iter()
                .filter_map(|&l| est.link_estimate(l, t))
                .collect();
            samples.push(LinkSample {
                t_us: t,
                phone: phone_links,
                feedback: ingest.feedback(t, 0, false).links,
                ingest: estimates,
                target_kbps: ingest.targets.last().map_or(0, |x| x.1),
                phone_kbps: phone.bitrate.current_kbps(),
            });
        }
        // Encoder output (its own threads).
        let frames = phone.encode(t);
        for f in frames {
            phone.send_frame(f, &mut net, t);
        }
        if phone.paused_until.is_some_and(|p| p <= t) {
            phone.resume(&mut net, t);
        }
        let mut ingest_got = false;
        while let Some(ev) = net.ev.pop_due(t) {
            match ev {
                Ev::ToIngest(l, b) => {
                    ingest.on_datagram(l, b, t);
                    ingest_got = true;
                }
                Ev::ToPhone(l, b) => phone.deliver(Backlog::Datagram(l, b), &mut net, t),
                Ev::Report(r) => phone.deliver(Backlog::Report(r), &mut net, t),
            }
        }
        if ingest_got || t >= ingest_wake {
            ingest.step(&mut net, t);
            ingest_wake = ingest.next_wake(t);
        }
        if t >= phone_wake {
            phone.tick(&mut net, t);
        }
        phone_wake = phone.next_wake(t);
        let next_frame = phone.enc.next_video_us().min(phone.enc.next_audio_us());
        let mut next = phone_wake.min(ingest_wake).min(next_frame);
        if sample_us > 0 {
            next = next.min(next_sample);
        }
        if let Some(&(from, _)) = shares.front() {
            next = next.min(from);
        }
        if let Some(&(from, _, _)) = limits.front() {
            next = next.min(from);
        }
        if let Some(e) = net.ev.next_at() {
            next = next.min(e);
        }
        t = next.max(t + 1);
    }
    // Flush the ingest's jitter buffer.
    let end = sc.duration_us + LATENCY_US + 500_000;
    while t <= end {
        while let Some(ev) = net.ev.pop_due(t) {
            if let Ev::ToIngest(l, b) = ev {
                ingest.on_datagram(l, b, t);
            }
        }
        ingest.step(&mut net, t);
        t += INGEST_STEP_US;
    }
    let path_drops = [CELL, WIFI].map(|l| net.up.get(&l).map_or(0, |p| p.dropped));
    LinkRun {
        metrics: metrics(sc, &phone, &ingest, &net),
        targets: ingest.targets.clone(),
        cuts: std::mem::take(&mut ingest.cuts),
        samples,
        path_drops,
    }
}

fn metrics(sc: &Scenario, phone: &Phone, ingest: &Ingest, net: &Net) -> Metrics {
    let from = WARMUP_US;
    let to = sc.duration_us.saturating_sub(LATENCY_US);
    // Audio as a listener hears it.
    let audio: Vec<u64> = ingest
        .released
        .iter()
        .filter(|r| r.frame_type == FrameType::Audio)
        .map(|r| r.capture_us)
        .collect();
    let audio_gap = longest_gap(audio, from, to);
    // Pictures: a delta only if every video frame since the keyframe was
    // released.
    let released: BTreeSet<(u8, u64)> = ingest
        .released
        .iter()
        .map(|r| (r.frame_type as u8, r.capture_us))
        .collect();
    let mut ok = false;
    let mut pictures = Vec::new();
    for f in &phone.encoded {
        match f.frame_type {
            FrameType::VideoKey | FrameType::VideoDelta => {
                let got = released.contains(&(f.frame_type as u8, f.capture_us));
                ok = got && (f.frame_type == FrameType::VideoKey || ok);
                if ok {
                    pictures.push(f.capture_us);
                }
            }
            _ => {}
        }
    }
    let picture_gap = longest_gap(pictures, from, to);
    // Losses at the ingest, typed by what the phone sent.
    let (mut lv, mut la, mut lc) = (0, 0, 0);
    let mut count = |t: Option<FrameType>| match t {
        Some(FrameType::VideoKey | FrameType::VideoDelta) => lv += 1,
        Some(FrameType::Audio) => la += 1,
        _ => lc += 1,
    };
    for &(first, n, _) in &ingest.lost {
        for i in 0..n {
            let fs = first.wrapping_add(i);
            count(phone.started.get(&fs).map(|s| s.0));
        }
    }
    for &(fs, ft) in &ingest.late {
        count(phone.started.get(&fs).map(|s| s.0).or(Some(ft)));
    }
    // Bitrate recovery.
    let at = |t0: u64| {
        ingest
            .targets
            .iter()
            .rev()
            .find(|(t, _)| *t <= t0)
            .map_or(0, |x| x.1)
    };
    let stall_at = STALL_AT_US;
    let after: Vec<(u64, u32)> = ingest
        .targets
        .iter()
        .copied()
        .filter(|(t, _)| *t >= stall_at)
        .collect();
    let first_cut = after.iter().position(|&(_, k)| k < MAX_KBPS);
    let recover_ms = first_cut.map(|i| {
        after[i..]
            .iter()
            .find(|&&(_, k)| k >= MAX_KBPS)
            .map_or(u64::MAX, |&(t, _)| (t - stall_at) / 1000)
    });
    let min_target = after.iter().map(|x| x.1).min().unwrap_or(0);
    let lag = ingest
        .released
        .iter()
        .filter(|r| r.frame_type.is_video() && r.capture_us >= from)
        .map(|r| r.lag_us)
        .max()
        .unwrap_or(0);
    let mut digest = 0xcbf2_9ce4_8422_2325u64;
    for r in &ingest.released {
        fnv(&mut digest, r.capture_us);
        fnv(&mut digest, r.frame_type as u64);
    }
    for &(t, k) in &ingest.targets {
        fnv(&mut digest, t);
        fnv(&mut digest, u64::from(k));
    }
    Metrics {
        audio_gap_ms: audio_gap / 1000,
        picture_gap_ms: picture_gap / 1000,
        lost_video: lv,
        lost_audio: la,
        lost_config: lc,
        drops: phone
            .drops
            .iter()
            .filter(|((k, _), _)| *k != DropKind::NotConnected)
            .map(|(&k, &v)| (k, v))
            .collect(),
        recover_ms,
        min_target_kbps: min_target,
        target_at_stall_kbps: at(stall_at),
        peak_queue_ms: net.up[&CELL].peak_sojourn_us / 1000,
        video_release_lag_ms: lag / 1000,
        stalls: phone.up.stats().stalls,
        keyframe_requests_local: phone.local_keyframe_requests,
        keyframe_requests_ingest: ingest.keyframe_requests,
        video_link: phone.video_link_at_stall.unwrap_or(u8::MAX),
        stall_entered_ms: phone
            .stall_entered
            .iter()
            .map(|&t| (t as i64 - STALL_AT_US as i64) / 1000)
            .collect(),
        digest,
    }
}
