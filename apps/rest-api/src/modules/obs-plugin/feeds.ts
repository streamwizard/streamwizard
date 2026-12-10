import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getActiveOutputKeysForUser } from "@repo/supabase/queries/ingest/ingest";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { accountHasLiveAccess } from "@/modules/live-sessions/access";
import { authenticatePlugin, type PluginRequest } from "@/modules/obs-plugin/sessions";

// The feed picker (SWIRL-227): the plugin lists the account's feeds, one per
// active OBS output key, oldest first (the order of the node lookup's
// `output_keys` and `feeds`). A feed is its row id and label only: the
// output key is a secret and never goes to the plugin.

/**
 * 120 a minute per IP, counted before the token is read (as in sessions.ts),
 * and 30 a minute per instance: the plugin lists feeds when its picker opens.
 */
const WINDOW_MS = 60 * 1000;
const LISTS_PER_IP = 120;
const LISTS_PER_INSTANCE = 30;
const lists = new AttemptLimiter({ windowMs: WINDOW_MS });

/** Tests only. */
export function resetPluginFeedLimits(): void {
  lists.clear();
}

export interface PluginFeed {
  /** ingest_output_keys.id: names the feed, not a secret. */
  id: string;
  name: string;
}

export type ListPluginFeedsResult =
  | { ok: true; feeds: PluginFeed[] }
  | { ok: false; reason: "invalid_token" | "no_access" | "failed" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

/** GET /api/obs-plugin/feeds */
export async function listPluginFeeds({ authorization, ip }: PluginRequest): Promise<ListPluginFeedsResult> {
  const ipWait = lists.take([{ key: `ip:${ip}`, limit: LISTS_PER_IP }]);
  if (ipWait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: ipWait };

  const instance = await authenticatePlugin(authorization);
  if (!instance) return { ok: false, reason: "invalid_token" };

  const wait = lists.take([{ key: `instance:${instance.id}`, limit: LISTS_PER_INSTANCE }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };

  if (!(await accountHasLiveAccess(instance.userId))) return { ok: false, reason: "no_access" };

  const { data, error } = await getActiveOutputKeysForUser(supabase, instance.userId);
  if (error) {
    // Only the code: a database error's detail can echo the row's values.
    reportError(new Error(`list plugin feeds failed (${error.code})`), "plugin-feeds.list", { instance_id: instance.id });
    return { ok: false, reason: "failed" };
  }
  // Field by field, so the output key can't slip into the answer.
  return { ok: true, feeds: (data ?? []).map((o) => ({ id: o.id, name: o.label })) };
}
