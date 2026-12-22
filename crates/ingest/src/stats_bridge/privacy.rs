//! Privacy scene posts (SWIRL-441): the phone's privacy button, a backup
//! for the app's own OBS switch. One [`PrivacyPoster`] per live session,
//! not per report: a report ends after the report gap (the phone usually
//! goes offline right after the tap) and a new one may start later, but a
//! command's retries go on, and a command already posted is not posted
//! again by the next report.
//!
//! Its own task posts an "on" as `POST /sessions/:id/privacy-scene` to
//! the newest rest-api session id a report of this session got. Transient
//! failures are retried after 1, 2, 4, 5, 5 … s until [`POST_FOR`] after
//! the command arrived; a rejection (4xx) is final. Two posts start at
//! least [`SPACING`] apart; the newest command goes next. An "off" posts
//! nothing: it only cancels what is pending (a post in flight finishes). On
//! shutdown nothing waits for it ([`StatsBridge::drain`] does not).

use tokio::sync::watch;
use tokio::time::{Instant, sleep_until};
use tracing::debug;

use super::*;

/// How long after it arrived an "on" is still tried.
pub(crate) const POST_FOR: Duration = Duration::from_secs(30);
/// Retry waits double up to this.
const RETRY_CAP: Duration = Duration::from_secs(5);
/// The least time between the starts of two posts of one session.
pub(crate) const SPACING: Duration = Duration::from_secs(1);

/// The newest command: the scene (`None`: off) and when it arrived.
type Cmd = Option<(Option<[u8; 16]>, Instant)>;

/// The rest-api session id of the newest authorized report.
pub(crate) type PrivacyIds = Arc<watch::Sender<Option<String>>>;

/// One live session's privacy commands to rest-api (module docs). Dropping
/// it lets what is pending run its course.
pub(crate) struct PrivacyPoster {
    cmd: watch::Sender<Cmd>,
    ids: PrivacyIds,
}

impl std::fmt::Debug for PrivacyPoster {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PrivacyPoster").finish_non_exhaustive()
    }
}

impl PrivacyPoster {
    /// Spawns the poster's task: needs a tokio runtime.
    pub(super) fn spawn(ctx: Arc<Ctx>) -> Self {
        let (cmd, cmd_rx) = watch::channel(None);
        let (ids, ids_rx) = watch::channel(None);
        tokio::spawn(run(ctx, cmd_rx, ids_rx));
        Self {
            cmd,
            ids: Arc::new(ids),
        }
    }

    /// A new command replaces the older one; `None` = off (also a cancel).
    /// Never blocks.
    pub(crate) fn set(&self, scene: Option<[u8; 16]>) {
        self.cmd.send_replace(Some((scene, Instant::now())));
    }

    /// For [`StatsBridge::start`]: where its report puts the session id.
    pub(crate) fn ids(&self) -> PrivacyIds {
        self.ids.clone()
    }
}

async fn run(
    ctx: Arc<Ctx>,
    mut cmds: watch::Receiver<Cmd>,
    mut ids: watch::Receiver<Option<String>>,
) {
    // The scene to post and when to give up on it.
    let mut pending: Option<([u8; 16], Instant)> = None;
    let mut last_start: Option<Instant> = None;
    let mut retry_at: Option<Instant> = None;
    let mut wait = RETRY_FIRST;
    let (mut cmds_open, mut ids_open) = (true, true);
    loop {
        if !cmds_open && pending.is_none() {
            return;
        }
        let not_before = last_start.map(|t| t + SPACING).max(retry_at);
        let has_id = ids.borrow().is_some();
        let wake = pending.map(|(_, until)| match not_before {
            Some(t) if has_id => t.min(until),
            None if has_id => Instant::now(),
            _ => until,
        });
        tokio::select! {
            // A newer command first, also over a due post.
            biased;
            r = cmds.changed(), if cmds_open => {
                match r {
                    Ok(()) => {
                        if let Some((scene, at)) = *cmds.borrow_and_update() {
                            if scene.is_none() && pending.is_some() {
                                debug!("privacy scene cancelled before rest-api had it (off)");
                            }
                            pending = scene.map(|s| (s, at + POST_FOR));
                            retry_at = None;
                            wait = RETRY_FIRST;
                        }
                    }
                    Err(_) => cmds_open = false,
                }
                continue;
            }
            r = ids.changed(), if ids_open => {
                ids_open = r.is_ok();
                continue;
            }
            () = sleep_until(wake.unwrap_or_else(Instant::now)), if wake.is_some() => {}
            else => return,
        }
        let Some((scene, until)) = pending else {
            continue;
        };
        let now = Instant::now();
        if now >= until {
            inc(&ctx.stats.privacy_failed);
            warn!("privacy scene not delivered to rest-api within 30 s; given up");
            pending = None;
            continue;
        }
        let id = ids.borrow().clone();
        let Some(id) = id.filter(|_| not_before.is_none_or(|t| now >= t)) else {
            continue;
        };
        last_start = Some(now);
        info!(ingest_session = %id, "privacy scene: posting to rest-api");
        match ctx.client.post_privacy_scene(&id, &scene).await {
            Ok(()) => {
                inc(&ctx.stats.privacy_sent);
                ctx.health.ok(&ctx.stats);
                info!(ingest_session = %id, "privacy scene posted to rest-api");
                pending = None;
            }
            Err(e) if e.is_transient() => {
                ctx.health.trouble("privacy scene", Some(&e));
                retry_at = Some(Instant::now() + wait);
                wait = (wait * 2).min(RETRY_CAP);
            }
            Err(e) => {
                inc(&ctx.stats.privacy_failed);
                warn!(
                    ingest_session = %id,
                    error = %error_chain(&e),
                    "rest-api refused the privacy scene; not retried"
                );
                pending = None;
            }
        }
    }
}
