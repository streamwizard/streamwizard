import { decodeJwt, errors } from "jose";
import { NODE_TOKEN_ISSUER, verifyNodeToken as verifyToken, type VerifiedNodeToken } from "@repo/node-token/verify";
import { getCachedNode, refreshNode } from "@/services/cache/node-cache";
import { debug } from "@/utils/logger";
import type { Node } from "@/types";

// Node tokens: the short-lived credential web-admin and web-streamwizard sign
// for each call to this node, in place of the user's Supabase session JWT. A
// token names one node (aud = this node's id), one action (scope) and, for
// per-instance routes, one instance (iid), and lives 60 seconds. It is signed
// with an Ed25519 key only the web apps hold; this node gets the public keys
// from GET /api/obs-nodes/me, so it can check a token but never mint or alter one,
// and a token captured here is useless on any other node.

export type NodeTokenClaims = Pick<VerifiedNodeToken, "userId" | "scope" | "instanceId" | "role">;

// An unknown kid (a key rotation) forces a live /me read, but at most this
// often: unauthenticated callers can reach that path, so it must not turn into
// load on the rest-api. A rotation still lands within the window.
const UNKNOWN_KEY_REFRESH_COOLDOWN_MS = 30_000;
let lastKeyRefreshAt = 0;

/** True when the token claims to be a node token. Unverified -- only routes the
 *  token to the right verifier, which then checks everything. */
export function isNodeToken(token: string): boolean {
  try {
    return decodeJwt(token).iss === NODE_TOKEN_ISSUER;
  } catch {
    return false;
  }
}

/** Verifies a node token against this node's identity and the current public
 *  keys. Throws on anything short of a valid, unexpired token for this node. */
export async function verifyNodeToken(token: string): Promise<NodeTokenClaims> {
  const node = await getCachedNode();
  try {
    return await verifyWith(token, node);
  } catch (err) {
    const unknownKey = err instanceof errors.JWKSNoMatchingKey || !node.node_token_jwks?.keys?.length;
    if (!unknownKey || Date.now() - lastKeyRefreshAt < UNKNOWN_KEY_REFRESH_COOLDOWN_MS) throw err;
    lastKeyRefreshAt = Date.now();
    debug("node-token", "no matching key; refreshing node row");
    return verifyWith(token, await refreshNode());
  }
}

async function verifyWith(token: string, node: Node): Promise<NodeTokenClaims> {
  const keys = node.node_token_jwks?.keys;
  if (!keys?.length) throw new errors.JWKSNoMatchingKey("no node token keys provisioned");
  return verifyToken(token, { keys }, node.id, { requireSigner: true });
}

/** Test-only: module state survives across tests in a file otherwise. */
export function resetNodeTokenState(): void {
  lastKeyRefreshAt = 0;
}
