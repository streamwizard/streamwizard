use super::*;

// ---------- SWIRL-101: capture time and age ----------

/// Added to the fake phone's clock (about 36 000 years, as in
/// `tests/clock_sync.rs`): only real mappings give the right values.
const SKEW_US: u64 = 1 << 60;

fn skewed_clock() -> u64 {
    sender::clock::now_us() + SKEW_US
}

/// The phone budget (800 ms here) plus the plugin's (300 ms).
const BUDGETS_US: i64 = LATENCY_US as i64 + 300_000;

/// A phone with a skewed clock streams through the ingest to the real
/// client (through the relay, which drops the first `drop` CLOCK_MAPs).
/// Every frame that has a mapping carries exactly the capture timestamp
/// the phone sent; the capture age is the two budgets (see the check).
/// Returns the client's frame timings and what the relay saw.
async fn clock_case(n: u8, drop: u64) -> (Vec<(u8, FrameType, FrameTiming)>, DropCtl) {
    let mock = MockServer::start().await;
    let id = session_id(60 + u64::from(n));
    let key_phone = secret(60 + n);
    mock_session(&mock, id, &key_phone, in_a_day()).await;
    let pid = plugin_id(u64::from(n));
    let psecret = secret(90 + n);
    let name = format!("client-clock-{n}");
    let file = dev_sessions(&format!("{name}-sessions"), pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start(&name, &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
        c.idle_timeout = Duration::from_secs(2);
    })
    .await;
    let ctl = Arc::new(Mutex::new(DropCtl {
        drop_clock_maps: drop,
        ..DropCtl::default()
    }));
    let relay = lossy_link(ingest.plugin_addr.unwrap(), pid, &psecret, ctl.clone()).await;
    let (client, log) = start_client_to(relay, pid, psecret);
    client
        .set_subscriptions(subs(&[(0, "out-1"), (3, "out-1")]))
        .unwrap();
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(3), || l.lock().unwrap().state(0)
            == Some(SlotState::Offline))
        .await
    );

    // Real time, 8 s.
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 2);
    let mut config = phone_config(ingest.addr, id, key_phone, frames.clone());
    config.speed = 1.0;
    config.clock = skewed_clock;
    let report = fake_phone::run(config).await.expect("fake phone runs");
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(6), || l.lock().unwrap().state(0)
            == Some(SlotState::Offline))
        .await,
        "offline when the session ends"
    );
    let cs = client.stop();
    let conn = ingest
        .plugin
        .as_ref()
        .unwrap()
        .conn_stats(pid)
        .unwrap()
        .snapshot();
    ingest.stop().await;
    let ctl = std::mem::take(&mut *ctl.lock().unwrap());
    eprintln!("phone {report:?}\nclient {cs:?}\ningest conn {conn:?}");
    eprintln!(
        "CLOCK_MAP entries dropped {:?}\nforwarded {:?}",
        ctl.clock_maps_dropped, ctl.clock_maps_forwarded
    );

    // What the phone sent: (type, capture_ts) on its skewed clock.
    let base = report.capture_base_us;
    assert!(base > SKEW_US);
    let sent: Vec<(FrameType, u64)> = frames
        .iter()
        .map(|f| (f.frame_type, base + f.ts_us))
        .collect();
    // The error of a mapped timestamp against the nearest one the phone
    // sent with that frame type (frames of a type are 21 ms or more apart).
    let error = |ft: FrameType, ts: u64| -> i64 {
        sent.iter()
            .filter(|s| s.0 == ft)
            .map(|s| ts as i64 - s.1 as i64)
            .min_by_key(|d| d.abs())
            .expect("a frame of that type")
    };
    let timed = log.lock().unwrap().timed.clone();
    assert_eq!(cs.downlink.frames_lost, 0);
    assert!(timed.len() > 400, "{} frames", timed.len());
    for slot in [0, 3] {
        let t: Vec<_> = timed.iter().filter(|t| t.0 == slot).collect();
        let first = t
            .iter()
            .position(|t| t.2.original_capture_ts.is_some())
            .expect("mapped");
        assert!(
            t[first..].iter().all(|t| t.2.original_capture_ts.is_some()),
            "slot {slot}: mapped from frame {first} on"
        );
        let errors: Vec<i64> = t[first..]
            .iter()
            .map(|(_, ft, timing)| error(*ft, timing.original_capture_ts.unwrap()))
            .collect();
        let exact = errors.iter().filter(|e| **e == 0).count();
        let worst = errors.iter().map(|e| e.abs()).max().unwrap();
        eprintln!(
            "slot {slot}: original capture_ts exact for {exact} of {} mapped frames, \
             worst error {worst} µs",
            errors.len()
        );
        assert!(
            worst < 1_000,
            "slot {slot}: within the 1 ms change threshold: {worst} µs"
        );
        // Ages: the youngest and the median within 3 ms of the two budgets
        // (the mappings and both budgets are right, no frame comes early,
        // most come on time). The callback runs on the client thread, so a
        // late wake-up adds to the age of every frame due meanwhile: not
        // the 99th percentile (SWIRL-326, under parallel builds: up to
        // 19 ms, the maximum up to 66 ms), and no frame held back 100 ms.
        let mut ages: Vec<i64> = t.iter().filter_map(|t| t.2.capture_age_us).collect();
        assert!(ages.len() > t.len() / 2, "slot {slot}: {} ages", ages.len());
        ages.sort_unstable();
        let at = |q: f64| ages[((ages.len() - 1) as f64 * q) as usize];
        let (min, med, p99, max) = (ages[0], at(0.5), at(0.99), ages[ages.len() - 1]);
        let ms = |us: i64| us as f64 / 1000.0;
        eprintln!(
            "slot {slot}: {} frames, mapped from frame {first}, {} with an age: \
             min {:.3} ms, median {:.3} ms, p99 {:.3} ms, max {:.3} ms (budgets {} ms)",
            t.len(),
            ages.len(),
            ms(min),
            ms(med),
            ms(p99),
            ms(max),
            BUDGETS_US / 1000
        );
        assert!(
            (min - BUDGETS_US).abs() <= 3_000 && (med - BUDGETS_US).abs() <= 3_000,
            "slot {slot}: ages {min}..{med} µs (median), budgets {BUDGETS_US} µs"
        );
        assert!(max - BUDGETS_US < 100_000, "slot {slot}: max {max} µs");
        assert!(
            t.iter()
                .filter_map(|t| t.2.sync_uncertainty_us)
                .all(|u| u < 2_000),
            "loopback uncertainty"
        );
    }
    assert!(cs.downlink.clock_synced);
    assert!(cs.downlink.clock_uncertainty_us < 2_000);
    assert_eq!(
        cs.downlink.clock_maps + drop,
        conn.clock_maps_out,
        "every CLOCK_MAP sent arrived or was dropped by the relay"
    );
    assert_eq!(cs.downlink.decode_errors, 0);
    (timed, ctl)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn frames_carry_the_phone_capture_time_and_age() {
    let (timed, _) = clock_case(11, 0).await;
    // Mapped from the first frame on (the entry goes before it).
    assert!(timed.iter().all(|t| t.2.original_capture_ts.is_some()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn lost_clock_maps_are_repaired_by_the_repeat() {
    let (timed, ctl) = clock_case(12, 2).await;
    let unmapped = timed
        .iter()
        .filter(|t| t.2.original_capture_ts.is_none())
        .count();
    eprintln!("{unmapped} frames before the repair");
    assert!(unmapped > 0, "the first entries were lost");
    // Two lost messages: the second repeat (about 2 s after the first
    // media) repairs it. It carries the first entry's valid_from, so the
    // frames released after it arrives are mapped: about 1.7 s of 30 fps
    // video and ~47 audio frames a second per slot, two slots.
    assert!(unmapped < 2 * 160, "{unmapped} frames without a mapping");
    // The repair is the repeat of a lost entry (same slot and valid_from),
    // not a new mapping.
    for lost in &ctl.clock_maps_dropped[..2] {
        assert!(ctl.clock_maps_forwarded.contains(lost), "{lost:?} repeated");
    }
}
