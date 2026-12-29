import { randomUUID } from "node:crypto";
import { importJWK, SignJWT, type JWTPayload } from "jose";

// Short-lived tokens our own services use to call each other.
//
// Each service has its own Ed25519 key and signs a 60-second token for the one
// thing it is about to do. The token is addressed to the one service that
// handles that action (its audience, from SCOPE_AUDIENCE). The receiving
// service holds only public keys, knows which service each key belongs to,
// and checks the action against SERVICE_POLICY. A leaked key is limited to
// that service's actions, and no receiver holds a secret at all. The key can also
// stay in Infisical KMS, which then signs for the service (kms.ts). The token also
// names the environment it is for, so staging and production refuse each
// other's.

import { SCOPE_AUDIENCE, type ServiceName, type ServiceScope } from "./policy";
import { kmsSigner, resetKmsSigner, type KmsSigner } from "./kms";
import { parseServiceSigningJwk, SERVICE_SIGNING_JWK_ERROR } from "./signing-jwk";
import { createTokenCache, type TokenCache } from "./token-cache";
import {
  checkRequiredClaim,
  RESERVED_CLAIMS,
  SERVICE_TOKEN_ISSUER,
  SERVICE_TOKEN_TTL_SECONDS,
  tokenEnvironment,
  type ServiceTokenClaims,
} from "./token-format";

export {
  SERVICE_SCOPES,
  SERVICE_POLICY,
  SERVICE_NAMES,
  SERVICE_AUDIENCES,
  SCOPE_AUDIENCE,
  isServiceName,
  serviceMay,
  type ServiceScope,
  type ServiceName,
  type ServiceAudience,
} from "./policy";
export { type ServiceJwk } from "./signing-jwk";
export { createServiceAuth, type ServiceAuth, type ServiceAuthConfig, type ServiceAuthResult } from "./service-auth";
export { SERVICE_TOKEN_ISSUER, type ServiceTokenClaims } from "./token-format";
export { createServiceTokenVerifier, looksLikeJwt, type ServiceTokenVerifier } from "./verify";

// ── Signing (the calling services) ──────────────────────────────────────────

type SigningKey =
  | { service: ServiceName; key: CryptoKey | Uint8Array; kid: string; kms?: undefined }
  | { service: ServiceName; kms: KmsSigner; tokens: TokenCache };
let signingKey: Promise<SigningKey> | null = null;
const NO_KEY = "WS_SERVICE_SIGNING_JWK is not set, and KMS_KEY_ID isn't either";

/**
 * Reads the key once per process: WS_SERVICE_SIGNING_JWK, else the one in
 * Infisical KMS. So an app can have its KMS settings before it changes over,
 * and deleting WS_SERVICE_SIGNING_JWK is the change.
 */
function loadSigningKey(): Promise<SigningKey> {
  if (signingKey) return signingKey;
  signingKey = (async () => {
    const raw = process.env.WS_SERVICE_SIGNING_JWK;
    if (!raw) {
      const kms = kmsSigner();
      if (!kms) throw new Error(NO_KEY);
      return { service: kms.service, kms, tokens: createTokenCache() };
    }
    const jwk = parseServiceSigningJwk(raw);
    if (!jwk) throw new Error(`WS_SERVICE_SIGNING_JWK ${SERVICE_SIGNING_JWK_ERROR}`);
    return { key: await importJWK(jwk, "EdDSA"), kid: jwk.kid, service: jwk.svc };
  })();
  // Don't cache a failure: a fixed env on the next call should just work.
  signingKey.catch(() => {
    signingKey = null;
  });
  return signingKey;
}

/** True when this process has a service signing key. */
export function hasServiceSigningKey(): boolean {
  return Boolean(process.env.KMS_KEY_ID || process.env.WS_SERVICE_SIGNING_JWK);
}

/**
 * Signs a 60-second token for one action. `claims` adds fields such as
 * `{ node }` on an ingest-node token; they can't replace the token's own
 * claims. Throws if this service has no key, a required claim is missing, or
 * the key is in Infisical KMS and Infisical doesn't answer.
 */
export async function signServiceToken(scope: ServiceScope, claims: ServiceTokenClaims = {}): Promise<string> {
  if (!hasServiceSigningKey()) throw new Error(NO_KEY);
  for (const name of Object.keys(claims)) {
    if (RESERVED_CLAIMS.has(name)) throw new Error(`claim ${name} is reserved`);
  }
  checkRequiredClaim(scope, claims);
  const signing = await loadSigningKey();
  if (signing.kms) {
    const { kms, tokens, service } = signing;
    const make = () => kms.signJwt(() => tokenPayload(service, scope, claims));
    if (HANDED_OUT.has(scope)) return make();
    return tokens.get(JSON.stringify([scope, Object.entries(claims).sort()]), make);
  }
  return new SignJWT(tokenPayload(signing.service, scope, claims))
    .setProtectedHeader({ alg: "EdDSA", kid: signing.kid, typ: "JWT" })
    .sign(signing.key);
}

/** Scopes whose token goes to a browser or a node, which each get a fresh one of their own. */
const HANDED_OUT = new Set<ServiceScope>(["monitor", "ingest-node"]);

function tokenPayload(service: ServiceName, scope: ServiceScope, claims: ServiceTokenClaims): JWTPayload {
  const now = Math.floor(Date.now() / 1000);
  return {
    ...claims,
    scope,
    env: tokenEnvironment(),
    iss: SERVICE_TOKEN_ISSUER,
    aud: SCOPE_AUDIENCE[scope],
    sub: service,
    iat: now,
    exp: now + SERVICE_TOKEN_TTL_SECONDS,
    jti: randomUUID(),
  };
}

/**
 * The Authorization header for one service call: a fresh service token when
 * this service has a signing key, else null (those calls are off
 * here). `claims` as in signServiceToken.
 */
export async function serviceAuthHeader(scope: ServiceScope, claims?: ServiceTokenClaims): Promise<string | null> {
  if (hasServiceSigningKey()) return `Bearer ${await signServiceToken(scope, claims)}`;
  return null;
}

/** Test-only: forget the parsed key so a test can swap WS_SERVICE_SIGNING_JWK. */
export function resetSigningKey(): void {
  signingKey = null;
  resetKmsSigner();
}
