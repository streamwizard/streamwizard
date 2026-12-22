//! SWIRL-142, case 2: lookups of session ids rest-api does not know
//! (architecture §5.3 "Sessions come from the session endpoint only").
//!
//! rest-api reads the session first and counts only misses (SWIRL-180), so
//! a lookup that finds a servable session is always answered. Over a node's
//! miss limit only a miss gets 429 (instead of 404). The tests show: a valid
//! session starts, a parked session resumes and a running session picks up
//! its renewal while the node is over its limit.
//!
//! The ingest gives lookups of new ids their own budget (SWIRL-179,
//! architecture §5.3 "Lookup budget"; per source 4 in flight and 10 misses,
//! 1 more per 30 s; per node 10 lookups/s, burst 32) and holds an id that
//! got 429 for `negative_ttl` only, never for the `Retry-After`. The tests
//! show: the per-source and per-node limits hold; a dropped id is not
//! negative-cached; a 429 holds an id for `negative_ttl`; resumes, re-checks
//! and lookups that find a session are never limited.
//!
//! A new session from an address whose misses are used up waits for a token:
//! unit test `new_session_waits_for_a_miss_token` in
//! `src/lookup_budget/tests.rs`. A parked id whose resume lookup fails is
//! held (SWIRL-178), so its datagrams are not charged to the phone's own
//! address.
//!
//! rest-api is a stand-in ([`MissLimitedApi`]) with the miss limit of
//! `apps/rest-api/src/modules/ingest-nodes/live-sessions.ts` after
//! SWIRL-180: the session is read first; a servable session gets 200 and is
//! never counted; a miss is counted in a fixed 10 min window that starts
//! with the node's first counted miss; at 60 counted, a miss gets 429 with
//! `Retry-After` = whole seconds until the window ends (at least 1), and a
//! refused miss is not counted. The route's request limit for load (30/s,
//! burst 100, 429 with `Retry-After: 1`) is not modelled as a bucket; a
//! test can switch it on for every lookup ([`MissLimitedApi::refuse_for_load`]).
//! The stand-in's clock can be moved forward, so the 10 min window needs no
//! waiting; the ingest's own clock is the real one.
//!
//! Real localhost UDP (127.0.0.x source binds work on Linux loopback): the
//! unknown ids come from 127.0.0.3 and 127.0.0.10 up, phones from 127.0.0.1 /
//! 127.0.0.4, so case 1 (the per-address budget) stays out of the way
//! unless a test wants it.

mod common;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::*;
use ingest::lookup_budget::LookupLimits;
use ingest::ratelimit::RateLimit;
use ingest::session::SessionId;
use ingest::{ServerStats, StatsSnapshot};
use protocol::{ClearHeader, PacketType};
use time::OffsetDateTime;
use tokio::net::UdpSocket;
use wiremock::matchers::{header, method, path_regex};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};
#[path = "lookup_miss_budget/empty_budgets.rs"]
mod empty_budgets;
#[path = "lookup_miss_budget/one_address.rs"]
mod one_address;
#[path = "lookup_miss_budget/over_miss_limit.rs"]
mod over_miss_limit;

/// rest-api's `MISS_LIMIT` and window.
const MISS_LIMIT: u32 = 60;
const WINDOW: Duration = Duration::from_secs(600);
/// The ingest's default lookup budget (SWIRL-179).
const SOURCE_MISSES: usize = 10;
const SOURCE_IN_FLIGHT: usize = 4;
const NODE_BURST: f64 = 32.0;
const NODE_PER_SECOND: f64 = 10.0;
/// Six addresses of ten misses each: rest-api's limit of 60.
const SIX: [&str; 6] = [
    "127.0.0.10",
    "127.0.0.11",
    "127.0.0.12",
    "127.0.0.13",
    "127.0.0.14",
    "127.0.0.15",
];
/// Six more, for a second window.
const SIX_MORE: [&str; 6] = [
    "127.0.0.20",
    "127.0.0.21",
    "127.0.0.22",
    "127.0.0.23",
    "127.0.0.24",
    "127.0.0.25",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Answer {
    status: u16,
    retry_after: Option<u64>,
}

struct Window {
    count: u32,
    reset_at: Instant,
}

struct ApiState {
    sessions: HashMap<String, (SessionId, [u8; 32], OffsetDateTime, OffsetDateTime)>,
    /// Added to the real clock: the stand-in's "now".
    skew: Duration,
    window: Option<Window>,
    /// The route's request limit refuses every lookup (429, 1 s).
    refuse_for_load: bool,
    /// Every answer is sent this much later (nothing else changes).
    delay: Duration,
    /// Every lookup the node made, in order, with the real time it came.
    log: Vec<(String, Answer, Instant)>,
}

/// The node lookup of rest-api with its per-node miss limit (see the
/// module docs). One node: the test ingest's key.
#[derive(Clone)]
struct MissLimitedApi(Arc<Mutex<ApiState>>);

impl MissLimitedApi {
    async fn mount(mock: &MockServer) -> Self {
        let api = Self(Arc::new(Mutex::new(ApiState {
            sessions: HashMap::new(),
            skew: Duration::ZERO,
            window: None,
            refuse_for_load: false,
            delay: Duration::ZERO,
            log: Vec::new(),
        })));
        Mock::given(method("GET"))
            .and(path_regex(r"^/api/ingest-nodes/live-sessions/[^/]+$"))
            .and(header(
                "Authorization",
                format!("Bearer {NODE_KEY}").as_str(),
            ))
            .respond_with(api.clone())
            .mount(mock)
            .await;
        api
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, ApiState> {
        self.0.lock().unwrap()
    }

    /// A servable session (created now, expiring at `expires_at`).
    fn insert(&self, n: u64, expires_at: OffsetDateTime) -> (SessionId, [u8; 32]) {
        let id = session_id(n);
        let key = secret(n as u8);
        self.lock().sessions.insert(
            id.to_string(),
            (id, key, OffsetDateTime::now_utc(), expires_at),
        );
        (id, key)
    }

    /// The phone renewed its session (`POST …/renew` is limited per user,
    /// not by the node's misses).
    fn renew(&self, id: SessionId, expires_at: OffsetDateTime) {
        self.lock().sessions.get_mut(&id.to_string()).unwrap().3 = expires_at;
    }

    /// While on, every lookup is refused as by the route's request limit:
    /// 429 with `Retry-After: 1`, nothing read, nothing counted.
    fn refuse_for_load(&self, on: bool) {
        self.lock().refuse_for_load = on;
    }

    /// Every answer from now on comes `d` later.
    fn delay(&self, d: Duration) {
        self.lock().delay = d;
    }

    /// Moves the stand-in's clock forward.
    fn advance(&self, d: Duration) {
        self.lock().skew += d;
    }

    fn lookups(&self) -> usize {
        self.lock().log.len()
    }

    fn answers_for_raw(&self, raw: u64) -> Vec<(Answer, Instant)> {
        let id = SessionId::new(raw).unwrap().to_string();
        self.lock()
            .log
            .iter()
            .filter(|(i, ..)| *i == id)
            .map(|&(_, a, t)| (a, t))
            .collect()
    }

    fn answers_for(&self, id: SessionId) -> Vec<Answer> {
        self.answers_for_raw(id.get())
            .into_iter()
            .map(|(a, _)| a)
            .collect()
    }

    fn count(&self, status: u16) -> usize {
        self.lock()
            .log
            .iter()
            .filter(|(_, a, _)| a.status == status)
            .count()
    }

    /// Misses counted in the current window, if one is open.
    fn misses_counted(&self) -> Option<u32> {
        let st = self.lock();
        let now = Instant::now() + st.skew;
        st.window
            .as_ref()
            .filter(|w| now < w.reset_at)
            .map(|w| w.count)
    }
}

impl Respond for MissLimitedApi {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let raw = request
            .url
            .path()
            .rsplit('/')
            .next()
            .unwrap_or_default()
            .to_owned();
        let mut st = self.lock();
        let now = Instant::now() + st.skew;
        // The TtlCache entry is gone once its window has ended.
        if st.window.as_ref().is_some_and(|w| now >= w.reset_at) {
            st.window = None;
        }
        let wall = OffsetDateTime::now_utc() + st.skew;
        let found = st.sessions.get(&raw).is_some_and(|s| s.3 > wall);
        let answer = if st.refuse_for_load {
            // The request limit comes before the read.
            Answer {
                status: 429,
                retry_after: Some(1),
            }
        } else if found {
            // Read first: a servable session is always answered and never
            // counted (SWIRL-180).
            Answer {
                status: 200,
                retry_after: None,
            }
        } else if let Some(w) = st.window.as_ref().filter(|w| w.count >= MISS_LIMIT) {
            // A miss over the limit: refused, not counted.
            let wait = (w.reset_at - now).as_secs_f64().ceil().max(1.0) as u64;
            Answer {
                status: 429,
                retry_after: Some(wait),
            }
        } else {
            match st.window.as_mut() {
                Some(w) => w.count += 1,
                None => {
                    st.window = Some(Window {
                        count: 1,
                        reset_at: now + WINDOW,
                    })
                }
            }
            Answer {
                status: 404,
                retry_after: None,
            }
        };
        st.log.push((raw.clone(), answer, Instant::now()));
        let template = match answer.status {
            200 => {
                let (id, key, created, expires) = st.sessions[&raw];
                ResponseTemplate::new(200).set_body_json(session_json_created(
                    id,
                    &key,
                    Some(created),
                    expires,
                ))
            }
            429 => ResponseTemplate::new(429)
                .insert_header("Retry-After", answer.retry_after.unwrap().to_string())
                .set_body_json(serde_json::json!({ "error": "Too many unknown sessions" })),
            _ => ResponseTemplate::new(404)
                .set_body_json(serde_json::json!({ "error": "Session not found" })),
        };
        template.set_delay(st.delay)
    }
}

fn tweak(c: &mut ingest::ServerConfig) {
    c.trace_dir = None;
    c.record = false;
    c.srt_output = None;
    c.plugin_listen = None;
    // The node burst (32), not the new-id slot cap (SWIRL-261, default 24 of
    // 32), is what these tests measure: lift the cap above the burst.
    c.max_pending_lookups = 40;
    c.max_new_lookups = 32;
}

/// A lookup budget that never refills within a test: `misses` per source,
/// `node` for the node.
fn stuck_budget(misses: u32, node: u32) -> LookupLimits {
    let stuck = |burst| RateLimit {
        burst,
        per_second: 1e-6,
    };
    LookupLimits {
        misses: stuck(misses),
        node: stuck(node),
        ..LookupLimits::default()
    }
}

/// New-id lookups the ingest has started and not got an answer for.
fn in_flight(s: &StatsSnapshot) -> u64 {
    s.lookups - s.lookups_found - s.lookups_not_found - s.lookups_failed
}

/// Waits until the dispatcher has read `n` more datagrams than `mark`
/// and no lookup is in flight.
async fn settle(stats: &ServerStats, mark: &StatsSnapshot, n: usize) {
    let want = mark.datagrams_in + n as u64;
    assert!(
        wait_for(Duration::from_secs(10), || stats.snapshot().datagrams_in
            >= want)
        .await,
        "every datagram read: {:?}",
        stats.snapshot()
    );
    assert!(
        wait_for(Duration::from_secs(10), || in_flight(&stats.snapshot())
            == 0)
        .await,
        "every lookup answered: {:?}",
        stats.snapshot()
    );
}

/// Sends clear headers (`LINK_HELLO`) with session ids rest-api does not
/// know, from one or more addresses.
struct UnknownIds {
    sockets: Vec<UdpSocket>,
    state: u64,
    sent: u64,
}

impl UnknownIds {
    /// One socket per address (`127.0.0.x`, any port).
    async fn from(addrs: &[&str]) -> Self {
        let mut sockets = Vec::new();
        // Its own ids per set of addresses (two senders in one test never
        // send the same id).
        let mut state: u64 = 0x5157_1420_dead_beef;
        for a in addrs {
            sockets.push(UdpSocket::bind(format!("{a}:0")).await.unwrap());
            for b in a.bytes() {
                state = (state ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3);
            }
        }
        Self {
            sockets,
            state: state | 1,
            sent: 0,
        }
    }

    fn random_id(&mut self) -> u64 {
        self.state ^= self.state << 13;
        self.state ^= self.state >> 7;
        self.state ^= self.state << 17;
        self.state | 1
    }

    async fn send(&mut self, from: usize, id: u64, to: std::net::SocketAddr) {
        let h = ClearHeader {
            packet_type: PacketType::LinkHello,
            link_id: 0,
            session_id: id,
            tx_counter: 0,
        };
        self.sockets[from].send_to(&h.to_bytes(), to).await.unwrap();
        self.sent += 1;
    }

    /// `n` fresh random ids, round robin over the addresses, without
    /// waiting.
    async fn send_new_ids(&mut self, to: std::net::SocketAddr, n: usize) {
        for i in 0..n {
            let id = self.random_id();
            self.send(i % self.sockets.len(), id, to).await;
        }
    }

    /// One fresh random id from address `from`, waited out: it is looked
    /// up and answered.
    async fn miss(&mut self, ingest: &TestIngest, from: usize) {
        let mark = ingest.snap();
        let id = self.random_id();
        self.send(from, id, ingest.addr).await;
        settle(&ingest.stats, &mark, 1).await;
        let s = ingest.snap();
        assert_eq!(s.lookups, mark.lookups + 1, "looked up: {s:?}");
    }

    /// One fresh random id from address `from`: whether the lookup budget
    /// dropped it (no lookup).
    async fn probe(&mut self, ingest: &TestIngest, from: usize) -> bool {
        let mark = ingest.snap();
        let id = self.random_id();
        self.send(from, id, ingest.addr).await;
        settle(&ingest.stats, &mark, 1).await;
        let s = ingest.snap();
        s.lookups_budget_dropped == mark.lookups_budget_dropped + 1 && s.lookups == mark.lookups
    }

    /// `n` random ids spread evenly over the addresses, each looked up
    /// exactly once: the ids the lookup budget drops are sent again (in
    /// rounds of 100 ms) until rest-api has seen them. A dropped id has no
    /// negative entry, so that is possible (SWIRL-179). Every round is
    /// waited out (all datagrams read, no lookup in flight), so an id is
    /// sent again only when it was dropped, never looked up twice.
    async fn use_up_misses(&mut self, ingest: &TestIngest, api: &MissLimitedApi, n: usize) {
        let stats = ingest.stats.clone();
        let start = stats.snapshot();
        let misses = api.count(404);
        let mut left: Vec<(usize, u64)> = (0..n)
            .map(|i| (i % self.sockets.len(), self.random_id()))
            .collect();
        let deadline = Instant::now() + Duration::from_secs(60);
        while !left.is_empty() {
            assert!(Instant::now() < deadline, "stuck: {left:?}");
            let mark = stats.snapshot();
            for &(from, id) in &left {
                self.send(from, id, ingest.addr).await;
            }
            settle(&stats, &mark, left.len()).await;
            left.retain(|&(_, id)| api.answers_for_raw(id).is_empty());
            if !left.is_empty() {
                // The node's lookup rate refills (10/s).
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
        let s = stats.snapshot();
        assert_eq!(s.lookups_refused, start.lookups_refused, "{s:?}");
        assert_eq!(api.count(404), misses + n);
    }
}
