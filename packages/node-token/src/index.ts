import { randomUUID } from "node:crypto";
import { createLocalJWKSet, errors, importJWK, jwtVerify, SignJWT, type JSONWebKeySet, type JWK } from "jose";

// Short-lived tokens for calls to an OBS node's API (obs-instance-manager).
//
// A node used to receive the caller's own Supabase access token, which works
// against the whole platform for about an hour. A node token instead names
// one node (aud), one action (scope) and, where it applies, one instance
// (iid), and expires after 60 seconds. It is signed with an Ed25519 key only
// the web apps and rest-api (the phone's Cloud OBS start) hold; nodes get the
// public halves through GET /api/obs-nodes/me, so a node can check a token
// but never mint or alter one. One key pair per signer (web-admin,
// web-streamwizard, rest-api) per environment, shared by every node in it --
// adding a node needs no new env. Each public key names its signer (`svc`),
// and verifiers accept only what that signer may sign (policy.ts).

import { isAdminNodeScope, isNodeTokenSigner, isUserNodeScope, signerMay, type NodeTokenRole, type NodeTokenScope, type NodeTokenSigner } from "./policy";

export * from "./policy";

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

type SigningKey = { key: CryptoKey | Uint8Array; kid: string; svc: NodeTokenSigner | undefined };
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
    return { key: await importJWK(jwk, "EdDSA"), kid: jwk.kid, svc };
  })();
  // Don't cache a failure: a fixed env on the next request should just work.
  signingKey.catch(() => {
    signingKey = null;
  });
  return signingKey;
}

export async function signNodeToken(input: NodeTokenInput): Promise<string> {
  const { key, kid, svc } = await loadSigningKey();
  // Defence in depth: the verifier refuses it anyway, but fail here, loudly.
  if (svc && !signerMay(svc, input.role, input.scope)) {
    throw new Error(`${svc} may not sign a ${input.role} token for ${input.scope}`);
  }
  return new SignJWT({
    scope: input.scope,
    role: input.role,
    ...(input.instanceId ? { iid: input.instanceId } : {}),
  })
    .setProtectedHeader({ alg: "EdDSA", kid, typ: "JWT" })
    .setIssuer(NODE_TOKEN_ISSUER)
    .setAudience(input.nodeId)
    .setSubject(input.userId)
    .setIssuedAt()
    .setExpirationTime(`${NODE_TOKEN_TTL_SECONDS}s`)
    .setJti(randomUUID())
    .sign(key);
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
 * Checks a node token outside the node, for a service a node forwards it to
 * (rest-api, when a node creates an instance for the user who asked it to).
 * Same rules the node applies: our issuer, aud = that node, EdDSA, at most a
 * minute old, and the key that signed it (by kid) names a signer (`svc`)
 * that may sign this role and scope. Throws on anything else.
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
  const kid = protectedHeader.kid;
  const matches = typeof kid === "string" ? jwks.keys.filter((key) => key.kid === kid) : [];
  if (matches.length !== 1) throw new errors.JWTClaimValidationFailed("kid must name exactly one key", payload, "kid");
  const svc = (matches[0] as { svc?: unknown }).svc;
  if (!isNodeTokenSigner(svc)) throw new errors.JWTClaimValidationFailed("key names no known signer", payload, "kid");
  if (!signerMay(svc, role, scope)) {
    throw new errors.JWTClaimValidationFailed(`${svc} may not sign this role and scope`, payload, "scope");
  }
  if (typeof jti !== "string" || !jti) throw new errors.JWTClaimValidationFailed("missing jti", payload, "jti");

  return { userId: sub, scope, instanceId: iid ?? null, role, jti, expiresAt: exp! };
}

/** Test-only: forget the parsed key so a test can swap NODE_TOKEN_SIGNING_JWK. */
export function resetSigningKey(): void {
  signingKey = null;
}
