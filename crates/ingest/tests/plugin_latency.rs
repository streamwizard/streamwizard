//! SWIRL-133, plugin connections: the budget comes from the credentials. The
//! harness writes one `latency_ms` into the ingest's dev sessions file
//! (`SWL_PLUGIN_DEV_SESSIONS`) and the plugin's `dev-connection.json`; here
//! both carry a non-default 150 ms (the ingest's `SWL_PLUGIN_LATENCY_MS`
//! stays at 300), and the plugin runs through its C API
//! (`swirl_client_start_from_file`), as the OBS shim does.
//!
//! A frame reaches the plugin's callback one plugin budget after the ingest
//! released it (the plugin's playout is `capture_ts` = the ingest's release
//! time + the one-way delay, ~0 on loopback, + its budget), so the measured
//! delay shows which budget the plugin runs on; the ingest's side is its
//! connection's `latency_ms` gauge.

mod common;

use std::ffi::{CString, c_int, c_void};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::*;
use ffi::c_api::{swirl_client_config, swirl_frame_timing, swirl_subscription};
use ingest::fake_phone;
use ingest::session::SessionId;
use wiremock::MockServer;

const BUDGET_MS: u32 = 150;

/// Arrival of each frame at the plugin, by slot.
static FRAMES: Mutex<Vec<(u8, Instant)>> = Mutex::new(Vec::new());

extern "C" fn on_frame(
    _user: *mut c_void,
    slot: u8,
    _frame_type: c_int,
    _capture_ts_us: u64,
    _data: *const u8,
    _len: usize,
    _timing: *const swirl_frame_timing,
) {
    FRAMES.lock().unwrap().push((slot, Instant::now()));
}

fn write_private(path: &Path, text: &str) {
    std::fs::write(path, text).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn plugin_budget_from_the_dev_files_on_both_sides() {
    let mock = MockServer::start().await;
    let id = session_id(0x0133_0010);
    let key_phone = secret(0x51);
    mock_session(&mock, id, &key_phone, in_a_day()).await;

    // One source, two files, as plugin-test-stack.sh session writes them.
    let pid = SessionId::new(0x5726_0000_0000_1330).unwrap();
    let psecret = secret(0x52);
    let dir = test_dir("plugin-latency-files");
    let sessions = dir.join("plugin-sessions.json");
    write_private(
        &sessions,
        &serde_json::json!([{
            "session_id": pid.to_string(),
            "secret": URL_SAFE_NO_PAD.encode(psecret),
            "output_keys": ["out-1"],
            "latency_ms": BUDGET_MS,
            "created_at": created_now(),
        }])
        .to_string(),
    );
    let ingest = TestIngest::start("plugin-latency", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(sessions);
    })
    .await;
    let conn_file = dir.join("dev-connection.json");
    write_private(
        &conn_file,
        &serde_json::json!({
            "ingest": ingest.plugin_addr.unwrap().to_string(),
            "session_id": pid.to_string(),
            "secret": URL_SAFE_NO_PAD.encode(psecret),
            "latency_ms": BUDGET_MS,
        })
        .to_string(),
    );

    let path = CString::new(conn_file.to_str().unwrap()).unwrap();
    let base = swirl_client_config {
        host: std::ptr::null(),
        port: 0,
        session_id: 0,
        secret: [0; 32],
        latency_ms: 0,
        on_feed_state: None,
        on_frame: Some(on_frame),
        on_connection: None,
        user: std::ptr::null_mut(),
        on_failure: None,
        caps: 0,
    };
    // SAFETY: valid pointers; the callback is a plain fn; stopped once below.
    let client = unsafe { ffi::swirl_client_start_from_file(path.as_ptr(), &base) };
    assert!(!client.is_null(), "the plugin client starts from the file");
    let sub = [swirl_subscription {
        slot: 0,
        key: c"out-1".as_ptr(),
    }];
    // SAFETY: a live client and one valid entry.
    assert_eq!(
        unsafe { ffi::swirl_client_set_subscriptions(client, sub.as_ptr(), 1) },
        ffi::c_api::SWIRL_OK
    );

    let conn = ingest.plugin.as_ref().unwrap().conn_stats(pid).unwrap();
    assert!(
        wait_for(Duration::from_secs(2), || conn.snapshot().latency_ms
            == u64::from(BUDGET_MS))
        .await,
        "the ingest's connection runs on the file's budget, not SWL_PLUGIN_LATENCY_MS: {:?}",
        conn.snapshot()
    );

    let mut config = phone_config(ingest.addr, id, key_phone, fixture_frames());
    config.speed = 1.0;
    let report = fake_phone::run(config).await.expect("fake phone runs");
    assert!(
        wait_for(Duration::from_secs(3), || FRAMES.lock().unwrap().len()
            > 100)
        .await,
        "frames reach the plugin"
    );
    let timing = conn.timing();
    let first_release = timing.first_release.expect("a frame was forwarded");
    let first_arrival = FRAMES.lock().unwrap()[0].1;
    let delay = first_arrival.saturating_duration_since(first_release);
    // SAFETY: the client from above, stopped once.
    unsafe { ffi::swirl_client_stop(client) };
    let snap = conn.snapshot();
    ingest.stop().await;
    eprintln!(
        "plugin budget {BUDGET_MS} ms: ingest release -> plugin callback {delay:?}; \
         phone frames {}, plugin frames {}, ingest frames_out {}, retransmits {}",
        report.frames_sent,
        FRAMES.lock().unwrap().len(),
        snap.frames_out,
        snap.retransmits
    );
    // ~150 ms plus scheduling; far from the 300 ms default either way.
    assert!(
        delay >= Duration::from_millis(u64::from(BUDGET_MS) - 20)
            && delay < Duration::from_millis(250),
        "release -> plugin {delay:?}"
    );
}
