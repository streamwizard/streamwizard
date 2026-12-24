import { networkOf } from "@repo/client-address";
import { supabase } from "@repo/supabase";
import {
  getPluginInstanceByTokenHash,
  listActivePluginTokenHashes,
} from "@repo/supabase/queries/obs-plugin/plugin-sessions";
import { TtlCache } from "@repo/ttl-cache";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { reportThrottled } from "@/lib/report-throttled";
import { hashPluginToken, readPluginToken } from "@/modules/obs-plugin/token";

// Who a call from an OBS plugin belongs to, and how often it may call.
//
// The token is looked up on every call, so a revoked one stops at the next
// call. A token that is missing, malformed, unknown or revoked gets one answer,
// "invalid_token": the plugin then deletes it and stops asking. So a lookup
// that fails must be "failed", never "invalid_token".

/**
 * Calls a minute, per replica. A plugin opens a session when OBS starts, renews
 * it about once a day and lists the feeds when its picker opens.
 *
 * An address counts only the calls whose token doesn't work: the cloud OBS
 * instances of one node share an address, and one with a dead token must not
 * stop the others. `address` names the count; renewing and ending share one.
 * An IPv6 address counts together with the rest of its /64 (networkOf).
 */
const CALLS = {
  create: { address: "create", perInstance: 6 },
  renew: { address: "renew-end", perInstance: 10 },
  end: { address: "renew-end", perInstance: 10 },
  feeds: { address: "feeds", perInstance: 30 },
} as const;
const FAILED_CALLS_PER_ADDRESS = 120;
export type PluginCall = keyof typeof CALLS;

const MINUTE_MS = 60 * 1000;
const callsOfInstance = new AttemptLimiter({ windowMs: MINUTE_MS });
const failedCallsOfAddress = new AttemptLimiter({ windowMs: MINUTE_MS });

/**
 * Hashes of tokens that were just found dead. A plugin that keeps sending one
 * costs a read every 5 seconds instead of one per call. A dead token never
 * comes back: it is made together with its row, and revoking is for good.
 */
const deadTokens = new TtlCache<true>({ ttlMs: 5 * 1000, maxEntries: 10_000 });

/**
 * Hash to instance id of every token that worked, for 48 hours after its last
 * call: longer than a session lasts, so its next renewal finds it here. This
 * only decides which limit a call counts for. The token is still looked up.
 */
const knownTokens = new TtlCache<string>({ ttlMs: 48 * 60 * 60 * 1000, maxEntries: 10_000 });

/**
 * Hash to instance id of every token that isn't revoked, as of the last reload.
 * Read when an address has no calls left and the token is new to this replica:
 * it can be a new OBS, or one we haven't seen since a restart. Reloaded at most
 * once every 10 seconds, so such an OBS waits no longer than that: the 429 tells
 * it to come back when the next reload can run, not when the address has calls
 * again.
 */
let liveTokens = new Map<string, string>();
let reload = Promise.resolve();
let lastReloadAt = -Infinity;
const RELOAD_EVERY_MS = 10 * 1000;
const RELOAD_TIMEOUT_MS = 2 * 1000;

/** Tests only. */
export function resetPluginAuthorization(): void {
  callsOfInstance.clear();
  failedCallsOfAddress.clear();
  deadTokens.clear();
  knownTokens.clear();
  liveTokens = new Map();
  reload = Promise.resolve();
  lastReloadAt = -Infinity;
}

async function reloadLiveTokens(): Promise<void> {
  try {
    const rows = await listActivePluginTokenHashes(supabase, AbortSignal.timeout(RELOAD_TIMEOUT_MS));
    liveTokens = new Map(rows.map((row) => [row.token_hash, row.id]));
  } catch (err) {
    reportThrottled(err, "plugin-sessions.reload-tokens");
  }
}

async function findLiveToken(tokenHash: string): Promise<string | undefined> {
  if (!liveTokens.has(tokenHash)) {
    if (Date.now() - lastReloadAt >= RELOAD_EVERY_MS) {
      lastReloadAt = Date.now();
      reload = reloadLiveTokens();
    }
    await reload;
  }
  return liveTokens.get(tokenHash);
}

const secondsUntilNextReload = (): number =>
  Math.max(1, Math.ceil((lastReloadAt + RELOAD_EVERY_MS - Date.now()) / 1000));

/** The OBS a working token belongs to. */
export interface PluginInstance {
  id: string;
  userId: string;
  name: string;
  /** For create_plugin_session, which checks that this is still the instance's token. */
  tokenHash: string;
}

export interface PluginRequest {
  /** The Authorization header as sent. */
  authorization: string | undefined;
  /** The caller's IP (clientIp). */
  ip: string;
}

/** Why any call from a plugin can be refused. */
export type PluginRefusal =
  | { ok: false; reason: "invalid_token" | "failed" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

const INVALID_TOKEN: PluginRefusal = { ok: false, reason: "invalid_token" };
const rateLimited = (retryAfterSeconds: number): PluginRefusal => ({
  ok: false,
  reason: "rate_limited",
  retryAfterSeconds,
});

/** The instance behind the request's token, once the call fits the limits. */
export async function authorizePlugin(
  { authorization, ip }: PluginRequest,
  call: PluginCall,
): Promise<{ ok: true; instance: PluginInstance } | PluginRefusal> {
  const token = readPluginToken(authorization);
  if (token === null) return INVALID_TOKEN;
  const tokenHash = hashPluginToken(token);
  if (deadTokens.get(tokenHash)) return INVALID_TOKEN;

  const { address, perInstance } = CALLS[call];
  const countForInstance = (id: string) => callsOfInstance.take([{ key: `${call}:${id}`, limit: perInstance }]);
  const addressKey = `${address}:${networkOf(ip)}`;
  let countedForAddress = false;

  // Every limit counts before the lookup, so calls over a limit cost no read.
  let instanceId = knownTokens.get(tokenHash);
  if (!instanceId) {
    const wait = failedCallsOfAddress.take([{ key: addressKey, limit: FAILED_CALLS_PER_ADDRESS }]);
    countedForAddress = wait === null;
    if (wait !== null) {
      instanceId = await findLiveToken(tokenHash);
      if (!instanceId) return rateLimited(Math.min(wait, secondsUntilNextReload()));
    }
  }
  if (instanceId) {
    const wait = countForInstance(instanceId);
    if (wait !== null) return rateLimited(wait);
  }

  let row: Awaited<ReturnType<typeof getPluginInstanceByTokenHash>>;
  try {
    row = await getPluginInstanceByTokenHash(supabase, tokenHash);
  } catch (err) {
    reportThrottled(err, "plugin-sessions.check-token");
    return { ok: false, reason: "failed" };
  }
  if (!row || row.revoked_at) {
    deadTokens.set(tokenHash, true);
    knownTokens.delete(tokenHash);
    liveTokens.delete(tokenHash);
    return INVALID_TOKEN;
  }

  knownTokens.set(tokenHash, row.id);
  if (countedForAddress) {
    failedCallsOfAddress.refund([addressKey]);
    const wait = countForInstance(row.id);
    if (wait !== null) return rateLimited(wait);
  }
  return { ok: true, instance: { id: row.id, userId: row.user_id, name: row.name, tokenHash } };
}
