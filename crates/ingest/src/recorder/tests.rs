use super::*;

const SPS_PPS: &[u8] = &[
    0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x0d, 0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80,
];
const IDR: &[u8] = &[0, 0, 1, 0x65, 0x88, 0x84];

fn frame(frame_type: FrameType, data: &[u8]) -> Frame {
    Frame {
        pts_offset: 0,
        feed_id: 0,
        frame_seq: 0,
        capture_ts: 0,
        frame_type,
        priority: 0,
        data: data.to_vec(),
    }
}

fn delta(len: usize) -> Frame {
    let mut d = vec![0x9a; len];
    d[..4].copy_from_slice(&[0, 0, 1, 0x41]);
    frame(FrameType::VideoDelta, &d)
}

fn root(name: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("swl-recorder-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&p);
    fs::create_dir_all(&p).unwrap();
    p
}

fn session(n: u64) -> SessionId {
    SessionId::new(0x0123_4567_89ab_0000 + n).unwrap()
}

fn params(root: &Path, n: u64, max_session: u64, budget: Arc<DiskBudget>) -> RecordingParams {
    RecordingParams {
        root: root.to_owned(),
        session: session(n),
        started: OffsetDateTime::UNIX_EPOCH,
        max_session,
        queue: 64,
        budget,
        stats: Arc::new(ServerStats::default()),
        hook: None,
    }
}

/// A finished recording of `bytes` at `name` in `root`.
fn old_recording(root: &Path, name: &str, bytes: usize) -> PathBuf {
    let d = root.join(name);
    fs::create_dir_all(&d).unwrap();
    fs::write(d.join("feed0.h264"), vec![1u8; bytes]).unwrap();
    d
}

fn start(handle: &mut RecordingHandle) {
    handle.frame(frame(FrameType::VideoConfig, SPS_PPS));
    handle.frame(frame(FrameType::VideoKey, IDR));
}

fn rt() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

#[test]
fn layout_names() {
    assert_eq!(
        recording_dir_key("0123456789abcdef-19700101T000000Z"),
        Some(("19700101T000000Z", 0))
    );
    assert_eq!(
        recording_dir_key("0123456789abcdef-20261122T101500Z-12"),
        Some(("20261122T101500Z", 12))
    );
    for bad in [
        "0123456789ABCDEF-19700101T000000Z",
        "0123456789abcde-19700101T000000Z",
        "0123456789abcdef-19700101T000000",
        "0123456789abcdef-19700101X000000Z",
        "0123456789abcdef-19700101T000000Z-",
        "0123456789abcdef-19700101T000000Z-x",
        "0123456789abcdef-19700101T000000Z-1-2",
        "home",
        "",
    ] {
        assert_eq!(recording_dir_key(bad), None, "{bad}");
    }
    for ok in ["feed0.h264", "feed12.hevc", "feed255.aac"] {
        assert!(is_recording_file(ok), "{ok}");
    }
    for bad in [
        "feed.h264",
        "feed0.mp4",
        "feed0",
        "notes.txt",
        "feed0.h264.bak",
    ] {
        assert!(!is_recording_file(bad), "{bad}");
    }
}

#[test]
fn session_cap_stops_recording_but_not_the_caller() {
    let root = root("session-cap");
    let budget = Arc::new(DiskBudget::open(&root, 1 << 30, false));
    let p = params(&root, 1, 64 * 1024, budget.clone());
    let stats = p.stats.clone();
    let mut h = RecordingHandle::start(p).unwrap();
    start(&mut h);
    // 40 deltas of 4 KiB: the cap (64 KiB, with 4 KiB headroom per
    // frame) stops the recording after about 14.
    for _ in 0..40 {
        h.frame(delta(4096));
        std::thread::sleep(Duration::from_millis(1));
    }
    let out = rt().block_on(h.finish()).unwrap();
    assert_eq!(out.stopped, Some(StopReason::SessionCap));
    let dir = out.dir.unwrap();
    let len = fs::metadata(dir.join("feed0.h264")).unwrap().len();
    assert!(len <= 64 * 1024, "file {len} B within the cap");
    assert!(len >= 32 * 1024, "file {len} B: written until the cap");
    assert_eq!(out.stats.bytes, len);
    assert_eq!(stats.snapshot().recordings_stopped, 1);
    assert_eq!(budget.used(), len);
    assert!(budget.lock().is_empty(), "no longer active");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn total_cap_deletes_oldest_recordings_only() {
    let root = root("total-cap");
    let old1 = old_recording(&root, "00000000000000a1-20260101T000000Z", 40_000);
    let old2 = old_recording(&root, "00000000000000a2-20260101T000000Z-1", 40_000);
    let old3 = old_recording(&root, "00000000000000a0-20260102T000000Z", 40_000);
    // Not this layout, or not only recording files: never deleted.
    let other = root.join("keep-me");
    fs::create_dir_all(&other).unwrap();
    fs::write(other.join("feed0.h264"), vec![2u8; 10_000]).unwrap();
    let mixed = old_recording(&root, "00000000000000b0-20250101T000000Z", 10_000);
    fs::write(mixed.join("notes.txt"), b"x").unwrap();
    // A symlink with the layout's name pointing outside the root.
    let outside = std::env::temp_dir().join(format!("swl-recorder-{}-outside", std::process::id()));
    let _ = fs::remove_dir_all(&outside);
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("feed0.h264"), vec![3u8; 10_000]).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, root.join("00000000000000c0-20240101T000000Z")).unwrap();

    // 40 000 × 3 + 10 000 + 10 001 on disk; the symlink is not followed.
    let budget = Arc::new(DiskBudget::open(&root, 150_000, true));
    assert_eq!(budget.used(), 140_001);
    let p = params(&root, 2, 1 << 30, budget.clone());
    let mut h = RecordingHandle::start(p).unwrap();
    start(&mut h);
    // 20 KiB more: the second delta would pass the cap; clean-up down to
    // 90 % (135 000) skips the mixed directory and deletes only the
    // oldest recording, which makes room for the rest.
    for _ in 0..5 {
        h.frame(delta(4096));
    }
    let out = rt().block_on(h.finish()).unwrap();
    assert_eq!(out.stopped, None);
    assert!(!old1.exists(), "oldest deleted");
    assert!(old2.exists() && old3.exists(), "newer recordings kept");
    assert!(other.join("feed0.h264").exists());
    assert!(mixed.join("notes.txt").exists() && mixed.join("feed0.h264").exists());
    assert!(
        outside.join("feed0.h264").exists(),
        "symlink target untouched"
    );
    assert!(out.dir.unwrap().join("feed0.h264").exists());
    assert!(budget.used() <= 150_000);
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(outside).unwrap();
}

#[test]
fn total_cap_without_anything_to_delete_stops_recording() {
    let root = root("total-full");
    let other = root.join("not-a-recording");
    fs::create_dir_all(&other).unwrap();
    fs::write(other.join("big.bin"), vec![0u8; 90_000]).unwrap();
    let budget = Arc::new(DiskBudget::open(&root, 100_000, true));
    let p = params(&root, 3, 1 << 30, budget.clone());
    let stats = p.stats.clone();
    let mut h = RecordingHandle::start(p).unwrap();
    start(&mut h);
    for _ in 0..10 {
        h.frame(delta(4096));
        std::thread::sleep(Duration::from_millis(1));
    }
    let out = rt().block_on(h.finish()).unwrap();
    assert_eq!(out.stopped, Some(StopReason::TotalCap));
    assert!(budget.used() <= 100_000, "{}", budget.used());
    assert!(other.join("big.bin").exists());
    assert_eq!(stats.snapshot().recordings_stopped, 1);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn total_cap_deletes_nothing_by_default() {
    let root = root("total-default");
    let old1 = old_recording(&root, "00000000000000a1-20260101T000000Z", 40_000);
    let old2 = old_recording(&root, "00000000000000a2-20260102T000000Z", 40_000);
    let budget = Arc::new(DiskBudget::open(&root, 100_000, false));
    assert_eq!(budget.used(), 80_000);
    let p = params(&root, 5, 1 << 30, budget.clone());
    let stats = p.stats.clone();
    let mut h = RecordingHandle::start(p).unwrap();
    start(&mut h);
    for _ in 0..10 {
        h.frame(delta(4096));
        std::thread::sleep(Duration::from_millis(1));
    }
    let out = rt().block_on(h.finish()).unwrap();
    assert_eq!(out.stopped, Some(StopReason::TotalCap));
    assert_eq!(stats.snapshot().recordings_stopped, 1);
    for d in [&old1, &old2] {
        let f = fs::read(d.join("feed0.h264")).unwrap();
        assert_eq!(f, vec![1u8; 40_000], "{} untouched", d.display());
    }
    assert!(budget.used() <= 100_000, "{}", budget.used());
    fs::remove_dir_all(root).unwrap();
}

/// Recordings deleted by hand free their part of the total cap at once.
#[test]
fn deleting_recordings_by_hand_frees_the_total_cap() {
    let root = root("total-by-hand");
    let old = old_recording(&root, "00000000000000a1-20260101T000000Z", 90_000);
    let budget = Arc::new(DiskBudget::open(&root, 100_000, false));
    let record = |n: u64| {
        let p = params(&root, n, 1 << 30, budget.clone());
        let mut h = RecordingHandle::start(p).unwrap();
        start(&mut h);
        for _ in 0..5 {
            h.frame(delta(4096));
        }
        rt().block_on(h.finish()).unwrap()
    };
    let full = record(6);
    assert_eq!(full.stopped, Some(StopReason::TotalCap));

    fs::remove_dir_all(&old).unwrap();
    let after = record(7);
    assert_eq!(after.stopped, None);
    assert_eq!(budget.used(), full.stats.bytes + after.stats.bytes);
    fs::remove_dir_all(root).unwrap();
}

/// With clean-up on, a recording deleted by hand counts first: nothing
/// more is deleted than needed.
#[test]
fn deleting_by_hand_spares_the_other_recordings() {
    let root = root("total-by-hand-cleanup");
    let old1 = old_recording(&root, "00000000000000a1-20260101T000000Z", 40_000);
    let old2 = old_recording(&root, "00000000000000a2-20260102T000000Z", 40_000);
    let budget = DiskBudget::open(&root, 100_000, true);
    fs::remove_dir_all(&old2).unwrap();
    assert!(budget.make_room(30_000));
    assert!(old1.exists(), "40 000 + 30 000 fit without a deletion");
    fs::remove_dir_all(root).unwrap();
}

/// A recording being written counts with all its bytes, also those its
/// writer still buffers.
#[test]
fn buffered_bytes_of_a_running_recording_count() {
    let root = root("total-buffered");
    let budget = Arc::new(DiskBudget::open(&root, 100_000, false));
    let mut h = RecordingHandle::start(params(&root, 8, 1 << 30, budget.clone())).unwrap();
    start(&mut h);
    for _ in 0..5 {
        h.frame(delta(4096));
    }
    let deadline = Instant::now() + Duration::from_secs(30);
    while budget.used() < 5 * 4096 {
        assert!(Instant::now() < deadline, "{}", budget.used());
        std::thread::yield_now();
    }
    let used = budget.used();
    assert!(!budget.make_room(90_000));
    assert_eq!(budget.used(), used);
    rt().block_on(h.finish()).unwrap();
    assert_eq!(budget.used(), used);
    fs::remove_dir_all(root).unwrap();
}

/// Files deleted before a clean-up failed are counted as free.
#[cfg(unix)]
#[test]
fn a_failed_clean_up_counts_what_it_freed() {
    let root = root("cleanup-partial");
    let old = old_recording(&root, "00000000000000a1-20260101T000000Z", 40_000);
    let budget = DiskBudget::open(&root, 100_000, true);
    // The files go, but rmdir refuses a path that ends in `.`.
    assert!(budget.remove_recording(&old.join(".")).is_err());
    assert!(old.exists() && !old.join("feed0.h264").exists());
    assert_eq!(budget.used(), 0);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn full_queue_drops_without_blocking_and_marks_a_video_gap() {
    let root = root("queue-full");
    let budget = Arc::new(DiskBudget::open(&root, 1 << 30, false));
    // (gate open, frames the writer took from the queue)
    let gate = Arc::new((Mutex::new((false, 0u64)), std::sync::Condvar::new()));
    let g = gate.clone();
    let mut p = params(&root, 4, 1 << 30, budget);
    p.queue = 4;
    p.hook = Some(WriteHook(Arc::new(move || {
        let (state, cv) = &*g;
        let mut state = state.lock().unwrap();
        state.1 += 1;
        cv.notify_all();
        while !state.0 {
            state = cv.wait(state).unwrap();
        }
        Ok(())
    })));
    let stats = p.stats.clone();
    let mut h = RecordingHandle::start(p).unwrap();
    start(&mut h);
    // Wait until the writer holds the first frame at the closed gate:
    // from here on it takes nothing more, so no slot frees mid-burst.
    {
        let (state, cv) = &*gate;
        let (state, timeout) = cv
            .wait_timeout_while(state.lock().unwrap(), Duration::from_secs(30), |s| s.1 < 1)
            .unwrap();
        assert!(!timeout.timed_out(), "writer took {} frames", state.1);
    }
    let t = Instant::now();
    for _ in 0..100 {
        h.frame(delta(100));
    }
    assert!(t.elapsed() < Duration::from_millis(100), "never blocks");
    // The writer holds one frame, the queue four.
    assert!(h.dropped() >= 90, "{}", h.dropped());
    assert_eq!(stats.snapshot().recording_frames_dropped, h.dropped());
    assert!(h.pending_gap.contains(&0), "dropped video: gap pending");
    // The next keyframe after the gap is written, deltas before it not.
    // Open the gate and wait until the writer took every queued frame:
    // the queue is then empty, so the next three frames all fit.
    {
        let queued = 2 + 100 - h.dropped();
        let (state, cv) = &*gate;
        let mut state = state.lock().unwrap();
        state.0 = true;
        cv.notify_all();
        let (state, timeout) = cv
            .wait_timeout_while(state, Duration::from_secs(30), |s| s.1 < queued)
            .unwrap();
        assert!(!timeout.timed_out(), "writer took {} of {queued}", state.1);
    }
    h.frame(delta(100)); // skipped: gap
    h.frame(frame(FrameType::VideoKey, IDR));
    h.frame(delta(100));
    let out = rt().block_on(h.finish()).unwrap();
    assert_eq!(out.stopped, None);
    assert_eq!(out.stats.video_skipped, 1);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn write_error_stops_recording_and_later_frames_are_ignored() {
    let root = root("write-error");
    let budget = Arc::new(DiskBudget::open(&root, 1 << 30, false));
    let calls = Arc::new(AtomicU64::new(0));
    let c = calls.clone();
    let mut p = params(&root, 5, 1 << 30, budget);
    p.hook = Some(WriteHook(Arc::new(move || {
        if c.fetch_add(1, Ordering::Relaxed) >= 3 {
            Err(io::Error::other("disk on fire"))
        } else {
            Ok(())
        }
    })));
    let stats = p.stats.clone();
    let mut h = RecordingHandle::start(p).unwrap();
    start(&mut h);
    h.frame(delta(100));
    h.frame(delta(100)); // fails
    // Wait until the writer saw the error and stopped.
    let deadline = Instant::now() + Duration::from_secs(30);
    while !h.stopped.load(Ordering::Relaxed) {
        assert!(Instant::now() < deadline, "writer did not stop");
        std::thread::yield_now();
    }
    for _ in 0..10 {
        h.frame(delta(100));
    }
    assert!(h.tx.is_none(), "handle closed after the writer stopped");
    let out = rt().block_on(h.finish()).unwrap();
    assert_eq!(out.stopped, Some(StopReason::WriteError));
    assert_eq!(out.stats.video_frames, 2);
    assert_eq!(calls.load(Ordering::Relaxed), 4, "nothing after the error");
    assert_eq!(stats.snapshot().recordings_stopped, 1);
    // What was written before the error is on disk.
    let len = fs::metadata(out.dir.unwrap().join("feed0.h264"))
        .unwrap()
        .len();
    assert_eq!(len as usize, SPS_PPS.len() + IDR.len() + 100);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn finish_flushes_everything_queued() {
    let root = root("finish");
    let budget = Arc::new(DiskBudget::open(&root, 1 << 30, false));
    let mut h = RecordingHandle::start(params(&root, 6, 1 << 30, budget)).unwrap();
    start(&mut h);
    for _ in 0..50 {
        h.frame(delta(1000));
    }
    // Finish right away: the writer drains the queue, then closes.
    let out = rt().block_on(h.finish()).unwrap();
    let len = fs::metadata(out.dir.unwrap().join("feed0.h264"))
        .unwrap()
        .len();
    assert_eq!(len as usize, SPS_PPS.len() + IDR.len() + 50 * 1000);
    assert_eq!(out.stats.video_frames, 51);
    fs::remove_dir_all(root).unwrap();
}
