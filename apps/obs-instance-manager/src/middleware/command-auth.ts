import type { Context, Next } from "hono";
import type { AppVariables } from "@/types";
import { debug } from "@/utils/logger";
import { hasCommandKey, verifyCommandKey } from "@/services/auth/command-key";
import { isNodeToken, verifyNodeToken } from "@/services/auth/node-token";

// Per-node command-key auth for the public /obs route (obs-auto-switcher). The
// switcher presents this node's obs_command key as a Bearer; we compare its
// SHA-256 against the hash fetched from GET /api/obs-nodes/me. Unlike the old
// shared INTERNAL_SERVICE_KEY, this key is unique per node — a leak can only
// drive OBS scenes on this one node, never authenticate as the node elsewhere.
// The plaintext key never lives here; we only ever hold its hash.
//
// rest-api instead sends a node token with scope obs:command for one user and
// one instance. Its claims land on c.var.nodeToken. Only the obsctl ws-ticket
// route (SWIRL-431) accepts it and checks that the instance is the token's and
// belongs to that user; the command route answers 403 to any node token.
export async function commandAuthMiddleware(c: Context<{ Variables: AppVariables }>, next: Next) {
  const header = c.req.header("Authorization");
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  if (!token) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  if (isNodeToken(token)) {
    let claims;
    try {
      claims = await verifyNodeToken(token);
    } catch (err) {
      debug("command-auth", `node token rejected on ${c.req.path}`, err instanceof Error ? err.message : err);
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (claims.scope !== "obs:command" || claims.role !== "user" || !claims.instanceId) {
      debug("command-auth", `node token scope=${claims.scope} role=${claims.role} refused on ${c.req.path}`);
      return c.json({ error: "Forbidden" }, 403);
    }
    c.set("userId", claims.userId);
    c.set("nodeToken", claims);
    return next();
  }

  const valid = await verifyCommandKey(token);
  if (!valid) {
    // Distinguish "we have no key to compare against yet" from a real mismatch.
    if (!hasCommandKey()) {
      return c.json({ error: "Command key not ready" }, 503);
    }
    debug("command-auth", `invalid command key on ${c.req.method} ${c.req.path}`);
    return c.json({ error: "Unauthorized" }, 401);
  }

  await next();
}
