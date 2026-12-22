//! What the service knows about the scene, without comparing two clocks
//! (see the parent's docs), and in dry run which real scene events reach
//! the engine.

use switcher_core::{Input, Kind, SceneRef};
use tracing::info;

use super::Slot;

/// A node event this much older than the newest is not a late delivery but
/// the node's clock stepping back: it is taken, and OBS read.
pub(super) const REORDER_WINDOW_MS: i64 = 30_000;

/// A node scene or lifecycle event, ordered among the node's events by
/// `at` (the node's clock only). `None`: drop it (older, or a repeat).
/// A scene event that names another scene than our own read or command
/// since the last event cannot be ordered against it: OBS is read instead.
pub(super) fn node_event(slot: &mut Slot, input: Input, at: Option<i64>) -> Option<Input> {
    let scene = match &input {
        Input::SceneChanged(s) => Some(s.clone()),
        Input::ObsStarted | Input::ObsStopped => None,
        _ => return Some(input),
    };
    let mut jumped = false;
    if let Some(at) = at {
        if let Some((last, last_scene)) = &slot.last_event {
            let older = at < *last && at >= last - REORDER_WINDOW_MS;
            let repeat = at == *last && *last_scene == scene;
            if older || repeat {
                return None;
            }
            jumped = at < last - REORDER_WINDOW_MS;
        }
        slot.last_event = Some((at, scene.clone()));
    }
    let ours_newer = std::mem::take(&mut slot.ours_newer);
    match input {
        Input::SceneChanged(s) => {
            let ambiguous = jumped || (ours_newer && slot.ours.as_ref() != Some(&s));
            Some(if ambiguous {
                Input::ReadObs
            } else {
                Input::SceneChanged(s)
            })
        }
        other => {
            slot.ours = None;
            Some(other)
        }
    }
}

/// Our own knowledge of the scene: a read, a landed set, a guard refusal.
fn ours(slot: &mut Slot, scene: &SceneRef) {
    slot.ours = Some(scene.clone());
    slot.ours_newer = true;
}

/// An effect's answer before the engine sees it: our own knowledge noted,
/// and in dry run the engine's own scene instead of the real one.
pub(super) fn answer(slot: &mut Slot, input: Input, dry_run: bool) -> Input {
    match input {
        Input::SceneRead {
            id,
            result: Ok(real),
        } => {
            if !dry_run {
                ours(slot, &real);
                return Input::SceneRead {
                    id,
                    result: Ok(real),
                };
            }
            // Not `ours`: a read is answered with the engine's own scene, so
            // it could not show the user's move that an event reports.
            slot.real = Some(real.clone());
            let virt = slot.virt.get_or_insert(real).clone();
            Input::SceneRead {
                id,
                result: Ok(virt),
            }
        }
        Input::CommandDone { id, result: Ok(()) } => {
            // Dry run's sets are answered without OBS, not here.
            if let Some((_, _, scene)) = slot.pending_set.clone().filter(|p| p.0 == id) {
                ours(slot, &scene);
            }
            Input::CommandDone { id, result: Ok(()) }
        }
        Input::SceneChanged(s) => {
            ours(slot, &s);
            Input::SceneChanged(s)
        }
        other => other,
    }
}

/// Dry run: may a real scene event reach the engine? The engine keeps its
/// own idea of the scene; the old switcher's switches (between managed
/// scenes) do not reach it, the user's moves to or from a scene the
/// switcher does not manage do, and OBS starting or stopping resets it.
pub(super) fn dry_feed(user: &str, slot: &mut Slot, input: &Input) -> bool {
    match input {
        Input::ObsStarted | Input::ObsStopped => {
            slot.virt = None;
            slot.real = None;
            true
        }
        Input::SceneChanged(s) => {
            let managed = |x: &SceneRef| {
                slot.cfg
                    .as_ref()
                    .is_some_and(|c| c.core.kind(&x.uuid) != Kind::Other)
            };
            let prev = slot.real.replace(s.clone());
            let pass =
                slot.virt.is_none() || !managed(s) || prev.as_ref().is_some_and(|p| !managed(p));
            if pass {
                slot.virt = Some(s.clone());
            } else {
                info!(user, real = %s.name, ours = %slot.virt.as_ref().map_or("", |v| v.name.as_str()),
                    "dry run: OBS moved between managed scenes (the old switcher); the engine keeps its own scene");
            }
            pass
        }
        _ => true,
    }
}
