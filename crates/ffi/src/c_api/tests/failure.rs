// SPDX-License-Identifier: MIT

use super::*;

// ----- failure and the one-secret rule (SWIRL-130) -----

use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

/// Callback counts, reached through `user`.
#[derive(Default)]
struct Seen {
    failures: AtomicUsize,
    connections: AtomicUsize,
}

extern "C" fn count_failure(user: *mut c_void) {
    // SAFETY: the tests pass a `Seen` that outlives the client.
    unsafe { &*(user as *const Seen) }
        .failures
        .fetch_add(1, Ordering::SeqCst);
}

extern "C" fn count_connection(user: *mut c_void, _connection: c_int) {
    // SAFETY: as above.
    unsafe { &*(user as *const Seen) }
        .connections
        .fetch_add(1, Ordering::SeqCst);
}

fn base64url(bytes: &[u8; 32]) -> String {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    let (mut acc, mut bits) = (0u32, 0);
    for &b in bytes {
        acc = (acc << 8) | u32::from(b);
        bits += 8;
        while bits >= 6 {
            bits -= 6;
            out.push(char::from(A[((acc >> bits) & 63) as usize]));
        }
    }
    out.push(char::from(A[((acc << (6 - bits)) & 63) as usize]));
    out
}

/// A dev connection file in its own temp dir; removed on drop.
struct DevFile {
    dir: std::path::PathBuf,
    path: std::ffi::CString,
}

impl DevFile {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("swl-ffi-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path =
            std::ffi::CString::new(dir.join("dev-connection.json").to_str().unwrap()).unwrap();
        Self { dir, path }
    }

    fn write(&self, port: u16, session_id: u64, secret: &[u8; 32], extra: &str) {
        std::fs::write(
            self.path.to_str().unwrap(),
            format!(
                r#"{{"ingest":"127.0.0.1:{port}","session_id":"{session_id:016x}","secret":"{}"{extra}}}"#,
                base64url(secret)
            ),
        )
        .unwrap();
        self.chmod(0o600);
    }

    fn chmod(&self, _mode: u32) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let p = std::fs::Permissions::from_mode(_mode);
            std::fs::set_permissions(self.path.to_str().unwrap(), p).unwrap();
        }
    }
}

impl Drop for DevFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn closed_port() -> u16 {
    UdpSocket::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

#[test]
fn base64url_matches_the_parser() {
    let bytes: [u8; 32] = std::array::from_fn(|i| i as u8);
    assert_eq!(
        base64url(&bytes),
        "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    );
}

// SWIRL-504: a dev connection file others can read or write is
// refused, like the ingest's session file.
#[cfg(unix)]
#[test]
fn a_dev_file_open_to_others_is_refused() {
    let file = DevFile::new("mode");
    file.write(closed_port(), 0x5726_0000_0000_1402, &[0x52; 32], "");
    // SAFETY: a NUL-terminated path.
    let check = || unsafe { swirl_dev_connection_check(file.path.as_ptr()) };
    assert_eq!(check(), SWIRL_OK);
    for mode in [0o640, 0o604, 0o620, 0o602] {
        file.chmod(mode);
        assert_eq!(check(), SWIRL_ERR_INVALID, "mode {mode:o}");
    }
}

// What the C side sees when a client's thread fails. Before SWIRL-130:
// no callback at all, and only polling `swirl_client_get_stats` showed
// `run == SWIRL_FAILED` (with `connection` still at its last value).
// Now `on_failure` comes once, well within 2 s.
#[test]
fn a_failed_client_calls_on_failure_once() {
    let file = DevFile::new("fail");
    file.write(
        closed_port(),
        0x5726_0000_0000_1401,
        &[0x51; 32],
        r#","fault_fail_after_ms":"100""#,
    );
    let seen = Seen::default();
    let mut base = config(c"ignored", 0);
    base.on_failure = Some(count_failure);
    base.on_connection = Some(count_connection);
    base.user = &seen as *const Seen as *mut c_void;
    // SAFETY: valid pointers; `seen` outlives the client, stopped once.
    unsafe {
        let started = Instant::now();
        let c = swirl_client_start_from_file(file.path.as_ptr(), &base);
        assert!(!c.is_null());
        let mut st = swirl_client_stats::default();
        swirl_client_get_stats(c, &mut st);
        assert_eq!(st.run, 0, "running until the injected failure");
        while seen.failures.load(Ordering::SeqCst) == 0
            && started.elapsed() < Duration::from_secs(2)
        {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(seen.failures.load(Ordering::SeqCst), 1, "within 2 s");
        swirl_client_get_stats(c, &mut st);
        assert_eq!(st.run, 2, "SWIRL_FAILED");
        assert_eq!(seen.connections.load(Ordering::SeqCst), 0);
        let subs = [swirl_subscription {
            slot: 0,
            key: c"out-1".as_ptr(),
        }];
        assert_eq!(
            swirl_client_set_subscriptions(c, subs.as_ptr(), 1),
            SWIRL_ERR_STOPPED
        );
        assert_eq!(swirl_client_request_keyframe(c, 0), SWIRL_ERR_STOPPED);
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(seen.failures.load(Ordering::SeqCst), 1, "only once");
        swirl_client_stop(c);
    }
    assert_eq!(seen.failures.load(Ordering::SeqCst), 1);
}

// The plugin's restart after a failure: the failed client's file is
// refused (start and check), and so is any file or config that shares
// its session id or its secret; only new credentials start a client.
#[test]
fn a_used_secret_never_starts_a_second_client() {
    let (sid_a, secret_a) = (0x5726_0000_0000_1501, [0x61; 32]);
    let (sid_b, secret_b) = (0x5726_0000_0000_1502, [0x62; 32]);
    let port = closed_port();
    let file = DevFile::new("reuse");
    let seen = Seen::default();
    let mut base = config(c"ignored", 0);
    base.on_failure = Some(count_failure);
    base.user = &seen as *const Seen as *mut c_void;
    let path = file.path.as_ptr();
    // SAFETY: valid or NULL pointers; `seen` outlives every client,
    // each client is stopped once.
    unsafe {
        assert_eq!(
            swirl_dev_connection_check(std::ptr::null()),
            SWIRL_ERR_ARGUMENT
        );
        assert_eq!(
            swirl_dev_connection_check(path),
            SWIRL_ERR_INVALID,
            "missing"
        );
        std::fs::write(file.path.to_str().unwrap(), "{}").unwrap();
        assert_eq!(swirl_dev_connection_check(path), SWIRL_ERR_INVALID);

        // Client A runs, then fails.
        file.write(port, sid_a, &secret_a, r#","fault_fail_after_ms":"50""#);
        assert_eq!(swirl_dev_connection_check(path), SWIRL_OK);
        let a = swirl_client_start_from_file(path, &base);
        assert!(!a.is_null());
        let end = Instant::now() + Duration::from_secs(2);
        while seen.failures.load(Ordering::SeqCst) == 0 && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(seen.failures.load(Ordering::SeqCst), 1);
        swirl_client_stop(a);

        // The same file: refused, by the check and by a start.
        assert_eq!(swirl_dev_connection_check(path), SWIRL_ERR_USED);
        assert!(swirl_client_start_from_file(path, &base).is_null());
        // Only one half new: still refused.
        file.write(port, sid_a, &secret_b, "");
        assert_eq!(swirl_dev_connection_check(path), SWIRL_ERR_USED);
        assert!(swirl_client_start_from_file(path, &base).is_null());
        file.write(port, sid_b, &secret_a, "");
        assert_eq!(swirl_dev_connection_check(path), SWIRL_ERR_USED);
        assert!(swirl_client_start_from_file(path, &base).is_null());
        // swirl_client_start goes through the same rule.
        let mut direct = config(c"127.0.0.1", port);
        direct.session_id = sid_a;
        direct.secret = secret_a;
        assert!(swirl_client_start(&direct).is_null());

        // New credentials: a new client, which takes subscriptions.
        file.write(port, sid_b, &secret_b, "");
        assert_eq!(swirl_dev_connection_check(path), SWIRL_OK);
        let b = swirl_client_start_from_file(path, &base);
        assert!(!b.is_null());
        let subs = [swirl_subscription {
            slot: 3,
            key: c"out-1".as_ptr(),
        }];
        assert_eq!(
            swirl_client_set_subscriptions(b, subs.as_ptr(), 1),
            SWIRL_OK
        );
        std::thread::sleep(Duration::from_millis(50));
        let mut st = swirl_client_stats::default();
        swirl_client_get_stats(b, &mut st);
        assert_eq!(st.run, 0);
        assert!(st.subscribe_parts_sent >= 1);
        // And B is used now too, even while it runs.
        assert_eq!(swirl_dev_connection_check(path), SWIRL_ERR_USED);
        assert!(swirl_client_start_from_file(path, &base).is_null());
        swirl_client_stop(b);
    }
    assert_eq!(seen.failures.load(Ordering::SeqCst), 1, "B never failed");
}
