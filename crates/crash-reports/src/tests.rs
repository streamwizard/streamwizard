use std::sync::Arc;

use sentry::Hub;
use sentry::protocol::{Context, Event};
use sentry::test::TestTransport;
use tracing_subscriber::layer::SubscriberExt;

use super::*;

const KEY: &str = "9f2c4b7a1d3e5f60718293a4b5c6d7e8";

fn config() -> Config {
    Config {
        dsn: "https://public@sentry.invalid/1".into(),
        environment: "staging".into(),
        release: "abc123".into(),
        service: "test",
    }
}

/// Runs `f` with the client [`start`] makes and returns what would be sent.
fn sent(f: impl FnOnce()) -> Vec<Event<'static>> {
    let transport = TestTransport::new();
    let options = options(&config())
        .dsn(&config().dsn)
        .transport(Arc::new(transport.clone()));
    let hub = Arc::new(Hub::new(
        Some(Arc::new(options.into())),
        Arc::new(Default::default()),
    ));
    let log = tracing_subscriber::registry().with(layer());
    Hub::run(hub, || tracing::subscriber::with_default(log, f));
    transport.fetch_and_clear_events()
}

#[test]
fn sends_a_logged_error_without_its_secrets() {
    let events = sent(|| {
        let span = tracing::info_span!("session", stream_key = KEY);
        let _in_span = span.enter();
        tracing::error!(
            stream_key = "short",
            peer = "192.0.2.7:9000",
            user = 7,
            "no feed for {KEY}"
        );
    });
    let [event] = events.as_slice() else {
        panic!("{} events", events.len())
    };
    let exception = &event.exception.values[0];
    assert_eq!(exception.ty, "crash_reports::tests");
    assert_eq!(exception.value.as_deref(), Some("no feed for [secret]"));
    assert_eq!(event.environment.as_deref(), Some("staging"));
    assert_eq!(event.release.as_deref(), Some("abc123"));
    assert_eq!(event.server_name, None);
    let Some(Context::Other(fields)) = event.contexts.get("fields") else {
        panic!("no fields")
    };
    assert_eq!(fields["stream_key"], "[secret]");
    assert_eq!(fields["peer"], "[ip]:9000");
    assert_eq!(fields["user"], 7);
    let Some(Context::Other(location)) = event.contexts.get("location") else {
        panic!("no location")
    };
    assert_eq!(location["file"], file!());
    let all = format!("{event:?}");
    assert!(!all.contains(KEY) && !all.contains("192.0.2.7"), "{all}");
}

#[test]
fn sends_a_panic_without_its_secrets() {
    report_panics();
    let events = sent(|| {
        let _ = panic::catch_unwind(|| panic!("bad key {KEY}"));
    });
    let [event] = events.as_slice() else {
        panic!("{} events", events.len())
    };
    let exception = &event.exception.values[0];
    assert_eq!(exception.ty, "panic");
    assert_eq!(exception.value.as_deref(), Some("bad key [secret]"));
    let frames = &exception.stacktrace.as_ref().expect("a stack trace").frames;
    assert!(frames.iter().any(|f| {
        f.function
            .as_deref()
            .is_some_and(|name| name.contains("sends_a_panic"))
    }));
}

#[test]
fn keeps_warnings_and_failed_starts_here() {
    let events = sent(|| {
        tracing::warn!("slow");
        tracing::info!("started");
        tracing::error!(target: LOG_ONLY, "SWITCHER_URL is not set");
    });
    assert!(events.is_empty());
}

#[test]
fn sends_an_error_in_a_loop_twenty_times() {
    let events = sent(|| {
        for n in 0..50 {
            tracing::error!("session {n} failed");
        }
    });
    assert_eq!(events.len(), 20);
}

#[test]
fn does_nothing_without_a_dsn_and_refuses_a_wrong_setting() {
    let off = start(&Config::default()).expect("off");
    assert!(!off.on());
    let wrong = |change: fn(&mut Config)| {
        let mut config = config();
        change(&mut config);
        start(&config).err()
    };
    assert!(wrong(|c| c.dsn = "nonsense".into()).is_some());
    assert!(wrong(|c| c.environment = String::new()).is_some());
    assert!(wrong(|c| c.environment = "prod".into()).is_some());
}
