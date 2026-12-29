import { randomUUID } from "node:crypto";
import { importJWK, SignJWT, type JWK, type JWTPayload } from "jose";
import { kmsSigner, resetKmsSigner, type KmsSigner } from "@repo/service-token/kms";
import { isNodeTokenSigner, signerMay, type NodeTokenRole, type NodeTokenScope, type NodeTokenSigner } from "./policy";
import { NODE_TOKEN_ISSUER, NODE_TOKEN_TTL_SECONDS } from "./verify";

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
export { NODE_TOKEN_ISSUER, NODE_TOKEN_TTL_SECONDS, verifyNodeToken, type VerifiedNodeToken } from "./verify";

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

/** Test-only: forget the parsed key so a test can swap NODE_TOKEN_SIGNING_JWK. */
export function resetSigningKey(): void {
  signingKey = null;
  resetKmsSigner();
}
