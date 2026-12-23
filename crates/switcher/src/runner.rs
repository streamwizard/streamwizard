//! The runner: one task owns every user's [`Engine`] and takes all inputs
//! over one bounded channel ([`Msg`]): feed frames, config loads and the
//! answers of effects. Effects run in spawned tasks and never block it;
//! each answers with exactly one [`Msg::Answer`] (the rest-api client has
//! a timeout). An engine that panics is dropped, alone; the next full
//! config load builds it again. Every map is bounded by the users with a
//! config; a disabled user's engine is kept 15 minutes after it was
//! disabled (so late samples of its ended sessions stay ignored when it
//! comes back), then dropped at the next full load.
//!
//! **Scene events are ordered without comparing clocks** (SWIRL-488
//! delivers them late, twice, or after `stopped`). Node events (scene and
//! lifecycle) are ordered among themselves by their `at`, the node's clock:
//! an older one or a repeat is dropped. One more than 30 s older than the
//! newest is the node's clock stepping back: taken, as a new base. Against
//! our own reads and sets nothing is compared: a scene event that names
//! another scene than our own read or set since the last event may be late
//! or new, so OBS is read ([`Input::ReadObs`]) instead of guessing.

mod decisions;
mod effects;
mod scenes;

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use serde_json::Value;
use switcher_core::{Config, Engine, Hold, Input, NodePath, Outage, SceneRef};
use tokio::sync::mpsc;
use tracing::{error, info};

use crate::clock::Clock;
use crate::configs::{OutageWire, UserConfig};
use crate::health::Health;
use crate::obs::WarningBudget;
use crate::rest::Rest;
use crate::status::Outbox;

pub use effects::transition_body;
use scenes::{answer, dry_feed, node_event};

/// More effects than this from one input means a loop.
const MAX_EFFECTS: usize = 200;
/// A disabled user's engine is dropped this long after it was disabled,
/// streaming or not.
const DISABLED_KEEP_MS: u64 = 15 * 60_000;
/// Ingest nodes whose samples are timed, and for how long after the last.
const NODES_MAX: usize = 1_024;
const NODE_KEEP_MS: u64 = 10 * 60_000;
/// A hold expiry that moved less than this between loads is clock jitter.
const HOLD_JITTER_MS: u64 = 1_000;

#[derive(Debug)]
pub enum Msg {
    /// A feed frame for `user`; `at`: when it happened (epoch ms), if known.
    Feed {
        user: String,
        input: Input,
        at: Option<i64>,
    },
    FeedUp,
    FeedDown,
    /// A successful full load; `bad`: users whose entry did not parse.
    Configs {
        configs: HashMap<String, UserConfig>,
        bad: Vec<String>,
    },
    /// One user's reload; `None`: disabled.
    Config(String, Option<Box<UserConfig>>),
    /// The answer of an effect.
    Answer {
        user: String,
        epoch: u64,
        inputs: Vec<Input>,
    },
}

/// What the effects need, apart from the slots.
pub struct Ctx {
    pub clock: Clock,
    pub rest: Rest,
    pub out: Arc<Outbox>,
    pub health: Arc<Health>,
    pub dry_run: bool,
    /// A transition is given up this long after its first send.
    pub give_up: Duration,
    pub warning: WarningBudget,
    pub hook: TestHook,
    tx: mpsc::WeakSender<Msg>,
    decisions: decisions::Decisions,
}

/// Faults for tests only.
#[doc(hidden)]
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum TestHook {
    #[default]
    None,
    /// This user's engine panics on its next input.
    PanicEngine(String),
    /// The runner itself panics at the next feed reconnect.
    PanicRunner,
}

#[derive(Debug, Default)]
struct Slot {
    /// Tells this engine's answers from a dropped one's (ids restart at 1).
    epoch: u64,
    engine: Option<Engine>,
    cfg: Option<UserConfig>,
    /// What the engine was given last.
    given: Option<Config>,
    /// (expiry wall, on our clock) of the hold.
    hold_mono: Option<(i64, u64)>,
    deadline: Option<u64>,
    /// When the user was disabled; dropped [`DISABLED_KEEP_MS`] later.
    disabled_at: Option<u64>,
    /// The newest node event: its `at` (node clock) and scene (`None`: a
    /// lifecycle event).
    last_event: Option<(i64, Option<SceneRef>)>,
    /// Our own last read or landed set, and whether it came after the
    /// newest node event.
    ours: Option<SceneRef>,
    ours_newer: bool,
    /// Dry run: the scene the engine believes (its own decisions), and
    /// the real one.
    virt: Option<SceneRef>,
    real: Option<SceneRef>,
    last_switch: Option<Value>,
    offline_since: Option<i64>,
    /// Engine report id → (transition UUID, first sent), for retries.
    transitions: VecDeque<(u64, uuid::Uuid, u64)>,
    read_started: Option<u64>,
    /// (set id, decision time, target) of the switch in flight.
    pending_set: Option<(u64, u64, SceneRef)>,
    /// The decision log's rate limit, and the skip logged last (target
    /// uuid, why), so a skip is logged when it starts, not at every input.
    decided: decisions::Limit,
    skip: Option<(String, &'static str)>,
}

pub struct Runner {
    ctx: Ctx,
    rx: mpsc::Receiver<Msg>,
    slots: HashMap<String, Slot>,
    /// When samples of each ingest node arrived, of every user.
    nodes: HashMap<String, NodePath>,
    deadlines: BTreeSet<(u64, String)>,
    feed_up: bool,
    next_gen: u64,
}

impl Runner {
    /// `tx` must be the sender of `rx`; the runner keeps only a weak one,
    /// so it ends when every other sender is gone.
    pub fn new(ctx_parts: CtxParts, tx: &mpsc::Sender<Msg>, rx: mpsc::Receiver<Msg>) -> Self {
        let CtxParts {
            clock,
            rest,
            out,
            health,
            dry_run,
            give_up,
            warning,
            hook,
        } = ctx_parts;
        let rest_log = rest.clone();
        Self {
            ctx: Ctx {
                clock,
                rest,
                out,
                health,
                dry_run,
                give_up,
                warning,
                hook,
                tx: tx.downgrade(),
                decisions: decisions::Decisions::start(rest_log, decisions::QUEUE),
            },
            rx,
            slots: HashMap::new(),
            nodes: HashMap::new(),
            deadlines: BTreeSet::new(),
            feed_up: false,
            next_gen: 1,
        }
    }

    pub async fn run(mut self) {
        loop {
            let until = self
                .deadlines
                .first()
                .map(|(t, _)| self.ctx.clock.instant(*t));
            let sleep = async move {
                match until {
                    Some(t) => tokio::time::sleep_until(t).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                msg = self.rx.recv() => match msg {
                    Some(m) => self.on_msg(m),
                    None => return,
                },
                () = sleep => self.due(),
            }
        }
    }

    fn due(&mut self) {
        let now = self.ctx.clock.now();
        while let Some((t, _)) = self.deadlines.first()
            && *t <= now
        {
            let (_, user) = self.deadlines.pop_first().expect("checked");
            if let Some(s) = self.slots.get_mut(&user) {
                s.deadline = None;
            }
            self.drive(&user, Input::Tick);
        }
    }

    fn on_msg(&mut self, msg: Msg) {
        match msg {
            Msg::Feed { user, input, at } => self.feed(user, input, at),
            Msg::FeedUp | Msg::FeedDown => {
                if self.ctx.hook == TestHook::PanicRunner {
                    panic!("test hook: the runner panics");
                }
                self.feed_up = matches!(msg, Msg::FeedUp);
                let users: Vec<String> = self.slots.keys().cloned().collect();
                for u in users {
                    let input = if self.feed_up {
                        Input::FeedUp
                    } else {
                        Input::FeedDown
                    };
                    self.drive(&u, input);
                }
            }
            Msg::Configs { configs, bad } => self.load_all(configs, &bad),
            Msg::Config(user, cfg) => match cfg {
                Some(c) => self.apply(user, *c),
                None => self.disable(&user),
            },
            Msg::Answer {
                user,
                epoch,
                inputs,
            } => {
                let Some(slot) = self.slots.get_mut(&user).filter(|s| s.epoch == epoch) else {
                    return;
                };
                let inputs: Vec<Input> = inputs
                    .into_iter()
                    .map(|i| answer(slot, i, self.ctx.dry_run))
                    .collect();
                for i in inputs {
                    self.drive(&user, i);
                }
            }
        }
    }

    fn heard_node(&mut self, id: &str) {
        let now = self.ctx.clock.now();
        if let Some(path) = self.nodes.get_mut(id) {
            *path = NodePath::heard(Some(*path), now);
        } else if self.nodes.len() < NODES_MAX {
            self.nodes.insert(id.to_owned(), NodePath::heard(None, now));
        }
    }

    fn feed(&mut self, user: String, input: Input, at: Option<i64>) {
        if let Input::Sample(s) | Input::SampleNow(s) = &input
            && let Some(id) = &s.node_id
        {
            self.heard_node(id);
        }
        let Some(slot) = self.slots.get_mut(&user) else {
            return;
        };
        if let Input::Sample(_) = &input {
            self.ctx
                .health
                .last_sample_at
                .store(self.ctx.clock.now().max(1), Ordering::Relaxed);
        }
        let Some(input) = node_event(slot, input, at) else {
            return;
        };
        if self.ctx.dry_run && !dry_feed(&user, slot, &input) {
            return;
        }
        self.drive(&user, input);
    }

    /// Hands `first` to the user's engine and runs its effects; answers
    /// that need no I/O go back in at once.
    fn drive(&mut self, user: &str, first: Input) {
        let now = self.ctx.clock.now();
        let Some(slot) = self.slots.get_mut(user) else {
            return;
        };
        let mut queue = VecDeque::from([first]);
        let mut n = 0;
        while let Some(input) = queue.pop_front() {
            if let Input::CommandDone { id, result } = &input {
                self.ctx.measure(user, slot, *id, result.is_ok(), now);
                let set = slot.engine.as_ref().and_then(|e| e.pending_switch(*id));
                if let (Some(t), Err(e)) = (set, result) {
                    self.ctx.set_failed(user, slot, &t, *e);
                }
            }
            let Some(engine) = slot.engine.as_mut() else {
                return;
            };
            let path = engine.node().and_then(|id| self.nodes.get(id)).copied();
            engine.node_path(path);
            let hook = &self.ctx.hook;
            let Ok(effects) = catch_unwind(AssertUnwindSafe(|| {
                if matches!(hook, TestHook::PanicEngine(u) if u == user) {
                    panic!("test hook: this engine panics");
                }
                engine.handle(input, now)
            })) else {
                error!(
                    user,
                    "engine panicked; this user is dropped until the next config load"
                );
                if let Some(d) = slot.deadline {
                    self.deadlines.remove(&(d, user.to_owned()));
                }
                self.slots.remove(user);
                self.count_users();
                return;
            };
            for e in effects {
                n += 1;
                if n > MAX_EFFECTS {
                    error!(user, "effect loop; input dropped");
                    queue.clear();
                    break;
                }
                self.ctx.effect(user, slot, e, &mut queue);
            }
        }
        self.ctx.skips(user, slot, now);
        let next = slot.engine.as_ref().and_then(Engine::next_deadline);
        if next != slot.deadline {
            if let Some(d) = slot.deadline {
                self.deadlines.remove(&(d, user.to_owned()));
            }
            if let Some(d) = next {
                self.deadlines.insert((d, user.to_owned()));
            }
            slot.deadline = next;
        }
    }

    fn load_all(&mut self, configs: HashMap<String, UserConfig>, bad: &[String]) {
        let first = !self.ctx.health.configs_loaded.swap(true, Ordering::Relaxed);
        let now = self.ctx.clock.now();
        let gone: Vec<String> = self
            .slots
            .iter()
            .filter(|(u, _)| !configs.contains_key(*u) && !bad.contains(u))
            .map(|(u, _)| u.clone())
            .collect();
        for u in gone {
            self.disable(&u);
        }
        self.slots
            .retain(|_, s| s.disabled_at.is_none_or(|t| now < t + DISABLED_KEEP_MS));
        self.nodes.retain(|_, n| now < n.last + NODE_KEEP_MS);
        let live: BTreeSet<(u64, String)> = self
            .deadlines
            .iter()
            .filter(|(_, u)| self.slots.contains_key(u))
            .cloned()
            .collect();
        self.deadlines = live;
        for (u, c) in configs {
            self.apply(u, c);
        }
        if first {
            info!(
                users = self.ctx.health.users.load(Ordering::Relaxed),
                "first config load"
            );
        }
    }

    fn apply(&mut self, user: String, cfg: UserConfig) {
        let now = self.ctx.clock.now();
        let new = !self.slots.contains_key(&user);
        if new {
            let epoch = self.next_gen;
            self.next_gen += 1;
            let slot = Slot {
                epoch,
                engine: Some(Engine::new(None, now)),
                ..Slot::default()
            };
            self.slots.insert(user.clone(), slot);
            if !self.feed_up {
                self.drive(&user, Input::FeedDown);
            }
        }
        // Gone when its engine panicked on the feed state just now.
        let Some(slot) = self.slots.get_mut(&user) else {
            return;
        };
        let clock = self.ctx.clock;
        // The expiry is converted again at every load; jitter keeps the old value.
        slot.hold_mono = cfg.hold.as_ref().and_then(|h| h.expires_ms()).map(|w| {
            let m = clock.to_mono(w);
            match slot.hold_mono {
                Some((pw, pm)) if pw == w && pm.abs_diff(m) < HOLD_JITTER_MS => (w, pm),
                _ => (w, m),
            }
        });
        let mut core = cfg.core.clone();
        core.hold = cfg.hold.as_ref().map(|h| Hold {
            scene: SceneRef {
                uuid: h.scene_uuid.clone(),
                name: h.scene_name.clone().unwrap_or_default(),
            },
            expires_at_ms: slot.hold_mono.map(|(_, m)| m),
        });
        let outage = cfg.outage.clone().filter(|_| new);
        slot.cfg = Some(cfg);
        slot.disabled_at = None;
        if slot.given.as_ref() != Some(&core) {
            slot.given = Some(core.clone());
            self.drive(&user, Input::Config(Some(Box::new(core))));
        }
        if let Some(o) = outage {
            self.resume(&user, o);
        }
        self.count_users();
    }

    /// Goes on with the outage that an earlier run stored.
    fn resume(&mut self, user: &str, o: OutageWire) {
        let now = self.ctx.clock.now() as i64;
        let Some(slot) = self.slots.get_mut(user) else {
            return;
        };
        info!(user, "going on with an outage from before the start");
        slot.offline_since = Some(o.since);
        let since = self.ctx.clock.to_mono_signed(o.since).min(now);
        let camera = o.camera;
        self.drive(user, Input::Outage(Outage { since, camera }));
    }

    fn disable(&mut self, user: &str) {
        let Some(slot) = self.slots.get_mut(user) else {
            return;
        };
        if slot.cfg.take().is_some() {
            slot.given = None;
            slot.disabled_at = Some(self.ctx.clock.now());
            info!(user, "switcher off for this user; OBS stays as it is");
            self.drive(user, Input::Config(None));
        }
        self.count_users();
    }

    fn count_users(&self) {
        let n = self.slots.values().filter(|s| s.cfg.is_some()).count();
        self.ctx.health.users.store(n as u64, Ordering::Relaxed);
    }
}

/// Builds a [`Runner`]'s context.
pub struct CtxParts {
    pub clock: Clock,
    pub rest: Rest,
    pub out: Arc<Outbox>,
    pub health: Arc<Health>,
    pub dry_run: bool,
    pub give_up: Duration,
    pub warning: WarningBudget,
    pub hook: TestHook,
}

#[cfg(test)]
mod tests;
