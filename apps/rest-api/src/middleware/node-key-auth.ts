import { createHash } from "crypto";
import type { ContextVariableMap, MiddlewareHandler } from "hono";
import { readBearerToken } from "@repo/service-token/bearer";
import { TtlCache } from "@repo/ttl-cache";

declare module "hono" {
  interface ContextVariableMap {
    /** SHA-256 of the key the node signed in with, to look it up again without the cache. */
    nodeKeyHash: string;
  }
}

/** Context variables that hold a node id (string-valued keys only). */
type NodeIdVar = Exclude<
  {
    [K in keyof ContextVariableMap]: ContextVariableMap[K] extends string ? K : never;
  }[keyof ContextVariableMap],
  "nodeKeyHash"
>;

/**
 * How long a key's node id is remembered before the next lookup, so a node's
 * poll loop costs one Supabase request a minute instead of one per request.
 * It is also how long a key keeps working on this process after its node is
 * deleted, or the key is revoked or replaced: the lookup only knows keys of
 * linked nodes, and ends an old key when its replacement is used.
 */
const NODE_KEY_TTL_MS = 60 * 1000;
/** Shorter, so a wrong key retried in a loop can't amplify, but a node that
 *  just finished /claim isn't locked out for a minute. */
const NODE_KEY_NEGATIVE_TTL_MS = 5 * 1000;

/** Key hash -> node id, with the TTLs every node key space shares. */
export function createNodeKeyCache(now?: () => number): TtlCache<string> {
  return new TtlCache<string>({ ttlMs: NODE_KEY_TTL_MS, negativeTtlMs: NODE_KEY_NEGATIVE_TTL_MS, now });
}

export interface NodeKeyAuthOptions {
  /** From `createNodeKeyCache()`. One instance per key space, so two can never collide. */
  cache: TtlCache<string>;
  /** Finds the linked node that owns this SHA-256 key hash, or null. Throws when the read fails. */
  lookup: (keyHash: string) => Promise<string | null>;
  /** Where the node id goes on success (`c.var[varName]`). */
  varName: NodeIdVar;
}

/**
 * Builds the middleware that authenticates a node by its per-node API key:
 * `Authorization: Bearer <key>`, matched by SHA-256 hash, with the lookup
 * cached in `cache`. A lookup that throws is not cached and not answered as a
 * wrong key: it reaches the app's error handler. The OBS and ingest node
 * guards share this so they can't drift apart.
 */
export function createNodeKeyAuth({ cache, lookup, varName }: NodeKeyAuthOptions): () => MiddlewareHandler {
  return () => async (c, next) => {
    const auth = c.req.header("Authorization");

    if (!auth) {
      return c.json({ error: "Authorization header is required" }, 401);
    }

    const bearer = readBearerToken(auth);
    if (bearer === null) {
      return c.json({ error: "Authorization header must use Bearer scheme" }, 401);
    }

    const token = bearer.trim();

    if (!token) {
      return c.json({ error: "Bearer token is empty" }, 401);
    }

    // Keyed on the hash, never the plaintext token — the hash is already what
    // the table stores, so the cache holds nothing the database doesn't.
    const keyHash = createHash("sha256").update(token).digest("hex");
    const nodeId = await cache.fetch(keyHash, () => lookup(keyHash));

    if (!nodeId) {
      return c.json({ error: "Node API key not recognised — re-run the claim step or contact an admin" }, 401);
    }

    c.set(varName, nodeId);
    c.set("nodeKeyHash", keyHash);
    await next();
  };
}
