//! OBS commands through rest-api's `obs-command` route, and how their
//! answers map to the engine's [`CmdError`]:
//!
//! - 409 (`obs_not_running`): [`CmdError::ObsNotRunning`].
//! - A per-command `code` 600: [`CmdError::Missing`]; 501 on `StopStream`:
//!   [`CmdError::NotStreaming`].
//! - The outcome may still land: the node's per-command `"timeout"`,
//!   rest-api's `node_timeout` (504) and `node_error` (the node may have
//!   run the batch), and no answer within the client timeout:
//!   [`CmdError::Unknown`], the lost-answer path.
//! - `"scene_guard"`: [`CmdError::SceneGuard`], after the scene OBS named.
//! - An answer that cannot be read (a 200 out of contract): `Unknown` too.
//! - Everything else (502, 503 `node_busy`, refused, ...): unreachable.
//!
//! A scene set carries the node's guard `only_if_scene_in` with the scene
//! the engine believes is on air, when that uuid is a canonical UUID (the
//! node takes nothing else). An old node drops the field.

use std::time::Duration;

use serde_json::{Value, json};
use switcher_core::{CmdError, Input, SceneRef};
use tracing::info;

use crate::rest::{Rest, RestError};

/// Where the warning source is: by uuid first, then by name (as the old
/// service looks it up).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct WarningSource {
    pub uuid: Option<String>,
    pub name: Option<String>,
}

pub fn call_error(e: &RestError) -> CmdError {
    match e {
        RestError::Status(409, _) => CmdError::ObsNotRunning,
        // A 200 that cannot be read may have run as well.
        RestError::Status(504, _) | RestError::NoAnswer | RestError::Body => CmdError::Unknown,
        RestError::Status(_, Some(code)) if code == "node_error" || code == "node_timeout" => {
            CmdError::Unknown
        }
        _ => CmdError::Unreachable,
    }
}

fn result_error(r: &Value) -> CmdError {
    match (
        r.get("code").and_then(Value::as_i64),
        r.get("error").and_then(Value::as_str),
    ) {
        (Some(600), _) => CmdError::Missing,
        (_, Some("timeout")) => CmdError::Unknown,
        (_, Some("scene_guard")) => CmdError::SceneGuard,
        _ => CmdError::Unreachable,
    }
}

/// One command: its result object, or the call's error.
async fn one(rest: &Rest, user: &str, cmd: Value) -> Result<Value, CmdError> {
    first(rest.obs(user, json!([cmd])).await).map_err(|e| call_error(&e))
}

fn first(r: Result<Vec<Value>, RestError>) -> Result<Value, RestError> {
    r.map(|v| v.into_iter().next().unwrap_or(Value::Null))
}

/// A result object that is not `ok` as its error.
fn check(r: Value) -> Result<Value, CmdError> {
    if r.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(r)
    } else {
        Err(result_error(&r))
    }
}

fn scene_of(v: &Value, uuid: &str, name: &str) -> Option<SceneRef> {
    let uuid = v
        .get(uuid)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?;
    let name = v.get(name).and_then(Value::as_str).unwrap_or_default();
    Some(SceneRef {
        uuid: uuid.into(),
        name: name.into(),
    })
}

pub async fn read_scene(rest: &Rest, user: &str) -> Result<SceneRef, CmdError> {
    read_answer(one(rest, user, read_command()).await?)
}

pub fn read_command() -> Value {
    json!({"request": "GetCurrentProgramScene"})
}

/// The scene of a `GetCurrentProgramScene` result.
pub fn read_answer(r: Value) -> Result<SceneRef, CmdError> {
    let r = check(r)?;
    let resp = r.get("response").cloned().unwrap_or(Value::Null);
    // obs-websocket 5.3+ names, then the older ones.
    scene_of(&resp, "sceneUuid", "sceneName")
        .or_else(|| scene_of(&resp, "currentProgramSceneUuid", "currentProgramSceneName"))
        .ok_or(CmdError::Unreachable)
}

/// The inputs answering a scene set; `on_air` is the guard.
pub async fn set_scene(
    rest: &Rest,
    user: &str,
    id: u64,
    scene: &SceneRef,
    on_air: Option<&SceneRef>,
) -> Vec<Input> {
    let r = first(rest.obs(user, json!([set_command(scene, on_air)])).await);
    if !matches!(&r, Ok(v) if v["ok"] == true) {
        // Raw, because CmdError folds most causes into Unreachable. Not a
        // warning: a guard refusal only means the user was first.
        info!(user, id, answer = ?r, "scene switch failed");
    }
    set_answer(id, r)
}

/// `SetCurrentProgramScene`, guarded when `on_air` has a canonical UUID.
pub fn set_command(scene: &SceneRef, on_air: Option<&SceneRef>) -> Value {
    let mut cmd = json!({"request": "SetCurrentProgramScene", "params": {"sceneUuid": scene.uuid}});
    if let Some(a) = on_air.filter(|a| canonical_uuid(&a.uuid)) {
        cmd["only_if_scene_in"] = json!([a.uuid]);
    }
    cmd
}

/// Builds the inputs of a scene set from the batch answer (exposed for
/// the contract fixtures).
pub fn set_answer(id: u64, answer: Result<Value, RestError>) -> Vec<Input> {
    let r = match answer {
        Err(e) => {
            return vec![Input::CommandDone {
                id,
                result: Err(call_error(&e)),
            }];
        }
        Ok(r) => r,
    };
    if r.get("ok").and_then(Value::as_bool) == Some(true) {
        return vec![Input::CommandDone { id, result: Ok(()) }];
    }
    let e = result_error(&r);
    let mut out = Vec::new();
    if e == CmdError::SceneGuard
        && let Some(s) = r
            .get("current_scene")
            .and_then(|c| scene_of(c, "uuid", "name"))
    {
        out.push(Input::SceneChanged(s));
    }
    out.push(Input::CommandDone { id, result: Err(e) });
    out
}

/// One deadline for both warning calls (lookup, then show or hide), under
/// the engine's 15 s, so an old "show" can never land after the engine
/// gave up on it. The second call goes out only with `min_second` left.
#[derive(Debug, Clone, Copy)]
pub struct WarningBudget {
    pub total: Duration,
    pub min_second: Duration,
}

impl Default for WarningBudget {
    fn default() -> Self {
        Self {
            total: Duration::from_secs(12),
            min_second: Duration::from_secs(8),
        }
    }
}

pub async fn set_warning(
    rest: &Rest,
    user: &str,
    scene: &SceneRef,
    visible: bool,
    source: &WarningSource,
    budget: WarningBudget,
) -> Result<(), CmdError> {
    let start = tokio::time::Instant::now();
    let list = tokio::time::timeout(budget.total, one(rest, user, items_command(scene)))
        .await
        .map_err(|_| CmdError::Unknown)??;
    let item = item_id(&check(list)?, source).ok_or(CmdError::Missing)?;
    let left = budget.total.saturating_sub(start.elapsed());
    if left < budget.min_second {
        return Err(CmdError::Unknown);
    }
    let set = one(rest, user, item_command(scene, item, visible));
    let r = tokio::time::timeout(left, set)
        .await
        .map_err(|_| CmdError::Unknown)??;
    check(r).map(drop)
}

pub fn items_command(scene: &SceneRef) -> Value {
    json!({"request": "GetSceneItemList", "params": {"sceneUuid": scene.uuid}})
}

pub fn item_command(scene: &SceneRef, item: i64, visible: bool) -> Value {
    json!({"request": "SetSceneItemEnabled", "params": {
        "sceneUuid": scene.uuid, "sceneItemId": item, "sceneItemEnabled": visible,
    }})
}

/// The warning source's item id in a `GetSceneItemList` result.
pub fn item_id(result: &Value, source: &WarningSource) -> Option<i64> {
    let items = result.pointer("/response/sceneItems")?.as_array()?;
    let by = |field: &str, want: &Option<String>| {
        let want = want.as_deref()?;
        items
            .iter()
            .find(|i| i.get(field).and_then(Value::as_str) == Some(want))
            .and_then(|i| i.get("sceneItemId")?.as_i64())
    };
    by("sourceUuid", &source.uuid).or_else(|| by("sourceName", &source.name))
}

pub async fn stop_stream(rest: &Rest, user: &str) -> Result<(), CmdError> {
    stop_answer(one(rest, user, stop_command()).await?)
}

pub fn stop_command() -> Value {
    json!({"request": "StopStream"})
}

/// 501 (output not running) is "not streaming".
pub fn stop_answer(r: Value) -> Result<(), CmdError> {
    if r.get("code").and_then(Value::as_i64) == Some(501) {
        return Err(CmdError::NotStreaming);
    }
    check(r).map(drop)
}

/// The node's guard rule (obs-instance-manager `UUID_RE`, rest-api's
/// schema): lower-case 8-4-4-4-12 hex, no version or variant check.
pub fn canonical_uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_digit() || (b'a'..=b'f').contains(&b),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_guard_takes_the_nodes_uuids_only() {
        assert!(canonical_uuid("abcdef01-2345-0789-0bcd-ef0123456789"));
        assert!(!canonical_uuid("ABCDEF01-2345-0789-0bcd-ef0123456789"));
        assert!(!canonical_uuid("abcdef0123450789-0bcd-ef0123456789xx"));
        assert!(!canonical_uuid("{abcdef01-2345-0789-0bcd-ef01234567}"));
    }

    #[test]
    fn an_unreadable_answer_may_have_run() {
        assert_eq!(call_error(&RestError::Body), CmdError::Unknown);
        assert_eq!(
            set_answer(3, Err(RestError::Body)),
            vec![Input::CommandDone {
                id: 3,
                result: Err(CmdError::Unknown)
            }]
        );
    }
}
