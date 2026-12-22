//! The sender's clock: `CLOCK_BOOTTIME` in microseconds on Linux and
//! Android.
//!
//! The reliability layer compares `now` with each frame's `capture_ts`
//! (expiry at `capture_ts + latency − SRTT/2`, §4.5), so `now` must be on
//! the capture clock. On Android every capture timestamp is
//! `CLOCK_BOOTTIME` µs (`SystemClock.elapsedRealtimeNanos() / 1000`,
//! architecture §3.4). `std::time::Instant` is `CLOCK_MONOTONIC` there,
//! which stops during deep sleep and is hours behind BOOTTIME on a phone
//! that has been up a while, so the sender reads BOOTTIME itself.
//!
//! `std` has no BOOTTIME and the crate takes no `libc` dependency, so this
//! is a one-function binding to the C library's `clock_gettime` (glibc,
//! musl and bionic all export it; `CLOCK_BOOTTIME` is 7 on every Linux
//! architecture).

/// Microseconds on the capture clock: `CLOCK_BOOTTIME` on Linux and
/// Android.
#[cfg(any(target_os = "linux", target_os = "android"))]
pub fn now_us() -> u64 {
    use std::ffi::{c_int, c_long};

    /// `struct timespec`: `time_t` and `long` are both `long` on every
    /// Linux/Android ABI this crate builds for (LP64, and 32-bit time on
    /// armv7 bionic).
    #[repr(C)]
    struct Timespec {
        tv_sec: c_long,
        tv_nsec: c_long,
    }

    const CLOCK_BOOTTIME: c_int = 7;

    unsafe extern "C" {
        fn clock_gettime(clock_id: c_int, tp: *mut Timespec) -> c_int;
    }

    let mut ts = Timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: `ts` is a valid, writable `struct timespec` with the C
    // layout, and `clock_gettime` writes only into it. It cannot fail for
    // a valid clock id and pointer (BOOTTIME exists since Linux 2.6.39).
    let rc = unsafe { clock_gettime(CLOCK_BOOTTIME, &mut ts) };
    assert_eq!(rc, 0, "clock_gettime(CLOCK_BOOTTIME) failed");
    (ts.tv_sec as u64) * 1_000_000 + (ts.tv_nsec as u64) / 1_000
}

/// Microseconds on a monotonic clock since the first call. Platforms other
/// than Linux/Android (iOS later) must hand the sender capture timestamps
/// on this clock or replace it with their capture clock.
#[cfg(not(any(target_os = "linux", target_os = "android")))]
pub fn now_us() -> u64 {
    use std::sync::OnceLock;
    use std::time::Instant;
    static EPOCH: OnceLock<Instant> = OnceLock::new();
    EPOCH.get_or_init(Instant::now).elapsed().as_micros() as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_goes_backwards() {
        let mut last = now_us();
        for _ in 0..10_000 {
            let t = now_us();
            assert!(t >= last);
            last = t;
        }
    }

    #[test]
    fn advances_with_real_time() {
        let a = now_us();
        std::thread::sleep(std::time::Duration::from_millis(20));
        let d = now_us() - a;
        assert!((15_000..2_000_000).contains(&d), "{d} us");
    }

    /// `/proc/uptime` counts time since boot including suspend, i.e.
    /// BOOTTIME.
    #[cfg(any(target_os = "linux", target_os = "android"))]
    #[test]
    fn matches_proc_uptime() {
        let Ok(s) = std::fs::read_to_string("/proc/uptime") else {
            return;
        };
        let uptime: f64 = s.split_whitespace().next().unwrap().parse().unwrap();
        let ours = now_us() as f64 / 1e6;
        assert!((ours - uptime).abs() < 2.0, "{ours} vs {uptime}");
    }
}
