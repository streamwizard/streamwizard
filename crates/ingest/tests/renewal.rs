//! Session renewal (SWIRL-140, architecture §6 "Session renewal", §5.3):
//! the phone extends its session in place before it expires, and the
//! ingest picks the new expiry up at a re-check (at the latest the one it
//! runs when the old expiry arrives), so the stream runs past the session
//! lifetime on one session with nothing lost. Lifetime 20 s here instead
//! of 24 h.

mod common;

use std::time::{Duration, Instant};

use common::*;
use ingest::fake_phone::{self, FakePhoneConfig, FakePhoneReport, SessionRequest};
use ingest::{ServerConfig, StatsSnapshot};
use secrecy::SecretString;
use sender::RenewalConfig;
use wiremock::MockServer;

const LIFETIME: Duration = Duration::from_secs(20);

fn request(mock: &MockServer) -> SessionRequest {
    SessionRequest {
        base_url: mock.uri(),
        access_token: SecretString::from(ACCESS_TOKEN),
        stream_key: SecretString::from(STREAM_KEY),
        to_override: None,
        latency_ms: None,
        stream_id: None,
    }
}

struct Run {
    report: FakePhoneReport,
    ingest: StatsSnapshot,
    api: MockRestApi,
    mock: MockServer,
    took: Duration,
}

/// An ingest tweaked by `tweak`, a mock rest-api with a 20 s lifetime, and
/// a fake phone that creates its session like the app and streams the
/// fixture `loops` times (5 s each) in real time, with recovery on.
async fn run(
    name: &str,
    loops: usize,
    tweak: impl FnOnce(&mut ServerConfig),
    phone: impl FnOnce(&mut FakePhoneConfig),
) -> Run {
    // RUST_LOG=info shows the ingest's and the phone's log.
    if std::env::var_os("RUST_LOG").is_some() {
        let _ = tracing_subscriber::fmt()
            .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
            .with_test_writer()
            .try_init();
    }
    let started = Instant::now();
    let mock = MockServer::start().await;
    let ingest = TestIngest::start(name, &mock, |c| {
        // No disk writes in the session task: the packet trace writes
        // synchronously, and on a busy disk (parallel builds) a stall of
        // the task loses frames in these minute-long real-time runs.
        c.trace_dir = None;
        c.record = false;
        tweak(c);
    })
    .await;
    let api = MockRestApi::mount(&mock, ingest.addr).await;
    api.set_lifetime(LIFETIME);
    // Both ends use the session's budget.
    api.set_latency_ms(Some((LATENCY_US / 1000) as u32));
    let issued = fake_phone::create_session(
        &mock.uri(),
        &SecretString::from(ACCESS_TOKEN),
        &SecretString::from(STREAM_KEY),
        None,
        None,
    )
    .await
    .expect("session created");
    // Whole seconds, rounded down.
    assert!(
        issued.expires_in <= LIFETIME && issued.expires_in >= LIFETIME - Duration::from_secs(1),
        "{:?}",
        issued.expires_in
    );
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, loops);
    let mut config = FakePhoneConfig::for_session(ingest.addr, issued, frames);
    config.speed = 1.0;
    config.bind = "127.0.0.1:0".parse().unwrap();
    config.recovery = Some(request(&mock));
    phone(&mut config);
    let report = fake_phone::run(config).await.expect("fake phone runs");
    let s = ingest.stop().await;
    Run {
        report,
        ingest: s,
        api,
        mock,
        took: started.elapsed(),
    }
}

fn print(name: &str, r: &Run) {
    let s = &r.ingest;
    eprintln!(
        "{name}: {:.1} s; phone frames_sent {} sessions {} switches {} renew_requests {} \
         renewals {} renew_failures {}; rest-api creates {} renews {}; ingest frames_released {} \
         frames_lost {} frames_late {} rechecks {} sessions_started {} expired {} revoked {}",
        r.took.as_secs_f64(),
        r.report.frames_sent,
        r.report.sessions.len(),
        r.report.session_switches,
        r.report.renew_requests,
        r.report.renewals,
        r.report.renew_failures,
        r.api.creates(),
        r.api.renews(),
        s.frames_released,
        s.frames_lost,
        s.frames_late,
        s.rechecks,
        s.sessions_started,
        s.sessions_expired,
        s.sessions_revoked,
    );
}

/// A 20 s session, re-checked every 2 s,
/// streams about 60 s across at least two renewals on one session with
/// nothing lost.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stream_runs_past_the_session_lifetime_on_one_session() {
    let r = run(
        "renewal-lifetime",
        12,
        |c| c.recheck_interval = Duration::from_secs(2),
        |_| {},
    )
    .await;
    print("lifetime", &r);
    let (report, s) = (&r.report, &r.ingest);
    let id = report.sessions[0].id;

    // One session from start to end, never switched.
    assert_eq!(report.sessions.len(), 1, "{report:?}");
    assert_eq!(report.session_switches, 0);
    assert_eq!(report.session_requests, 0);
    assert_eq!(report.current_session, Some(id));
    assert_eq!(r.api.ids(), [id]);
    assert_eq!(r.api.creates(), 1);
    assert_eq!(creates(&r.mock).await, 1);

    // Renewed at 10, 20, ... s (half the lifetime), each time successfully.
    assert!(r.api.renews() >= 2, "{}", r.api.renews());
    assert_eq!(report.renewals as usize, r.api.renews());
    assert_eq!(report.renew_failures, 0);
    assert_eq!(r.api.renews_refused(), 0);
    let at = r.api.renewed_at();
    for w in at.windows(2) {
        let gap = w[1].duration_since(w[0]);
        assert!(
            gap >= Duration::from_secs(9) && gap <= Duration::from_secs(11),
            "renewals {gap:?} apart"
        );
    }

    // The ingest served it the whole time: no end, nothing lost or late.
    assert_eq!(s.sessions_started, 1, "{s:?}");
    assert_eq!(s.sessions_expired, 0, "{s:?}");
    assert_eq!(s.sessions_revoked, 0, "{s:?}");
    assert_eq!(s.frames_lost, 0, "{s:?}");
    assert_eq!(s.frames_late, 0, "{s:?}");
    assert_eq!(s.frames_released, report.frames_sent, "{s:?}");
    assert!(report.frames_sent > 3000, "about 60 s of media: {report:?}");
}

/// Without renewal the ingest ends the session at its expiry and the
/// phone stops getting answers (here recovery then replaces the session).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn without_renewal_the_session_ends_at_its_expiry() {
    let r = run(
        "renewal-off",
        // Expiry at 20 s, the switch after about 10 s of silence
        // (SWIRL-496).
        8,
        |c| c.recheck_interval = Duration::from_secs(2),
        |c| c.renew = false,
    )
    .await;
    print("renewal off", &r);
    let (report, s) = (&r.report, &r.ingest);
    let first = report.sessions[0].id;

    assert_eq!(report.renew_requests, 0);
    assert_eq!(r.api.renews(), 0);
    // The ingest ended the first session as expired.
    assert!(s.sessions_expired >= 1, "{s:?}");
    assert_eq!(s.sessions_revoked, 0, "{s:?}");
    // The phone lost its answers: recovery got a new session.
    assert!(report.session_requests >= 1, "{report:?}");
    assert!(report.sessions.len() >= 2, "{report:?}");
    assert_ne!(report.current_session, Some(first));
    let switched = report.sessions[1]
        .started
        .duration_since(report.sessions[0].started);
    assert!(
        switched >= LIFETIME - Duration::from_secs(1),
        "switched {switched:?} after the start: only after the expiry"
    );
    assert!(r.api.creates() >= 2);
}

/// A renewal that only the final re-check at the old expiry can see (the
/// regular re-check is far off, the renewal comes about 2 s before the
/// end): the session goes on with nothing lost.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_late_renewal_is_seen_by_the_final_recheck() {
    let r = run(
        "renewal-late",
        9,
        |c| c.recheck_interval = Duration::from_secs(600),
        |c| {
            c.renewal_config = RenewalConfig {
                lead_max: Duration::from_secs(2),
                ..RenewalConfig::default()
            };
        },
    )
    .await;
    print("late renewal", &r);
    let (report, s) = (&r.report, &r.ingest);
    let id = report.sessions[0].id;

    // About 45 s of streaming: renewed at about 18 and 36 s.
    assert!(r.api.renews() >= 2, "{}", r.api.renews());
    assert_eq!(report.renew_failures, 0);
    assert_eq!(report.sessions.len(), 1, "{report:?}");
    assert_eq!(report.session_requests, 0);
    assert_eq!(report.current_session, Some(id));
    assert_eq!(r.api.creates(), 1);
    // The regular re-check (600 s) never ran: only the final ones at the
    // expiries saw the renewals.
    assert!(s.rechecks >= 2, "{s:?}");
    assert_eq!(s.sessions_started, 1, "{s:?}");
    assert_eq!(s.sessions_expired, 0, "{s:?}");
    assert_eq!(s.frames_lost, 0, "{s:?}");
    assert_eq!(s.frames_late, 0, "{s:?}");
    assert_eq!(s.frames_released, report.frames_sent, "{s:?}");
}
