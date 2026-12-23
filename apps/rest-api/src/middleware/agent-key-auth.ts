import type { MiddlewareHandler } from "hono";
import { agentKeyId, hashAgentKey } from "@repo/cms/agent/key";
import { readBearerToken } from "@repo/service-token/bearer";
import type { AttemptLimiter } from "@/lib/attempt-limiter";
import { secretsMatch } from "@/lib/secret-compare";

/** The key of an admin's AI agent, once it is checked. */
export interface AgentKey {
  id: string;
  /** Whose agent it is. */
  userId: string;
  name: string;
}

declare module "hono" {
  interface ContextVariableMap {
    agentKey: AgentKey;
  }
}

/**
 * A key as it is stored. `works`: not turned off, not past its end, and its
 * owner is an admin right now whose account isn't banned or deleted.
 */
export interface StoredAgentKey extends AgentKey {
  hash: string;
  works: boolean;
}

export interface AgentKeyAuthDeps {
  /** By the part of the key that isn't secret. Asked for every request, so nothing about a key is ever out of date. */
  find: (publicId: string) => Promise<StoredAgentKey | null>;
  limiter: AttemptLimiter;
  /** Requests a key may make in one window of the limiter, reads included. */
  limit: number;
  /** Notes that the key was used. Not waited for. */
  onUsed: (keyId: string) => void;
}

/** One answer for every key that doesn't work: which of the reasons it was is nobody's business. */
export const AGENT_KEY_REFUSED = { error: "This key doesn't work. Ask its owner for a new one." };

// Compared with when there is no key by that id, so that takes the same steps.
const NO_HASH = hashAgentKey("");

/** `Authorization: Bearer swcms_…`: the key of an admin's AI agent. */
export function agentKeyAuth({ find, limiter, limit, onUsed }: AgentKeyAuthDeps): MiddlewareHandler {
  return async (c, next) => {
    const key = readBearerToken(c.req.header("authorization")) ?? "";
    const publicId = agentKeyId(key);
    const stored = publicId ? await find(publicId) : null;
    const matches = secretsMatch(hashAgentKey(key), stored?.hash ?? NO_HASH);
    if (!stored || !matches || !stored.works) return c.json(AGENT_KEY_REFUSED, 401);

    const wait = limiter.take([{ key: stored.id, limit }]);
    if (wait !== null) {
      c.header("Retry-After", String(wait));
      return c.json({ error: `Too many requests. Try again in ${wait} seconds.` }, 429);
    }
    onUsed(stored.id);
    c.set("agentKey", { id: stored.id, userId: stored.userId, name: stored.name });
    // Drafts aren't public, so nothing in between may keep a copy.
    c.header("Cache-Control", "no-store");
    await next();
  };
}
