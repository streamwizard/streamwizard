use super::analysis::*;
use super::*;

/// SWIRL-335: a sender closes while the ingest's SRT latency (1 s here)
/// still holds its last second. The relay used to stop at the break: that
/// second never came out of libsrt, and the PES it ended in went out cut
/// (ffmpeg: "error while decoding MB ..."), skip frames on top of it. Now
/// every message the sender delivered is read at its play time, and the
/// caller gets every video frame from its first keyframe to the sender's
/// last one, each whole, then only the skip frames of the hold for a
/// reconnect.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_sender_close_keeps_the_tail() {
    let name = "remux-close-tail";
    let s = Stream::new(Codec::H264, Audio::Stereo48, 5);
    let (ingest, _control) = ingest(name, |c| {
        c.srt_input_settings.latency = Duration::from_secs(1);
    })
    .await;
    let puller = Puller::start(ingest.srt_addr.unwrap());
    let sock = connect(ingest.srt_in_addr.unwrap());
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().srt_in_sessions
            == 1)
        .await
    );
    puller.wait_connected().await;
    let sock = join(send(sock, s.messages.clone(), false)).await;
    // A moment for the sender's own queue, far less than the latency.
    tokio::time::sleep(Duration::from_millis(50)).await;
    drop(sock);
    assert!(
        wait_for(Duration::from_secs(15), || stats
            .snapshot()
            .srt_in_sessions_ended
            == 1)
        .await
    );
    let got = puller.finish().await;
    let snap = ingest.stop().await;
    assert_eq!(
        snap.srt_in_messages,
        s.messages.len() as u64,
        "every message the sender sent was read"
    );
    let bytes = concat(&got);
    let r = analyze(&bytes, std::slice::from_ref(&s));
    r.print(name);
    eprintln!(
        "{name}: late {} late dropped {} steps {}/{} gaps {} lost {}",
        snap.srt_in_plugin_late_frames,
        snap.srt_in_remux_late_dropped,
        snap.srt_in_release_steps_up,
        snap.srt_in_release_steps_down,
        snap.srt_in_plugin_video_gaps,
        snap.srt_in_plugin_overflow
    );
    r.assert_clean(name);
    assert_eq!(r.skip_frames, 0, "no skip frame before the last real one");
    let ids: Vec<u32> = r.video.iter().filter_map(|v| v.id).collect();
    assert!(ids.windows(2).all(|w| w[1] == w[0] + 1), "{ids:?}");
    assert_eq!(
        ids.last().copied(),
        Some(s.video_at.len() as u32 - 1),
        "ends with the sender's last frame"
    );
    // Each one whole: the access unit the sender sent.
    let input = s.bytes();
    let sent = demux(&input).unwrap();
    let sent: std::collections::HashMap<u32, &[u8]> = sent
        .stream_pes(PID_VIDEO)
        .filter_map(|p| Some((read_id(&p.data)?, p.data.as_slice())))
        .collect();
    let out = demux(&bytes).unwrap();
    for p in out.stream_pes(PID_VIDEO) {
        if let Some(id) = read_id(&p.data) {
            assert!(sent[&id] == p.data.as_slice(), "video frame {id} cut");
        }
    }
    let file = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{name}.ts"));
    std::fs::write(&file, &bytes).unwrap();
}
