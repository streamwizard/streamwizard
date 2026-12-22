use super::*;

/// What the plugin got in [`lost_phone_audio`].
struct LostAudio {
    /// Feed-0 audio frames at the plugin's receiver, in order.
    audio: Vec<Frame>,
    /// Audio frames lost on the way.
    holes: u64,
    stats: ingest::server::StatsSnapshot,
    report: String,
}

/// A phone stream at real time with every 50th audio frame lost, in the
/// first half of the clip as a `frame_seq` gap (withheld), in the second
/// as a pure `capture_ts` gap (never sent, as a frame the phone's sender
/// dropped), into an ingest with `mode` and a subscribed plugin client.
/// `n`: distinct session ids and directories per test.
async fn lost_phone_audio(n: u8, name: &str, mode: ingest::plugin::PluginAudioMode) -> LostAudio {
    let mock = MockServer::start().await;
    let id = session_id(n.into());
    let key_phone = secret(n);
    mock_session(&mock, id, &key_phone, in_a_day()).await;
    let pid = plugin_id(n.into());
    let psecret = secret(n + 1);
    let file = dev_sessions(&format!("{name}-sessions"), pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start(name, &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
        c.plugin_audio = mode;
    })
    .await;
    let mut client = Client::new(
        ingest.plugin_addr.unwrap(),
        pid,
        &psecret,
        Role::PluginClient,
    )
    .await;
    client.apply(&set(1, &[(0, "out-1")])).await;

    let mut frames = fixture_frames();
    let every = fake_phone::every_nth_audio(&frames, 50);
    let half = frames.len() / 2;
    let (withheld, never_sent): (BTreeSet<usize>, BTreeSet<usize>) =
        every.iter().partition(|&&i| i < half);
    for &i in never_sent.iter().rev() {
        frames.remove(i);
    }
    let holes = (withheld.len() + never_sent.len()) as u64;
    assert!(!withheld.is_empty() && !never_sent.is_empty());
    let expected = (frames.len() - withheld.len()) as u64;
    let mut config = phone_config(ingest.addr, id, key_phone, frames);
    config.speed = 1.0;
    config.withhold_frames = withheld;
    let phone = tokio::spawn(fake_phone::run(config));
    let stats = ingest.stats.clone();
    assert!(
        client
            .pump_until(Instant::now() + Duration::from_secs(20), |_| {
                stats.snapshot().frames_released >= expected
            })
            .await,
        "phone stream released"
    );
    // The plugin's own budget (300 ms) after the last release.
    client.pump(Duration::from_millis(800)).await;
    let report = phone.await.unwrap().expect("fake phone runs");
    let audio = client
        .seen
        .frames
        .iter()
        .map(|(_, f)| f)
        .filter(|f| f.feed_id == 0 && f.frame_type == FrameType::Audio)
        .cloned()
        .collect();
    let stats = stats.snapshot();
    ingest.stop().await;
    LostAudio {
        audio,
        holes,
        stats,
        report: format!("{report:?}"),
    }
}

fn silent_count(audio: &[Frame]) -> u64 {
    audio
        .iter()
        .filter(|f| f.data == ingest::silence::SILENT_LC_STEREO)
        .count() as u64
}

/// SWIRL-183, end to end at real time (`continuous`): phone audio on the
/// plugin path is sample-continuous with its holes filled. Every 50th
/// audio frame is lost ([`lost_phone_audio`]); the plugin's receiver gets
/// a silent AAC frame in each hole and audio `capture_ts` one AAC frame
/// apart throughout.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn lost_phone_audio_reaches_the_plugin_as_silence() {
    let LostAudio {
        audio,
        holes,
        stats: s,
        report,
    } = lost_phone_audio(
        183,
        "plugin-audio",
        ingest::plugin::PluginAudioMode::Continuous,
    )
    .await;
    let silent = audio
        .iter()
        .filter(|f| f.data == ingest::silence::SILENT_LC_STEREO)
        .count() as u64;
    let steps: Vec<(usize, i64)> = audio
        .windows(2)
        .enumerate()
        .map(|(i, w)| (i, w[1].capture_ts as i64 - w[0].capture_ts as i64))
        .filter(|&(_, d)| !(21_333..=21_334).contains(&d))
        .collect();
    eprintln!(
        "phone {report}\nplugin got {} audio frames, {silent} silent; holes {holes}; \
         ingest: filled {}, unfilled {}, dropped {}, inserted {}, resyncs {}; steps {steps:?}",
        audio.len(),
        s.plugin_audio_silence_frames,
        s.plugin_audio_gaps_unfilled,
        s.plugin_audio_drift_dropped,
        s.plugin_audio_drift_inserted,
        s.plugin_audio_resyncs,
    );
    assert!(audio.len() > 200, "{} audio frames", audio.len());
    assert_eq!(steps, [], "audio capture_ts one AAC frame apart");
    assert_eq!(
        (s.plugin_audio_resyncs, s.plugin_audio_gaps_unfilled),
        (0, 0)
    );
    assert_eq!(
        silent,
        s.plugin_audio_silence_frames + s.plugin_audio_drift_inserted,
        "every silent frame the ingest made reached the plugin"
    );
    // A drift correction under load may take one hole's silent frame
    // instead of a real frame; otherwise every hole has its frame.
    assert!(
        s.plugin_audio_silence_frames <= holes
            && s.plugin_audio_silence_frames + s.plugin_audio_drift_dropped >= holes,
        "{} filled for {holes} holes",
        s.plugin_audio_silence_frames
    );
}

/// SWIRL-175, end to end at real time (`release`, the default): the same
/// losses ([`lost_phone_audio`]); every frame keeps its release time, so
/// nothing is left out or inserted for drift, and each hole gets one
/// silent frame between its neighbours: audio `capture_ts` strictly
/// increasing, between 0.5 and 1.5 AAC frames apart.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn lost_phone_audio_reaches_the_plugin_as_silence_at_release_times() {
    let LostAudio {
        audio,
        holes,
        stats: s,
        report,
    } = lost_phone_audio(
        175,
        "plugin-audio-release",
        ingest::plugin::PluginAudioMode::Release,
    )
    .await;
    let silent = silent_count(&audio);
    let steps: Vec<i64> = audio
        .windows(2)
        .map(|w| w[1].capture_ts as i64 - w[0].capture_ts as i64)
        .collect();
    let (lo, hi) = (
        steps.iter().copied().min().unwrap_or(0),
        steps.iter().copied().max().unwrap_or(0),
    );
    eprintln!(
        "phone {report}\nplugin got {} audio frames, {silent} silent; holes {holes}; \
         ingest: filled {}, unfilled {}, dropped {}, inserted {}, resyncs {}; \
         capture_ts steps {lo}..={hi} µs",
        audio.len(),
        s.plugin_audio_silence_frames,
        s.plugin_audio_gaps_unfilled,
        s.plugin_audio_drift_dropped,
        s.plugin_audio_drift_inserted,
        s.plugin_audio_resyncs,
    );
    assert!(audio.len() > 200, "{} audio frames", audio.len());
    assert!(
        (10_667..=32_000).contains(&lo) && (10_667..=32_000).contains(&hi),
        "audio capture_ts {lo}..={hi} µs apart"
    );
    assert_eq!(
        (
            s.plugin_audio_drift_dropped,
            s.plugin_audio_drift_inserted,
            s.plugin_audio_resyncs,
            s.plugin_audio_gaps_unfilled
        ),
        (0, 0, 0, 0)
    );
    assert_eq!(s.plugin_audio_silence_frames, holes, "a frame per hole");
    assert_eq!(silent, holes, "every silent frame reached the plugin");
}
