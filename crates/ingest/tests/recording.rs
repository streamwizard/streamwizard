//! SWIRL-134: the recording never holds up the session. A blocked writer
//! (a slow disk) or a failing one (a write error) costs only recording
//! data; every frame is still released on time.

mod common;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use common::*;
use ingest::fake_phone;
use ingest::recorder::WriteHook;
use wiremock::MockServer;

/// A writer hook that blocks until [`Gate::open`].
#[derive(Clone, Default)]
struct Gate {
    state: Arc<(Mutex<bool>, Condvar)>,
    entered: Arc<AtomicBool>,
}

impl Gate {
    fn hook(&self) -> WriteHook {
        let g = self.clone();
        WriteHook(Arc::new(move || {
            g.entered.store(true, Ordering::Relaxed);
            let (open, cv) = &*g.state;
            let mut open = open.lock().unwrap();
            while !*open {
                open = cv.wait(open).unwrap();
            }
            Ok(())
        }))
    }

    fn open(&self) {
        let (open, cv) = &*self.state;
        *open.lock().unwrap() = true;
        cv.notify_all();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn blocked_writer_never_delays_release() {
    let mock = MockServer::start().await;
    let id = session_id(134);
    let key = secret(134);
    mock_session(&mock, id, &key, in_a_day()).await;
    let gate = Gate::default();
    let hook = gate.hook();
    let ingest = TestIngest::start("rec-blocked", &mock, |c| {
        c.record_queue = 16;
        c.record_write_hook = Some(hook);
    })
    .await;

    let frames = fixture_frames();
    let n = frames.len() as u64;
    let config = phone_config(ingest.addr, id, key, frames);
    let phone = tokio::spawn(fake_phone::run(config));
    // Mid-stream, with the writer stuck in its first write: frames keep
    // being released and the recording drops what does not fit.
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(5), || {
            let s = stats.snapshot();
            s.recording_frames_dropped > 0 && s.frames_released > 40
        })
        .await,
        "{:?}",
        stats.snapshot()
    );
    assert!(gate.entered.load(Ordering::Relaxed), "writer is blocked");
    let report = phone.await.unwrap().expect("fake phone runs");
    let done = Instant::now();
    // The last frame is due one latency budget after the phone's last
    // send; nothing waits for the disk.
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().frames_released
            >= n)
        .await,
        "all {n} frames released: {:?} / phone {report:?}",
        stats.snapshot()
    );
    let tail = done.elapsed();
    assert!(
        tail < Duration::from_micros(LATENCY_US) + Duration::from_secs(1),
        "last frame released {tail:?} after the phone finished"
    );
    // The writer holds one frame and its queue 16; the rest is dropped.
    // A frame is counted as released before it reaches the recording, so
    // the last drop can trail the release counter by a moment.
    assert!(
        wait_for(Duration::from_secs(1), || stats
            .snapshot()
            .recording_frames_dropped
            >= n - 17)
        .await,
        "{:?}",
        stats.snapshot()
    );
    let s = stats.snapshot();
    assert_eq!((s.frames_lost, s.frames_late), (0, 0), "{s:?}");
    assert_eq!(s.recordings_stopped, 0);

    gate.open();
    let s = ingest.stop().await;
    // The phone's stop ended it (SWIRL-137).
    assert_eq!((s.sessions_started, s.sessions_stopped), (1, 1), "{s:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn write_error_stops_the_recording_not_the_session() {
    let mock = MockServer::start().await;
    let id = session_id(135);
    let key = secret(135);
    mock_session(&mock, id, &key, in_a_day()).await;
    let calls = Arc::new(AtomicU64::new(0));
    let c = calls.clone();
    let ingest = TestIngest::start("rec-error", &mock, |cfg| {
        cfg.record_write_hook = Some(WriteHook(Arc::new(move || {
            if c.fetch_add(1, Ordering::Relaxed) >= 50 {
                Err(std::io::Error::other("injected write error"))
            } else {
                Ok(())
            }
        })));
    })
    .await;

    let frames = fixture_frames();
    let n = frames.len() as u64;
    let config = phone_config(ingest.addr, id, key, frames);
    let report = fake_phone::run(config).await.expect("fake phone runs");
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().frames_released
            >= n)
        .await,
        "all {n} frames released: {:?} / phone {report:?}",
        stats.snapshot()
    );
    let dir = ingest.recording_dir();
    let s = ingest.stop().await;
    assert_eq!(s.recordings_stopped, 1, "{s:?}");
    assert_eq!((s.frames_lost, s.frames_late), (0, 0), "{s:?}");
    assert_eq!(
        (s.sessions_started, s.sessions_stopped, s.sessions_failed),
        (1, 1, 0),
        "the session ran to the end: {s:?}"
    );
    assert_eq!(
        calls.load(Ordering::Relaxed),
        51,
        "no write after the error"
    );
    // What was written before the error is closed and on disk.
    let video = std::fs::read(dir.join("feed0.h264")).expect("partial video recorded");
    assert!(!video.is_empty() && video.len() < fixture("av.h264").len());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recording_is_off_by_default() {
    let mock = MockServer::start().await;
    let id = session_id(136);
    let key = secret(136);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("rec-default", &mock, |c| {
        c.record = ingest::ServerConfig::default().record;
    })
    .await;
    let frames = fixture_frames();
    let n = frames.len() as u64;
    fake_phone::run(phone_config(ingest.addr, id, key, frames))
        .await
        .expect("fake phone runs");
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().frames_released
            >= n)
        .await
    );
    let out = ingest.out_dir.clone();
    ingest.stop().await;
    assert!(!out.exists(), "nothing written to {}", out.display());
}
