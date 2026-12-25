//! rest-api's `/internal/auto-switcher/*` (§17.2). Every request goes
//! through [`Rest::call`], which signs a fresh `auto-switcher` token and,
//! in dry run, refuses everything that is not a read: GETs, and OBS command
//! batches made only of `Get*` requests, and decision log entries (they
//! change nothing a user sees: §17.12). That is the one place dry run is
//! enforced; nothing that changes OBS, the event log, chat or a hold can
//! leave a dry-run service, whatever the caller does.

use std::sync::Arc;
use std::time::Duration;

use reqwest::{Method, StatusCode, Url};
use serde_json::{Value, json};
use tracing::warn;

use crate::configs::OutageWire;
use crate::token::{Scope, Signer};

/// Above rest-api's own bound (about 8 s), so it answered or gave up first.
pub const TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum RestError {
    /// Dry run: a request that is not a read. Nothing was sent.
    #[error("refused in dry run")]
    DryRun,
    /// Not sent: no connection, or no token.
    #[error("rest-api unreachable")]
    Unreachable,
    /// Sent, no usable answer (timeout, connection lost): it may have run.
    #[error("no answer from rest-api")]
    NoAnswer,
    /// An answer other than 2xx, with its `error` field.
    #[error("rest-api answered {0}")]
    Status(u16, Option<String>),
    #[error("rest-api's answer is not the contract")]
    Body,
}

impl RestError {
    /// Refused for good: a 4xx other than 401, 408 and 429.
    pub fn is_final(&self) -> bool {
        matches!(self, Self::Status(c, _) if (400..500).contains(c) && ![401, 408, 429].contains(c))
    }
}

#[derive(Debug, Clone)]
pub struct Rest {
    http: reqwest::Client,
    base: Url,
    signer: Arc<Signer>,
    dry_run: bool,
}

impl Rest {
    pub fn new(base: Url, signer: Arc<Signer>, dry_run: bool, timeout: Duration) -> Self {
        let http = reqwest::Client::builder()
            .timeout(timeout)
            .build()
            .expect("reqwest client with defaults");
        Self {
            http,
            base,
            signer,
            dry_run,
        }
    }

    /// The one way out. `path` is below `/internal/auto-switcher/`.
    pub async fn call(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<(StatusCode, Value), RestError> {
        if self.dry_run && !is_read(&method, path, body) && !is_decision(&method, path) {
            warn!(path, "dry run: refused a request that is not a read");
            return Err(RestError::DryRun);
        }
        let url = self
            .base
            .join(&format!("internal/auto-switcher/{path}"))
            .map_err(|_| RestError::Unreachable)?;
        let token = self
            .signer
            .token(Scope::AutoSwitcher)
            .await
            .map_err(|_| RestError::Unreachable)?;
        let mut req = self.http.request(method, url).bearer_auth(token.as_str());
        if let Some(b) = body {
            req = req.json(b);
        }
        let res = req.send().await.map_err(|e| {
            if e.is_connect() {
                RestError::Unreachable
            } else {
                RestError::NoAnswer
            }
        })?;
        let status = res.status();
        let text = res.text().await.map_err(|_| RestError::NoAnswer)?;
        let json: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        if !status.is_success() {
            let err = json.get("error").and_then(Value::as_str).map(str::to_owned);
            return Err(RestError::Status(status.as_u16(), err));
        }
        Ok((status, json))
    }

    /// Every enabled config, as raw JSON (each one is parsed on its own).
    pub async fn configs(&self) -> Result<Vec<Value>, RestError> {
        let (_, v) = self.call(Method::GET, "configs", None).await?;
        match v.get("configs") {
            Some(Value::Array(a)) => Ok(a.clone()),
            _ => Err(RestError::Body),
        }
    }

    /// One user's config; `None`: the switcher is off for them (404).
    pub async fn config(&self, user: &str) -> Result<Option<Value>, RestError> {
        match self
            .call(Method::GET, &format!("configs/{user}"), None)
            .await
        {
            Ok((_, v)) => Ok(Some(v)),
            Err(RestError::Status(404, Some(e))) if e == "not_found" => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// An OBS command batch; the node's results, one per command.
    pub async fn obs(&self, user: &str, commands: Value) -> Result<Vec<Value>, RestError> {
        let body = json!({ "commands": commands });
        let path = format!("users/{user}/obs-command");
        let (_, v) = self.call(Method::POST, &path, Some(&body)).await?;
        match v.get("results") {
            Some(Value::Array(a)) if Some(a.len()) == body["commands"].as_array().map(Vec::len) => {
                Ok(a.clone())
            }
            _ => Err(RestError::Body),
        }
    }

    pub async fn transition(&self, user: &str, body: &Value) -> Result<(), RestError> {
        let path = format!("users/{user}/transitions");
        self.call(Method::POST, &path, Some(body)).await.map(drop)
    }

    /// One entry of the decision log (§17.12); best effort, never retried.
    pub async fn decision(&self, user: &str, body: &Value) -> Result<(), RestError> {
        let path = format!("users/{user}/decisions");
        self.call(Method::POST, &path, Some(body)).await.map(drop)
    }

    /// Keeps the user's outage for the next run; `None`: there is none.
    pub async fn outage(&self, user: &str, outage: Option<&OutageWire>) -> Result<(), RestError> {
        let path = format!("users/{user}/outage");
        let body = json!({ "outage": outage });
        self.call(Method::PUT, &path, Some(&body)).await.map(drop)
    }

    pub async fn hold_clear(&self, user: &str) -> Result<(), RestError> {
        let path = format!("users/{user}/hold/clear");
        self.call(Method::POST, &path, None).await.map(drop)
    }
}

/// A decision log entry: allowed in dry run, where it says what the
/// service would have done.
fn is_decision(method: &Method, path: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    *method == Method::POST
        && matches!(parts[..], ["users", u, "decisions"] if u.len() == 36 && uuid::Uuid::try_parse(u).is_ok())
}

/// A request that changes nothing: a GET, or an OBS command batch whose
/// every request is a `Get*`.
fn is_read(method: &Method, path: &str, body: Option<&Value>) -> bool {
    if *method == Method::GET {
        return true;
    }
    let Some(cmds) = body
        .and_then(|b| b.get("commands"))
        .and_then(Value::as_array)
    else {
        return false;
    };
    path.ends_with("/obs-command")
        && !cmds.is_empty()
        && cmds.iter().all(|c| {
            c.get("request")
                .and_then(Value::as_str)
                .is_some_and(|r| r.starts_with("Get"))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RFC 8032 test 1: a public throwaway key pair, never a real one.
    const JWK: &str = r#"{"kty":"OKP","crv":"Ed25519","d":"nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A","x":"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo","kid":"k","svc":"obs-auto-switcher"}"#;

    #[tokio::test]
    async fn a_dry_run_client_sends_nothing_that_changes() {
        let mock = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::any())
            .respond_with(
                wiremock::ResponseTemplate::new(200)
                    .set_body_json(json!({"results": [{"ok": true}]})),
            )
            .mount(&mock)
            .await;
        let signer = Arc::new(Signer::from_jwk(JWK).unwrap());
        let rest = Rest::new(mock.uri().parse().unwrap(), signer, true, TIMEOUT);
        let u = "00000000-0000-4000-8000-000000000001";
        for cmd in [
            "SetCurrentProgramScene",
            "SetSceneItemEnabled",
            "StopStream",
        ] {
            let r = rest
                .obs(
                    u,
                    json!([{"request": "GetCurrentProgramScene"}, {"request": cmd}]),
                )
                .await;
            assert_eq!(r, Err(RestError::DryRun), "{cmd}");
        }
        assert_eq!(rest.transition(u, &json!({})).await, Err(RestError::DryRun));
        assert_eq!(rest.hold_clear(u).await, Err(RestError::DryRun));
        assert_eq!(rest.outage(u, None).await, Err(RestError::DryRun));
        assert!(mock.received_requests().await.unwrap().is_empty());
        // The decision log is what a dry run is for.
        assert!(rest.decision(u, &json!({})).await.is_ok());
        assert_eq!(mock.received_requests().await.unwrap().len(), 1);
        // Reads still go out.
        assert!(
            rest.obs(u, json!([{"request": "GetCurrentProgramScene"}]))
                .await
                .is_ok()
        );
        assert_eq!(mock.received_requests().await.unwrap().len(), 2);
    }

    #[test]
    fn only_reads_pass_in_dry_run() {
        let read = json!({"commands": [{"request": "GetCurrentProgramScene"}]});
        let set = json!({"commands": [{"request": "GetCurrentProgramScene"}, {"request": "SetCurrentProgramScene"}]});
        assert!(is_read(&Method::GET, "configs", None));
        assert!(is_read(&Method::POST, "users/u/obs-command", Some(&read)));
        assert!(!is_read(&Method::POST, "users/u/obs-command", Some(&set)));
        assert!(!is_read(&Method::POST, "users/u/transitions", Some(&read)));
        assert!(!is_read(&Method::POST, "users/u/hold/clear", None));
        assert!(!is_read(
            &Method::POST,
            "users/u/obs-command",
            Some(&json!({"commands": []}))
        ));
        assert!(!is_read(&Method::PUT, "configs", None));
    }

    #[test]
    fn only_a_users_decisions_pass_as_the_decision_log() {
        let u = "00000000-0000-4000-8000-000000000001";
        assert!(is_decision(&Method::POST, &format!("users/{u}/decisions")));
        for p in [
            "users/x/decisions".to_owned(),
            format!("users/{u}/hold/decisions"),
            format!("users/{u}/../transitions/decisions"),
            format!("users/{u}/decisions/x"),
            "users/00000000000040008000000000000001/decisions".to_owned(),
        ] {
            assert!(!is_decision(&Method::POST, &p), "{p}");
        }
        assert!(!is_decision(&Method::PUT, &format!("users/{u}/decisions")));
    }
}
