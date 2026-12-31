//! Tokens the Rust code signs pass `@repo/service-token`'s own verifier
//! (the one ws-server and rest-api run), for the scopes `consumer`, `bot`
//! and `auto-switcher`, and a token of one scope fails as another. The same
//! for the environment: a staging token passes on staging only.
//!
//! Needs `bun` and this repository's `node_modules` (`bun install`). Without
//! them the test says so and passes; `SWL_TEST_REQUIRE_BUN=1` makes it fail
//! instead, as the contract job of `rust-check.yml` does.
//! `STREAMWIZARD_REPO=<path>` checks against another checkout.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::json;
use switcher::token::{Scope, Signer};

/// RFC 8032 test 1: a public throwaway key pair, never a real one.
const JWK: &str = r#"{"kty":"OKP","crv":"Ed25519","d":"nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A","x":"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo","kid":"test-kid","svc":"obs-auto-switcher"}"#;
const PUBLIC: &str = r#"{"kty":"OKP","crv":"Ed25519","x":"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo","kid":"test-kid","svc":"obs-auto-switcher"}"#;

const SCRIPT: &str = r#"
const { createServiceTokenVerifier } = await import(process.env.SW_INDEX);
const keys = { keys: [JSON.parse(process.env.SW_PUBLIC)] };
const wsServer = createServiceTokenVerifier(keys, "ws-server");
const restApi = createServiceTokenVerifier(keys, "rest-api");
delete process.env.APP_ENV;
process.env.NODE_ENV = "staging";
for (const [scope, token] of JSON.parse(process.env.SW_TOKENS)) {
  const verify = scope === "auto-switcher" ? restApi : wsServer;
  const r = await verify(token, scope);
  if (r.service !== "obs-auto-switcher") throw new Error(`${scope}: service ${r.service}`);
  const other = scope === "bot" ? "consumer" : "bot";
  if (await wsServer(token, other).then(() => true, () => false)) throw new Error(`${scope} passed as ${other}`);
  process.env.NODE_ENV = "production";
  if (await verify(token, scope).then(() => true, () => false)) throw new Error(`${scope} of staging passed in production`);
  process.env.NODE_ENV = "staging";
}
console.log("VERIFIED");
"#;

fn repo() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("STREAMWIZARD_REPO") {
        return Some(PathBuf::from(p));
    }
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .find(|p| p.join("packages/service-token/src/index.ts").is_file())
        .map(Path::to_path_buf)
}

/// The test can't run here. Fine on a computer without bun, not in CI.
fn skip(why: &str) {
    if std::env::var("SWL_TEST_REQUIRE_BUN").is_ok_and(|v| v == "1") {
        panic!("not checked: {why}");
    }
    eprintln!("SKIPPED: {why}");
}

#[test]
fn rust_tokens_pass_the_typescript_verifier() {
    let Some(repo) = repo() else {
        return skip("no streamwizard checkout (set STREAMWIZARD_REPO)");
    };
    let index = repo.join("packages/service-token/src/index.ts");
    let modules = repo.join("node_modules");
    if !index.is_file() || !modules.is_dir() {
        return skip(&format!(
            "{} has no service-token or node_modules",
            repo.display()
        ));
    }
    let policy = std::fs::read_to_string(repo.join("packages/service-token/src/policy.ts"));
    if !policy.is_ok_and(|p| p.contains("\"auto-switcher\"")) {
        return skip(&format!(
            "{} has no auto-switcher scope in policy.ts (another branch?)",
            repo.display()
        ));
    }
    let signer = Signer::from_jwk(JWK).unwrap().for_environment("staging");
    let tokens: Vec<_> = [Scope::Consumer, Scope::Bot, Scope::AutoSwitcher]
        .iter()
        .map(|s| json!([s.as_str(), signer.sign(*s).unwrap().as_str()]))
        .collect();
    let child = Command::new("bun")
        .args(["-e", SCRIPT])
        .current_dir(&repo)
        .env("SW_INDEX", &index)
        .env("SW_PUBLIC", PUBLIC)
        .env("SW_TOKENS", json!(tokens).to_string())
        .output();
    let out = match child {
        Ok(o) => o,
        Err(e) => return skip(&format!("bun did not run ({e})")),
    };
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(
        out.status.success() && text.contains("VERIFIED"),
        "the TypeScript verifier refused: {}{}",
        text,
        String::from_utf8_lossy(&out.stderr)
    );
}
