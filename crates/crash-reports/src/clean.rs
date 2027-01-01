//! Leaves in an event what a fault is found by.

use sentry::protocol::{Context, Event, Map, Value};

use crate::secrets::{is_secret_name, mask};

pub fn event(event: &mut Event<'_>) {
    event.user = None;
    event.request = None;
    event.server_name = None;
    event.breadcrumbs = Default::default();
    if let Some(message) = &mut event.message {
        *message = mask(message);
    }
    if let Some(entry) = &mut event.logentry {
        entry.message = mask(&entry.message);
        entry.params.iter_mut().for_each(value);
    }
    for exception in &mut event.exception.values {
        if let Some(text) = &mut exception.value {
            *text = mask(text);
        }
    }
    for tag in event.tags.values_mut() {
        *tag = mask(tag);
    }
    fields(&mut event.extra);
    for context in event.contexts.values_mut() {
        if let Context::Other(data) = context {
            fields(data);
        }
    }
}

fn fields(data: &mut Map<String, Value>) {
    for (name, field) in data {
        named(name, field);
    }
}

fn named(name: &str, field: &mut Value) {
    if is_secret_name(name) {
        *field = "[secret]".into();
    } else {
        value(field);
    }
}

fn value(field: &mut Value) {
    match field {
        Value::String(text) => *text = mask(text),
        Value::Array(items) => items.iter_mut().for_each(value),
        Value::Object(items) => items.iter_mut().for_each(|(name, item)| named(name, item)),
        Value::Null | Value::Bool(_) | Value::Number(_) => {}
    }
}
