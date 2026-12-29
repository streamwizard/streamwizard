// The service keys of the local stack (infra/dev-stack/up.sh).
//
//   bun packages/service-token/scripts/dev-stack-keys.ts <secrets-dir>
//
// The workflow engine, the auto switcher and the Discord bot get a key of their own
// here: the engine runs on the Twitch bot's settings, the switcher needs nothing
// else from its own, and the bot's have no key yet.
// The keys are made once and kept between starts.
//
// Then every service that checks tokens gets one and the same list: the public
// half of every key in use. The lists in Infisical can miss an app that started
// calling another one since. What a key may do doesn't come from the list but from
// SERVICE_POLICY, so a longer list allows nothing extra.
//
// Written into <secrets-dir>, for the compose file to load after the ones from Infisical:
//   workflow_engine.env, switcher.env, discord_bot_signing.env    WS_SERVICE_SIGNING_JWK
//   ws_server_keys.env, rest_api_keys.env, discord_bot_keys.env   the list
// Local only: these keys never leave this PC and are not in Infisical.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, type JWK } from "jose";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: bun dev-stack-keys.ts <secrets-dir>");
  process.exit(1);
}

type ServiceJwk = JWK & { kid: string; svc: string };

const LOCAL_SIGNERS = [
  { svc: "workflow-engine", envFile: "workflow_engine.env" },
  { svc: "obs-auto-switcher", envFile: "switcher.env" },
  { svc: "discord-bot", envFile: "discord_bot_signing.env" },
];
const APP_SIGNERS = ["dev_rest_api", "dev_web_streamwizard", "dev_web_admin", "dev_web_overlay", "dev_streamwizard_bot"];
const KEY_LISTS = [
  { name: "WS_SERVICE_JWKS", envFile: "ws_server_keys.env" },
  { name: "REST_API_SERVICE_JWKS", envFile: "rest_api_keys.env" },
  { name: "DISCORD_BOT_SERVICE_JWKS", envFile: "discord_bot_keys.env" },
];

const write = (file: string, text: string) => writeFileSync(join(dir, file), text, { mode: 0o600 });

async function localKey(svc: string): Promise<ServiceJwk> {
  const file = `${svc}.signing.jwk`;
  if (!existsSync(join(dir!, file))) {
    const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
    const kid = await calculateJwkThumbprint(await exportJWK(publicKey));
    write(file, JSON.stringify({ ...(await exportJWK(privateKey)), kid, alg: "EdDSA", svc }));
  }
  return JSON.parse(readFileSync(join(dir!, file), "utf8")) as ServiceJwk;
}

/** The signing key in an env file that up.sh wrote, or null when that app has none. */
function appKey(config: string): ServiceJwk | null {
  const line = readFileSync(join(dir!, `${config}.env`), "utf8")
    .split("\n")
    .find((l) => l.startsWith("WS_SERVICE_SIGNING_JWK="));
  const raw = line?.slice("WS_SERVICE_SIGNING_JWK=".length).replace(/^"(.*)"$/, "$1").replace(/\\"/g, '"');
  return raw ? (JSON.parse(raw) as ServiceJwk) : null;
}

const publicKeys = new Map<string, object>();
async function trust(key: ServiceJwk) {
  await importJWK(key, "EdDSA"); // fails loudly on a damaged key
  const { d: _private, ...publicJwk } = key;
  publicKeys.set(key.kid, { ...publicJwk, use: "sig" });
}

for (const { svc, envFile } of LOCAL_SIGNERS) {
  const key = await localKey(svc);
  await trust(key);
  write(envFile, `WS_SERVICE_SIGNING_JWK=${JSON.stringify(key)}\n`);
}
for (const config of APP_SIGNERS) {
  const key = appKey(config);
  if (key) await trust(key);
  else console.warn(`[dev-stack] ${config} has no WS_SERVICE_SIGNING_JWK, so that app can't call the others`);
}

const list = JSON.stringify({ keys: [...publicKeys.values()] });
for (const { name, envFile } of KEY_LISTS) write(envFile, `${name}=${list}\n`);
