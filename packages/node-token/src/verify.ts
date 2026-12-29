import { createLocalJWKSet, errors, jwtVerify, type JSONWebKeySet, type JWK } from "jose";
import {
  isAdminNodeScope,
  isNodeTokenSigner,
  isUserNodeScope,
  signerMay,
  type NodeTokenRole,
  type NodeTokenScope,
} from "./policy";

// Checking a node token, for the node itself (obs-instance-manager) and for
// rest-api. Apart from the signing half: a node's image has only this package,
// not the ones that signing needs.

export const NODE_TOKEN_ISSUER = "streamwizard-node-token";
export const NODE_TOKEN_TTL_SECONDS = 60;
const CLOCK_TOLERANCE_SECONDS = 5;

export interface VerifiedNodeToken {
  userId: string;
  scope: NodeTokenScope;
  instanceId: string | null;
  role: NodeTokenRole;
  jti: string;
  /** Unix seconds. */
  expiresAt: number;
}

/**
 * Refuses a role and scope the key's signer may not sign. The kid has to name
 * exactly one key, so `svc` can't come from another key than the one that
 * checked the signature.
 */
function assertSignerMay(
  jwks: JSONWebKeySet,
  kid: string | undefined,
  role: NodeTokenRole,
  scope: NodeTokenScope,
  requireSigner: boolean,
): void {
  const matches = jwks.keys.filter((key) => kid !== undefined && key.kid === kid) as (JWK & { svc?: unknown })[];
  const [key] = matches;
  if (!key || matches.length > 1) throw new Error("kid must name exactly one key");
  if (key.svc === undefined && !requireSigner) return;
  if (!isNodeTokenSigner(key.svc)) throw new Error("the key names an unknown signer");
  if (!signerMay(key.svc, role, scope)) throw new Error(`${key.svc} may not sign this role and scope`);
}

/**
 * Checks a node token: our issuer, aud = that node, EdDSA, at most a minute
 * old, and a role and scope its key's signer may sign. Throws on anything else.
 *
 * `requireSigner` also refuses a key without `svc`. The node does; rest-api
 * takes one until every key names its signer, see the rollout in README.md.
 */
export async function verifyNodeToken(
  token: string,
  jwks: JSONWebKeySet,
  nodeId: string,
  { requireSigner = false }: { requireSigner?: boolean } = {},
): Promise<VerifiedNodeToken> {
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
  assertSignerMay(jwks, protectedHeader.kid, role, scope, requireSigner);

  return { userId: sub, scope, instanceId: iid ?? null, role, jti, expiresAt: exp! };
}
