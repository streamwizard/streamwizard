import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { isNodeTokenSigner, NODE_TOKEN_SIGNERS } from "../src/policy";

// Generates one Ed25519 key pair for node tokens, for one signer in one
// environment (dev, staging, prod), never once per node:
//
//   bun packages/node-token/scripts/generate-key.ts <signer> <out-dir>
//
// Writes two files and prints neither. Both name the signer in `svc`:
//   <signer>.signing.jwk  -> that app's own NODE_TOKEN_SIGNING_JWK (secret)
//   <signer>.public.jwks  -> its entry for the "keys" array in rest-api's
//                            NODE_TOKEN_PUBLIC_JWKS (not secret)
//
// Which value goes where, and in what order: README.md. Upload the secret
// straight from the file, then delete the out dir.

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
const signingPath = join(outDir, `${signer}.signing.jwk`);
writeFileSync(signingPath, JSON.stringify(signing), { mode: 0o600 });
chmodSync(signingPath, 0o600);
writeFileSync(join(outDir, `${signer}.public.jwks`), JSON.stringify(jwks));

console.log(`${signer}: kid ${kid}, wrote ${signer}.signing.jwk and ${signer}.public.jwks to ${outDir}`);
