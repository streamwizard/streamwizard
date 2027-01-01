//! Turns a logged error into an event. The SDK's own layer for this is
//! deprecated; its new ones send log lines, not errors.

use std::fmt::Debug;

use sentry::protocol::{Context, Event, Exception, Map, Value};
use tracing::field::{Field, Visit};
use tracing::{Level, Subscriber};
use tracing_subscriber::Layer;

/// `tracing::error!(target: crash_reports::LOG_ONLY, ...)` is logged and not
/// sent.
pub const LOG_ONLY: &str = "log_only";

/// Reports every `tracing::error!`. Add it next to the log's own layer; it
/// does nothing until [`start`](crate::start) turned the reports on.
pub fn layer<S: Subscriber>() -> impl Layer<S> {
    Errors
}

struct Errors;

impl<S: Subscriber> Layer<S> for Errors {
    fn on_event(&self, event: &tracing::Event<'_>, _: tracing_subscriber::layer::Context<'_, S>) {
        let logged = event.metadata();
        if *logged.level() != Level::ERROR || logged.target() == LOG_ONLY {
            return;
        }
        let mut fields = Fields::default();
        event.record(&mut fields);
        let mut contexts = Map::new();
        contexts.insert(
            "location".to_owned(),
            Context::Other(Map::from([
                ("file".to_owned(), logged.file().into()),
                ("line".to_owned(), logged.line().into()),
            ])),
        );
        if !fields.others.is_empty() {
            contexts.insert("fields".to_owned(), Context::Other(fields.others));
        }
        sentry::capture_event(Event {
            // As an exception, not a message: Sentry's error monitors count
            // nothing else.
            exception: vec![Exception {
                ty: logged.target().to_owned(),
                value: fields.message,
                ..Default::default()
            }]
            .into(),
            contexts,
            ..Default::default()
        });
    }
}

#[derive(Default)]
struct Fields {
    message: Option<String>,
    others: Map<String, Value>,
}

impl Fields {
    fn add(&mut self, field: &Field, value: Value) {
        self.others.insert(field.name().to_owned(), value);
    }
}

/// Every other type arrives at `record_debug`: errors and `%value` as the
/// text they display.
impl Visit for Fields {
    fn record_bool(&mut self, field: &Field, value: bool) {
        self.add(field, value.into());
    }

    fn record_i64(&mut self, field: &Field, value: i64) {
        self.add(field, value.into());
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        self.add(field, value.into());
    }

    fn record_str(&mut self, field: &Field, value: &str) {
        self.add(field, value.into());
    }

    fn record_debug(&mut self, field: &Field, value: &dyn Debug) {
        let text = format!("{value:?}");
        if field.name() == "message" {
            self.message = Some(text);
        } else {
            self.add(field, text.into());
        }
    }
}
