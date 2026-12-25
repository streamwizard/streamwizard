import { randomUUID } from "node:crypto";
import { createLocalJWKSet, errors, importJWK, jwtVerify, SignJWT, type JSONWebKeySet, type JWK, type JWTPayload } from "jose";
import { kmsSigner, resetKmsSigner, type KmsSigner } from "@repo/service-token/kms";
import {
  isAdminNodeScope,
  isNodeTokenSigner,
  isUserNodeScope,
  signerMay,
  type NodeTokenRole,
  type NodeTokenScope,
  type NodeTokenSigner,
} from "./policy";

export {
  ADMIN_NODE_SCOPES,
  BROWSER_NODE_SCOPES,
  NODE_TOKEN_SIGNERS,
  USER_NODE_SCOPES,
  type AdminNodeScope,
  type BrowserNodeScope,
  type NodeTokenScope,
  type UserNodeScope,
} from "./policy";

// Short-lived tokens for calls to an OBS node's API (obs-instance-manager).
//
// A node used to receive the caller's own Supabase access token, which works
// against the whole platform for about an hour. A node token instead names
// one node (aud), one action (scope) and, where it applies, one instance
// (iid), and expires after 60 seconds. It is signed with an Ed25519 key only
// our own apps hold; nodes get the public halves through GET /api/obs-nodes/me,
// so a node can check a token but never mint or alter one. One key pair per
// signer (policy.ts) per environment, the same for every node in it -- adding a
// node needs no new env. Setup and rollout: README.md.

export const NODE_TOKEN_ISSUER = "streamwizard-node-token";
export const NODE_TOKEN_TTL_SECONDS = 60;

export interface NodeTokenInput {
  nodeId: string;
  userId: string;
  scope: NodeTokenScope;
  /** Required by the node on every route with an :id param. */
  instanceId?: string | null;
  role: NodeTokenRole;
}

type SigningKey = { key: CryptoKey | Uint8Array; kid: string; signer: NodeTokenSigner | undefined };
let signingKey: Promise<SigningKey> | null = null;

/** Parses NODE_TOKEN_SIGNING_JWK once per process. The JWK carries its own
 *  kid (the key's thumbprint, see scripts/generate-key.ts), which the node
 *  uses to pick the matching public key during a rotation. */
function loadSigningKey(): Promise<SigningKey> {
  if (signingKey) return signingKey;
  signingKey = (async () => {
    const raw = process.env.NODE_TOKEN_SIGNING_JWK;
    if (!raw) throw new Error("NODE_TOKEN_SIGNING_JWK is not set");
    const { svc, ...jwk } = JSON.parse(raw) as JWK & { svc?: unknown };
    if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || !jwk.d || !jwk.kid) {
      throw new Error("NODE_TOKEN_SIGNING_JWK must be an Ed25519 private JWK with a kid");
    }
    if (svc !== undefined && !isNodeTokenSigner(svc)) throw new Error("NODE_TOKEN_SIGNING_JWK has an unknown svc");
    return { key: await importJWK(jwk, "EdDSA"), kid: jwk.kid, signer: svc };
  })();
  // Don't cache a failure: a fixed env on the next request should just work.
  signingKey.catch(() => {
    signingKey = null;
  });
  return signingKey;
}

/**
 * Signs with NODE_TOKEN_SIGNING_JWK, else with this app's key in Infisical KMS,
 * the same one its service tokens use (@repo/service-token). A verifier can't
 * take one for the other: they have another issuer.
 */
export async function signNodeToken(input: NodeTokenInput): Promise<string> {
  const kms = process.env.NODE_TOKEN_SIGNING_JWK ? null : kmsSigner();
  if (kms) return signWithKms(kms, input);
  const { key, kid, signer } = await loadSigningKey();
  // A verifier refuses such a token anyway; fail here, where the cause is clear.
  if (signer && !signerMay(signer, input.role, input.scope)) {
    throw new Error(`NODE_TOKEN_SIGNING_JWK is ${signer}'s key, which may not sign ${input.scope} for role ${input.role}`);
  }
  return new SignJWT(tokenPayload(input)).setProtectedHeader({ alg: "EdDSA", kid, typ: "JWT" }).sign(key);
}

/** Never used twice, unlike a service token: a node or rest-api may take one only once. */
function signWithKms(kms: KmsSigner, input: NodeTokenInput): Promise<string> {
  const { service } = kms;
  if (!isNodeTokenSigner(service) || !signerMay(service, input.role, input.scope)) {
    throw new Error(`KMS_KEY_ID is ${service}'s key, which may not sign ${input.scope} for role ${input.role}`);
  }
  return kms.signJwt(() => tokenPayload(input));
}

function tokenPayload(input: NodeTokenInput): JWTPayload {
  const now = Math.floor(Date.now() / 1000);
  return {
    scope: input.scope,
    role: input.role,
    ...(input.instanceId ? { iid: input.instanceId } : {}),
    iss: NODE_TOKEN_ISSUER,
    aud: input.nodeId,
    sub: input.userId,
    iat: now,
    exp: now + NODE_TOKEN_TTL_SECONDS,
    jti: randomUUID(),
  };
}

export interface VerifiedNodeToken {
  userId: string;
  scope: NodeTokenScope;
  instanceId: string | null;
  role: NodeTokenRole;
  jti: string;
  /** Unix seconds. */
  expiresAt: number;
}

const CLOCK_TOLERANCE_SECONDS = 5;

/**
 * Refuses a role and scope the key's signer may not sign. A key without `svc`
 * (made before keys named their signer) keeps the checks it always had; that
 * goes away once every key names one, see the rollout in README.md.
 */
function assertSignerMay(jwks: JSONWebKeySet, kid: string | undefined, role: NodeTokenRole, scope: NodeTokenScope): void {
  const matches = jwks.keys.filter((key) => kid !== undefined && key.kid === kid) as (JWK & { svc?: unknown })[];
  const [key] = matches;
  if (!key || matches.length > 1) throw new Error("kid must name exactly one key");
  if (key.svc === undefined) return;
  if (!isNodeTokenSigner(key.svc)) throw new Error("the key names an unknown signer");
  if (!signerMay(key.svc, role, scope)) throw new Error(`${key.svc} may not sign this role and scope`);
}

/**
 * Checks a node token outside the node, for a service a node forwards it to
 * (rest-api, when a node creates an instance for the user who asked it to).
 * Same rules the node applies: our issuer, aud = that node, EdDSA, at most a
 * minute old, and a role and scope its key's signer may sign. Throws on
 * anything else.
 */
export async function verifyNodeToken(token: string, jwks: JSONWebKeySet, nodeId: string): Promise<VerifiedNodeToken> {
  const { payload, protectedHeader } = await jwtVerify(token, createLocalJWKSet(jwks), {
    issuer: NODE_TOKEN_ISSUER,
    audience: nodeId,
    algorithms: ["EdDSA"],
    maxTokenAge: `${NODE_TOKEN_TTL_SECONDS}s`,
    clockTolerance: CLOCK_TOLERANCE_SECONDS,
    requiredClaims: ["sub", "exp", "iat", "jti"],
  });

  const { sub, scope, role, iid, jti, exp } = payload;
  if (typeof sub !== "string" || !sub) throw new errors.JWTClaimValidationFailed("missing sub", payload, "sub");
  if (!isUserNodeScope(scope) && !isAdminNodeScope(scope)) {
    throw new errors.JWTClaimValidationFailed("unknown scope", payload, "scope");
  }
  if (role !== "user" && role !== "admin") throw new errors.JWTClaimValidationFailed("unknown role", payload, "role");
  if (iid !== undefined && typeof iid !== "string") throw new errors.JWTClaimValidationFailed("bad iid", payload, "iid");
  if (typeof jti !== "string" || !jti) throw new errors.JWTClaimValidationFailed("missing jti", payload, "jti");
  assertSignerMay(jwks, protectedHeader.kid, role, scope);

  return { userId: sub, scope, instanceId: iid ?? null, role, jti, expiresAt: exp! };
}

/** Test-only: forget the parsed key so a test can swap NODE_TOKEN_SIGNING_JWK. */
export function resetSigningKey(): void {
  signingKey = null;
  resetKmsSigner();
}
