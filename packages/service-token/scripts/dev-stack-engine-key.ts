// Gives the stack's workflow engine its own ws-server service key, because it
// runs on the bot's Doppler config and the bot's key may not broadcast.
//
//   bun packages/service-token/scripts/dev-stack-engine-key.ts <secrets-dir>
//
// Makes <secrets-dir>/workflow-engine.signing.jwk once (kept between starts),
// then writes two env files the compose file loads after the Doppler ones:
//   workflow_engine.env  WS_SERVICE_SIGNING_JWK for the engine
//   ws_server_keys.env   ws-server's WS_SERVICE_JWKS from dev_ws_server.env plus the engine's public key
// Local only: the key never leaves this PC and is no Doppler value.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, type JWK } from "jose";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: bun dev-stack-engine-key.ts <secrets-dir>");
  process.exit(1);
}

const keyPath = join(dir, "workflow-engine.signing.jwk");
if (!existsSync(keyPath)) {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const kid = await calculateJwkThumbprint(await exportJWK(publicKey));
  writeFileSync(keyPath, JSON.stringify({ ...(await exportJWK(privateKey)), kid, alg: "EdDSA", svc: "workflow-engine" }), { mode: 0o600 });
}
const signing = JSON.parse(readFileSync(keyPath, "utf8")) as JWK & { kid: string };
// Re-derive the public half from the private key: drop "d" and keep the rest.
const { d: _d, ...publicJwk } = signing;
await importJWK(signing, "EdDSA"); // fails loudly on a damaged key file

const wsEnv = readFileSync(join(dir, "dev_ws_server.env"), "utf8");
const line = wsEnv.split("\n").find((l) => l.startsWith("WS_SERVICE_JWKS="));
const raw = line?.slice("WS_SERVICE_JWKS=".length).replace(/^"(.*)"$/, "$1").replace(/\\"/g, '"');
const current = raw ? (JSON.parse(raw) as { keys: { kid: string; svc: string }[] }) : { keys: [] };
const keys = [...current.keys.filter((k) => k.svc !== "workflow-engine"), { ...publicJwk, use: "sig" }];

writeFileSync(join(dir, "workflow_engine.env"), `WS_SERVICE_SIGNING_JWK=${JSON.stringify(signing)}\n`, { mode: 0o600 });
writeFileSync(join(dir, "ws_server_keys.env"), `WS_SERVICE_JWKS=${JSON.stringify({ keys })}\n`, { mode: 0o600 });
console.log(`[dev-stack] workflow engine key ${signing.kid}`);
