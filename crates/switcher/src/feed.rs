//! Frames of ws-server's `role=consumer` socket (§17.3), parsed into
//! engine inputs. Only what the engine needs is read; a frame that does not
//! parse is an error (counted and skipped by the caller), a frame of a type
//! the switcher does not use is `None`. A frame's data goes to its own
//! `userId` only, and only when that is a UUID.

mod record;
pub use record::record;

use serde::Deserialize;
use serde_json::Value;
use switcher_core::{EndReason, Input, Sample, SceneRef};

/// The event types the socket subscribes to.
pub const TYPES: [&str; 6] = [
    "streamwizard.ingest_stats",
    "streamwizard.ingest_stats_now",
    "streamwizard.ingest_session_ended",
    "streamwizard.auto_switcher_config",
    "streamwizard.obs_scene_changed",
    "streamwizard.obs_instance_lifecycle",
];

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// With `at` (epoch ms) when the frame says when it happened: OBS scene
    /// and lifecycle events, which the node may deliver late or twice.
    Input(Input, Option<i64>),
    /// `auto_switcher_config`: reload this user's config.
    Reload,
}

#[derive(Deserialize)]
struct Envelope {
    #[serde(rename = "userId")]
    user_id: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    payload: Value,
}

#[derive(Deserialize)]
struct Ended {
    session_id: String,
    reason: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SceneChanged {
    scene_uuid: String,
    scene_name: String,
    at: Option<String>,
}

#[derive(Deserialize)]
struct Lifecycle {
    action: String,
    at: Option<String>,
}

/// An ISO time as epoch ms; unreadable reads as absent.
pub fn epoch_ms(iso: Option<&str>) -> Option<i64> {
    let t =
        time::OffsetDateTime::parse(iso?, &time::format_description::well_known::Rfc3339).ok()?;
    Some((t.unix_timestamp_nanos() / 1_000_000) as i64)
}

/// `Ok(None)`: a valid frame the switcher does not use. `Err`: a short
/// reason, never the frame.
pub fn parse(raw: &str) -> Result<Option<(String, Event)>, &'static str> {
    let env: Envelope = serde_json::from_str(raw).map_err(|_| "envelope")?;
    let user = uuid::Uuid::try_parse(&env.user_id)
        .map_err(|_| "user_id")?
        .hyphenated()
        .to_string();
    let p = env.payload;
    let mut at = None;
    let input = match env.kind.as_str() {
        "streamwizard.ingest_stats" => Input::Sample(Box::new(
            Sample::deserialize(p).map_err(|_| "ingest_stats")?,
        )),
        "streamwizard.ingest_stats_now" => Input::SampleNow(Box::new(
            Sample::deserialize(p).map_err(|_| "ingest_stats_now")?,
        )),
        "streamwizard.ingest_session_ended" => {
            let e = Ended::deserialize(p).map_err(|_| "ingest_session_ended")?;
            Input::SessionEnded {
                session_id: e.session_id,
                reason: e.reason.as_deref().and_then(EndReason::parse),
            }
        }
        "streamwizard.auto_switcher_config" => return Ok(Some((user, Event::Reload))),
        "streamwizard.obs_scene_changed" => {
            let s = SceneChanged::deserialize(p).map_err(|_| "obs_scene_changed")?;
            if s.scene_uuid.is_empty() {
                return Err("obs_scene_changed");
            }
            at = epoch_ms(s.at.as_deref());
            Input::SceneChanged(SceneRef {
                uuid: s.scene_uuid,
                name: s.scene_name,
            })
        }
        "streamwizard.obs_instance_lifecycle" => {
            let l = Lifecycle::deserialize(p).map_err(|_| "obs_instance_lifecycle")?;
            at = epoch_ms(l.at.as_deref());
            match l.action.as_str() {
                "started" => Input::ObsStarted,
                "stopping" | "stopped" | "error" | "deleted" => Input::ObsStopped,
                _ => return Ok(None),
            }
        }
        _ => return Ok(None),
    };
    Ok(Some((user, Event::Input(input, at))))
}

#[cfg(test)]
mod tests {
    use super::*;

    const U: &str = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

    fn frame(kind: &str, payload: &str) -> String {
        format!(r#"{{"userId":"{U}","type":"{kind}","payload":{payload},"ts":1}}"#)
    }

    #[test]
    fn bad_frames_are_errors_unknown_types_are_none() {
        assert_eq!(parse("not json"), Err("envelope"));
        assert_eq!(
            parse(r#"{"userId":"../x","type":"streamwizard.ingest_stats","payload":{}}"#),
            Err("user_id")
        );
        assert_eq!(
            parse(&frame("streamwizard.ingest_stats", "{}")),
            Err("ingest_stats")
        );
        assert_eq!(parse(&frame("channel.follow", "{}")), Ok(None));
        assert_eq!(
            parse(&frame(
                "streamwizard.obs_instance_lifecycle",
                r#"{"action":"starting"}"#
            )),
            Ok(None)
        );
    }

    #[test]
    fn an_unknown_end_reason_reads_as_absent() {
        let f = frame(
            "streamwizard.ingest_session_ended",
            r#"{"session_id":"s","reason":"revoked"}"#,
        );
        assert_eq!(
            parse(&f).unwrap().unwrap().1,
            Event::Input(
                Input::SessionEnded {
                    session_id: "s".into(),
                    reason: None
                },
                None
            )
        );
    }

    #[test]
    fn scene_events_carry_their_time() {
        let f = frame(
            "streamwizard.obs_scene_changed",
            r#"{"instanceId":"i","sceneName":"Live","sceneUuid":"x","at":"2026-12-15T12:00:00.250Z"}"#,
        );
        let Event::Input(_, at) = parse(&f).unwrap().unwrap().1 else {
            panic!()
        };
        assert_eq!(at, Some(1_797_336_000_250));
        assert_eq!(epoch_ms(Some("2026-12-15T13:00:00.250+01:00")), at);
        assert_eq!(epoch_ms(Some("yesterday")), None);
    }
}
