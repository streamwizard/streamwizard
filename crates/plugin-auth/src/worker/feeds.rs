// SPDX-License-Identifier: MIT
//! The feed list (SWIRL-229): the source properties' feed picker asks for
//! it with [`Worker::request_feeds`] (returns at once), the `swl-auth`
//! thread fetches it between its session calls, and readers look at the
//! result with [`Worker::with_feeds`] (a short lock, never held across
//! HTTP). Feed ids and names are not secrets; the token is never logged.

use super::*;
use crate::answer::Feed;

/// The feed list's state. The numbers are the C API's `SWIRL_FEEDS_*`.
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FeedsState {
    /// Never asked for.
    None = 1,
    /// A fetch is on its way (the last list stays readable).
    Fetching = 2,
    /// The list was loaded (it may be empty).
    Ready = 3,
    /// It could not be loaded (transport, 429, 5xx, bad answer).
    Error = 4,
    /// No usable token: unreadable, refused before, or 401 now.
    NotLoggedIn = 5,
    /// 403: the account has no access.
    Forbidden = 6,
}

/// The latest feed list and how it got there.
#[derive(Debug, Clone)]
pub struct FeedList {
    pub state: FeedsState,
    /// The HTTP status of the last failure; 0 = none or no HTTP answer.
    pub http_status: u16,
    /// Counts finished fetches (success or not), from 0.
    pub generation: u32,
    /// Empty unless the last fetch succeeded.
    pub feeds: Vec<Feed>,
    /// When the last fetch finished.
    finished_at: Option<Instant>,
    /// 429: no fetch before this.
    not_before: Option<Instant>,
}

impl FeedList {
    pub(super) fn new() -> Self {
        Self {
            state: FeedsState::None,
            http_status: 0,
            generation: 0,
            feeds: Vec::new(),
            finished_at: None,
            not_before: None,
        }
    }
}

impl Worker {
    /// Asks for the feed list; returns at once with the state. A no-op
    /// while a fetch is on its way, while the last one finished less than
    /// `max_age` ago (0 = always fetch) or during a 429's `Retry-After`.
    pub fn request_feeds(&self, max_age: Duration) -> FeedsState {
        let mut f = lock(&self.shared.feeds);
        let now = Instant::now();
        let fresh = f
            .finished_at
            .is_some_and(|t| now.saturating_duration_since(t) < max_age);
        if f.state == FeedsState::Fetching || fresh || f.not_before.is_some_and(|nb| now < nb) {
            return f.state;
        }
        f.state = FeedsState::Fetching;
        drop(f);
        if self.tx.send(Cmd::Feeds).is_err() {
            let mut f = lock(&self.shared.feeds);
            f.state = FeedsState::Error;
            f.generation = f.generation.wrapping_add(1);
            return FeedsState::Error;
        }
        FeedsState::Fetching
    }

    /// Runs `read` on the latest feed list, under a lock the worker holds
    /// only to store a result.
    pub fn with_feeds<R>(&self, read: impl FnOnce(&FeedList) -> R) -> R {
        read(&lock(&self.shared.feeds))
    }
}

impl Run {
    /// One feed list fetch (`Cmd::Feeds`).
    pub(super) fn fetch_feeds(&mut self) {
        if self.stopping() {
            return;
        }
        // The refused token is never sent again: checked without HTTP.
        let result = if self.guard.check() == Err(TokenError::Refused) {
            Err(Error::Token(TokenError::Refused))
        } else {
            self.client.list_feeds()
        };
        let now = Instant::now();
        let mut nb = None;
        let (state, http, feeds) = match result {
            Ok(feeds) => {
                self.info(&format!("plugin feed list loaded: {} feeds", feeds.len()));
                (FeedsState::Ready, 0, feeds)
            }
            Err(e) => {
                let (state, http) = match e {
                    Error::Unauthorized => (FeedsState::NotLoggedIn, 401),
                    Error::Token(_) => (FeedsState::NotLoggedIn, 0),
                    Error::Forbidden => (FeedsState::Forbidden, 403),
                    Error::RateLimited { retry_after } => {
                        let wait = retry_after
                            .map_or(self.timing.rate_limited_wait, |d| self.timing.server(d));
                        nb = Some(now + wait);
                        (FeedsState::Error, 429)
                    }
                    Error::UnexpectedStatus(code) => (FeedsState::Error, code),
                    _ => (FeedsState::Error, 0),
                };
                if e != Error::Token(TokenError::Refused) {
                    self.warn(&format!("plugin feed list not loaded: {e}"));
                }
                (state, http, Vec::new())
            }
        };
        let mut f = lock(&self.shared.feeds);
        f.state = state;
        f.http_status = http;
        f.feeds = feeds;
        f.finished_at = Some(now);
        f.not_before = nb;
        f.generation = f.generation.wrapping_add(1);
    }
}
