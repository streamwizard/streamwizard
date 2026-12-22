use super::*;

fn types(frames: &[Got]) -> Vec<FrameType> {
    frames.iter().map(|f| f.frame_type).collect()
}

/// The plugin's frames are `want` (type and bytes, original timestamp):
/// video in order, audio in order (how they interleave depends on timing;
/// audio configs come with the gate).
fn assert_frames(got: &[Got], want: &[protocol::Frame]) {
    let video = |t: FrameType| t.is_video();
    let audio = |t: FrameType| t == FrameType::Audio;
    // CLOCK_MAP follows the release offset's slew in 1 ms steps. Audio
    // stamps are sample-continuous, within 0.75 AAC frame of the release
    // time (17.4 ms at 44.1 kHz), and an audio frame's original timestamp
    // moves with its stamp (the fixture's repeats leave sub-frame holes).
    for (kind, pick, tolerance) in [
        ("video", &video as &dyn Fn(FrameType) -> bool, 1_000),
        ("audio", &audio, 18_500),
    ] {
        let g: Vec<Got> = got.iter().filter(|f| pick(f.frame_type)).cloned().collect();
        let w: Vec<protocol::Frame> = want
            .iter()
            .filter(|f| pick(f.frame_type))
            .cloned()
            .collect();
        eprintln!("{kind}: {} got, {} expected", g.len(), w.len());
        let off = assert_in_order(&g, &w, tolerance);
        eprintln!("{kind}: original timestamps at most {off} µs off");
    }
}

/// Returns the largest |original timestamp − PTS|, µs.
fn assert_in_order(got: &[Got], want: &[protocol::Frame], tolerance_us: u64) -> u64 {
    assert_eq!(got.len(), want.len(), "frame count");
    let mut worst = 0;
    for (i, (x, y)) in got.iter().zip(want).enumerate() {
        assert!(
            x.frame_type == y.frame_type && x.data == y.data,
            "frame {i}: {:?} vs {:?}",
            x.frame_type,
            y.frame_type
        );
        if let Some(ts) = x.timing.original_capture_ts {
            worst = worst.max(ts.abs_diff(y.capture_ts));
            assert!(
                ts.abs_diff(y.capture_ts) <= tolerance_us,
                "frame {i}: {ts} vs {}",
                y.capture_ts
            );
        }
    }
    worst
}

/// The main path: live, configs and keyframe first, every frame of the TS
/// in order with its own timestamp and a capture age; a slot subscribed
/// mid-stream starts at the next keyframe (its keyframe request is only
/// counted); the SRT output is unchanged; offline at the end.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn srt_sender_reaches_a_subscribed_plugin() {
    let rest = MockServer::start().await;
    let psecret = secret(165);
    let ingest = ingest("srt-plugin-main", &rest, &psecret, |_| {}).await;
    let (client, log) = plugin(&ingest, psecret, &[0]).await;
    let ts = messages_of(&fixture_packets(1));
    let (want, gaps) = demuxed(&ts);
    assert!(gaps.is_empty());
    // OBS attaches once the session is up, before the stream starts.
    let sock = connect(ingest.srt_in_addr.unwrap());
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    let puller = Puller::start(ingest.srt_addr.unwrap());
    let c = puller.connected.clone();
    assert!(wait_for(Duration::from_secs(3), || c.load(Ordering::SeqCst)).await);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let started = Instant::now();
    let sender = send_on(sock, &ts);
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(3), || l.lock().unwrap().state(0)
            == Some(SlotState::Live))
        .await,
        "feed live"
    );
    let live_after = started.elapsed();
    // A second slot mid-stream: the registry wants a keyframe for it.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    client.set_subscriptions(subscribe(&[0, 1])).unwrap();
    join(sender).await;
    wait_done(&log).await;
    let snap = ingest.snap();
    let (slot0, slot1) = {
        let l = log.lock().unwrap();
        (l.slot(0), l.slot(1))
    };
    eprintln!(
        "live after {live_after:?}; slot 0 {} frames, slot 1 {}; plugin stats {:?}",
        slot0.len(),
        slot1.len(),
        client.stats().downlink
    );

    // Configs and keyframe first, then every frame the TS carries.
    assert_eq!(
        types(&slot0[..3]),
        [
            FrameType::VideoConfig,
            FrameType::AudioConfig,
            FrameType::VideoKey
        ]
    );
    let expected = gated(&want, &gaps, start_pts(&slot0));
    assert_frames(&slot0, &expected);
    // Released: everything after the start window's skip, nothing late.
    assert!(
        snap.srt_in_plugin_frames >= expected.len() as u64
            && snap.srt_in_plugin_frames <= want.len() as u64,
        "{} released, {} expected at the plugin, {} demuxed",
        snap.srt_in_plugin_frames,
        expected.len(),
        want.len()
    );
    assert_eq!(snap.srt_in_plugin_video_gaps, 0);
    assert_timing(&snap);
    eprintln!(
        "release jitter max {} µs",
        snap.srt_in_plugin_release_jitter_max_us
    );
    // A capture age: the SRT latency, the release offset (the start
    // window's largest delay + hold), the plugin budget.
    let ages: Vec<i64> = slot0
        .iter()
        .filter_map(|g| g.timing.capture_age_us)
        .collect();
    let mut ages = ages;
    // The first frames come before the plugin's clock sync.
    assert!(
        ages.len() * 4 >= slot0.len() * 3,
        "{} of {}",
        ages.len(),
        slot0.len()
    );
    ages.sort_unstable();
    let median = ages[ages.len() / 2];
    eprintln!(
        "capture age: min {} median {median} max {} µs",
        ages[0],
        ages[ages.len() - 1]
    );
    assert!(ages[0] > 0 && ages[ages.len() - 1] < 3_000_000, "{ages:?}");
    // The mid-stream slot starts at a keyframe with its configs.
    assert!(!slot1.is_empty(), "slot 1 got media");
    assert_eq!(slot1[0].frame_type, FrameType::VideoConfig);
    assert!(
        snap.srt_in_plugin_keyframe_requests >= 1,
        "the new subscriber's keyframe request is counted"
    );
    // Release spacing follows the PTS: audio arrives evenly.
    let audio: Vec<Instant> = slot0
        .iter()
        .filter(|f| f.frame_type == FrameType::Audio)
        .map(|f| f.at)
        .collect();
    let span = *audio.last().unwrap() - audio[0];
    assert!(span > Duration::from_secs(4), "{span:?}");

    // The SRT output, next to it: remuxed from the same released frames
    // (SWIRL-186, the default), a clean TS from a keyframe on. The bytes
    // are the sender's only with `SWL_SRT_RELAY=passthrough`
    // (`srt_input.rs`).
    let bytes = puller.finish().await;
    let d = ingest::ts::demux::demux(&bytes).expect("the remuxed TS demuxes");
    assert_eq!(d.cc_errors, 0);
    let video: Vec<_> = d.stream_pes(ingest::ts::PID_VIDEO).collect();
    assert!(video[0].random_access, "starts at a keyframe");
    assert!(
        video.len() >= 100 && d.stream_pes(ingest::ts::PID_AUDIO).count() >= 150,
        "{} video PES",
        video.len()
    );
    client.stop();
    ingest.stop().await;
}

/// Three TS packets of the video PID lost: the plugin's slot waits for the
/// next keyframe (no delta, no audio until then) and goes on from there.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn video_loss_waits_for_the_next_keyframe() {
    let rest = MockServer::start().await;
    let psecret = secret(166);
    let ingest = ingest("srt-plugin-loss", &rest, &psecret, |_| {}).await;
    let (client, log) = plugin(&ingest, psecret, &[0]).await;

    let mut packets = fixture_packets(1);
    let at = packets
        .iter()
        .position(|(t, p)| pid(p) == PID_VIDEO && *t >= Duration::from_millis(1500))
        .unwrap();
    let mut dropped = 0;
    packets.retain({
        let mut i = 0;
        move |(_, p)| {
            i += 1;
            let drop = i > at && pid(p) == PID_VIDEO && dropped < 3;
            dropped += usize::from(drop);
            !drop
        }
    });
    let ts = messages_of(&packets);
    let (want, gaps) = demuxed(&ts);
    assert_eq!(gaps.len(), 1);
    let key = gaps[0]
        + want[gaps[0]..]
            .iter()
            .position(|f| f.frame_type == FrameType::VideoKey)
            .unwrap();
    let resume = want[..key]
        .iter()
        .rposition(|f| f.frame_type == FrameType::VideoConfig)
        .unwrap();
    assert!(resume >= gaps[0]);

    join(send(ingest.srt_in_addr.unwrap(), &ts)).await;
    wait_done(&log).await;
    let got = log.lock().unwrap().slot(0);
    let snap = ingest.snap();
    eprintln!(
        "{} frames, gap after {}, resume at {resume}; {:?}",
        got.len(),
        gaps[0],
        client.stats().downlink
    );
    assert_eq!(snap.srt_in_plugin_video_gaps, 1);
    // The plugin's gate: everything up to the gap, then from the configs
    // of the next keyframe on.
    assert_frames(&got, &gated(&want, &gaps, start_pts(&got)));
    // What the gate held back: the deltas are gone in the ingest already,
    // the audio while waiting at the plugin connection.
    assert!(
        want[gaps[0]..resume]
            .iter()
            .all(|f| f.frame_type == FrameType::Audio),
        "only audio between the gap and the next keyframe's configs"
    );
    client.stop();
    ingest.stop().await;
}

/// The sender's camera stops for 4 s while audio goes on (no TS loss): the
/// feed stays live, audio keeps reaching the plugin, video comes back with
/// the next keyframe.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn video_hole_keeps_the_feed_live_and_audio_flowing() {
    let rest = MockServer::start().await;
    let psecret = secret(167);
    let ingest = ingest("srt-plugin-hole", &rest, &psecret, |_| {}).await;
    let (client, log) = plugin(&ingest, psecret, &[0]).await;

    let (from, to) = (2_000_000u64, 6_000_000u64);
    let video = [
        FrameType::VideoConfig,
        FrameType::VideoKey,
        FrameType::VideoDelta,
    ];
    let frames: Vec<MediaFrame> = fake_phone::repeat_av(&fixture_frames(), 30.0, 2)
        .into_iter()
        .filter(|f| !(video.contains(&f.frame_type) && (from..to).contains(&f.ts_us)))
        .collect();
    assert_eq!(
        frames
            .iter()
            .find(|f| video.contains(&f.frame_type) && f.ts_us >= to)
            .unwrap()
            .frame_type,
        FrameType::VideoConfig,
        "video comes back at a keyframe"
    );
    let ts = messages_of(&packets_of(&frames));
    let (want, gaps) = demuxed(&ts);
    assert!(gaps.is_empty());

    let started = Instant::now();
    join(send(ingest.srt_in_addr.unwrap(), &ts)).await;
    wait_done(&log).await;
    let (got, states) = {
        let l = log.lock().unwrap();
        (l.slot(0), l.states.clone())
    };
    let snap = ingest.snap();
    assert_eq!(snap.srt_in_plugin_video_gaps, 0);
    assert_frames(&got, &gated(&want, &gaps, start_pts(&got)));
    assert_timing(&snap);
    // Live once, until the end.
    let live: Vec<SlotState> = states.iter().filter(|s| s.1 == 0).map(|s| s.2).collect();
    assert_eq!(
        live,
        [SlotState::Offline, SlotState::Live, SlotState::Offline]
    );
    // Audio during the hole (arrival time from the stream start, with the
    // SRT latency and the hold).
    let t = |f: &Got| f.at.saturating_duration_since(started);
    let in_hole = |f: &&Got| {
        let at = t(f);
        at > Duration::from_millis(2_700) && at < Duration::from_millis(6_000)
    };
    let audio = got
        .iter()
        .filter(in_hole)
        .filter(|f| f.frame_type == FrameType::Audio)
        .count();
    let video_in_hole = got
        .iter()
        .filter(in_hole)
        .filter(|f| f.frame_type.is_video())
        .count();
    eprintln!("in the hole: {audio} audio, {video_in_hole} video frames");
    assert!(audio > 140, "about 3.3 s of audio: {audio}");
    assert_eq!(video_in_hole, 0);
    let back = got
        .iter()
        .position(|f| f.frame_type.is_video() && t(f) > Duration::from_millis(3_000))
        .unwrap();
    assert_eq!(got[back].frame_type, FrameType::VideoConfig);
    assert_eq!(got[back + 2].frame_type, FrameType::VideoKey);
    client.stop();
    ingest.stop().await;
}

/// `SWL_SRT_PLUGIN_FEED=false`: the plugin's slot stays offline and gets
/// nothing; the SRT output still gets every byte (in passthrough; the
/// remuxed output without a plugin feed is in `srt_remux.rs`).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn plugin_feed_off_leaves_only_the_srt_output() {
    let rest = MockServer::start().await;
    let psecret = secret(168);
    let ingest = ingest("srt-plugin-off", &rest, &psecret, |c| {
        c.srt_input_settings.plugin_feed = false;
        c.srt_input_settings.relay = ingest::srt_in::RelayMode::Passthrough;
    })
    .await;
    let (client, log) = plugin(&ingest, psecret, &[0]).await;
    let ts = messages_of(&fixture_packets(1));
    let sock = connect(ingest.srt_in_addr.unwrap());
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    let puller = Puller::start(ingest.srt_addr.unwrap());
    let c = puller.connected.clone();
    assert!(wait_for(Duration::from_secs(3), || c.load(Ordering::SeqCst)).await);
    tokio::time::sleep(Duration::from_millis(300)).await;
    join(send_on(sock, &ts)).await;
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions_ended
            == 1)
        .await
    );
    let bytes = puller.finish().await;
    assert!(bytes == ts.bytes, "the TS arrives unchanged");
    let snap = ingest.snap();
    assert_eq!(snap.srt_in_plugin_frames, 0);
    {
        let l = log.lock().unwrap();
        assert!(l.frames.is_empty());
        assert!(
            l.states.iter().all(|s| s.2 == SlotState::Offline),
            "{:?}",
            l.states
        );
        assert_eq!(l.connection, [Connection::Connected]);
    }
    client.stop();
    ingest.stop().await;
}
