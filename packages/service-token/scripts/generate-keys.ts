import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { isServiceName, SERVICE_NAMES } from "../src/policy";

// Generates one Ed25519 key pair per service that signs service tokens, for
// ONE environment:
//
//   bun packages/service-token/scripts/generate-keys.ts <out-dir> [service ...]
//
// With service names, only those get a pair (and public.jwks holds only theirs).
//
// Writes, and prints none of:
//   <service>.signing.jwk -> WS_SERVICE_SIGNING_JWK in that service's config (secret)
//   public.jwks           -> WS_SERVICE_JWKS in ws-server's config, and
//                            REST_API_SERVICE_JWKS / DISCORD_BOT_SERVICE_JWKS
//                            in rest-api's and discord-bot's (not secret; the
//                            receivers only need the keys of their callers)
//
// Upload straight from the files, e.g.
//   doppler secrets set WS_SERVICE_SIGNING_JWK -p <project> -c <config> < rest-api.signing.jwk
// then delete the out dir. To rotate one service, generate a new pair for it,
// add its public key to every receiver's JWKS next to the old one, deploy
// the receivers, switch the service's signing key, then drop the old public
// key.

const outDir = process.argv[2];
const only = process.argv.slice(3);
if (!outDir || only.some((name) => !isServiceName(name))) {
  console.error(`usage: bun scripts/generate-keys.ts <out-dir> [service ...] (services: ${SERVICE_NAMES.join(", ")})`);
  process.exit(1);
}
const services = only.length > 0 ? only : SERVICE_NAMES;

mkdirSync(outDir, { recursive: true, mode: 0o700 });
const publicKeys = [];

for (const svc of services) {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const publicJwk = await exportJWK(publicKey);
  const kid = await calculateJwkThumbprint(publicJwk);

  const signingPath = join(outDir, `${svc}.signing.jwk`);
  writeFileSync(signingPath, JSON.stringify({ ...(await exportJWK(privateKey)), kid, alg: "EdDSA", svc }), {
    mode: 0o600,
  });
  chmodSync(signingPath, 0o600);
  publicKeys.push({ ...publicJwk, kid, alg: "EdDSA", use: "sig", svc });
  console.log(`${svc}: kid ${kid}`);
}

writeFileSync(join(outDir, "public.jwks"), JSON.stringify({ keys: publicKeys }));
console.log(`wrote ${services.length} signing keys and public.jwks to ${outDir}`);
