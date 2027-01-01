//! Keeps one error in a loop from using up the month, as
//! `createErrorLimiter` in `@repo/sentry` does, with the same numbers.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use sentry::protocol::Event;

const PER_ERROR: u32 = 20;
const TOTAL: u32 = 200;
const WINDOW: Duration = Duration::from_secs(24 * 60 * 60);

/// The longest text two errors are compared by.
const KEY_CHARS: usize = 200;

pub struct Limiter {
    since: Instant,
    total: u32,
    sent: HashMap<String, u32>,
}

impl Limiter {
    pub fn new(now: Instant) -> Self {
        Self {
            since: now,
            total: 0,
            sent: HashMap::new(),
        }
    }

    /// What is refused doesn't count, so a loop leaves room for a new error.
    pub fn allow(&mut self, event: &Event<'_>, now: Instant) -> bool {
        if now.duration_since(self.since) >= WINDOW {
            *self = Self::new(now);
        }
        if self.total >= TOTAL {
            return false;
        }
        let sent = self.sent.entry(key(event)).or_default();
        if *sent >= PER_ERROR {
            return false;
        }
        *sent += 1;
        self.total += 1;
        true
    }
}

/// The error's text without its numbers and ids: "feed 12 closed" and
/// "feed 13 closed" are the same error.
fn key(event: &Event<'_>) -> String {
    let text = match event.exception.values.last() {
        Some(e) => format!("{}: {}", e.ty, e.value.as_deref().unwrap_or_default()),
        None => event.message.clone().unwrap_or_default(),
    };
    text.split_inclusive(|c: char| !c.is_alphanumeric())
        .flat_map(|word| {
            let number = word.chars().any(|c| c.is_ascii_digit());
            word.chars()
                .filter(move |c| !number || !c.is_alphanumeric())
        })
        .take(KEY_CHARS)
        .collect()
}

#[cfg(test)]
mod tests;
