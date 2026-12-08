import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { isNodeTokenSigner, NODE_TOKEN_SIGNERS } from "../src/policy";

// Generates one Ed25519 key pair for node tokens, for one signer. Run once
// per signer (web-admin, web-streamwizard, rest-api) per environment (dev,
// staging, prod), never once per node:
//
//   bun packages/node-token/scripts/generate-key.ts <signer> <out-dir>
//
// Writes two files and prints neither, both carrying the signer in `svc`:
//   signing.jwk  -> that signer's NODE_TOKEN_SIGNING_JWK  (secret)
//   public.jwks  -> its key for NODE_TOKEN_PUBLIC_JWKS (rest-api; not secret)
//
// NODE_TOKEN_PUBLIC_JWKS holds all three signers' public keys in one "keys"
// array; verifiers accept from each key only what its signer may sign
// (src/policy.ts). Upload straight from the file, e.g.
//   doppler secrets set NODE_TOKEN_SIGNING_JWK -p <project> -c <config> < signing.jwk
// then delete the out dir.
//
// Rollout from the old shared key, in this order (the new rest-api refuses
// any key without svc at boot, so it ships last):
//   a. while the OLD rest-api still runs (its schema passes svc through), put
//      the three new public keys (with svc) next to the old key in
//      NODE_TOKEN_PUBLIC_JWKS,
//   b. switch each app's NODE_TOKEN_SIGNING_JWK to its own key and redeploy it,
//   c. drop the old key from NODE_TOKEN_PUBLIC_JWKS and deploy the new
//      rest-api, web apps and nodes together.
// Later rotations of one signer: add its new public key (with svc), deploy
// rest-api, switch that signer's NODE_TOKEN_SIGNING_JWK, drop the old key.

const [signer, outDir] = process.argv.slice(2);
if (!isNodeTokenSigner(signer) || !outDir) {
  console.error(`usage: bun scripts/generate-key.ts <${NODE_TOKEN_SIGNERS.join("|")}> <out-dir>`);
  process.exit(1);
}

const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
const publicJwk = await exportJWK(publicKey);
const kid = await calculateJwkThumbprint(publicJwk);

const signing = { ...(await exportJWK(privateKey)), kid, alg: "EdDSA", svc: signer };
const jwks = { keys: [{ ...publicJwk, kid, alg: "EdDSA", use: "sig", svc: signer }] };

mkdirSync(outDir, { recursive: true, mode: 0o700 });
const signingPath = join(outDir, "signing.jwk");
writeFileSync(signingPath, JSON.stringify(signing), { mode: 0o600 });
chmodSync(signingPath, 0o600);
writeFileSync(join(outDir, "public.jwks"), JSON.stringify(jwks));

console.log(`${signer} kid ${kid}: wrote signing.jwk and public.jwks to ${outDir}`);
