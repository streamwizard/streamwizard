import { supabase } from "@repo/supabase";
import { getActiveOutputKeysForUser } from "@repo/supabase/queries/ingest/account-keys";
import { reportThrottled } from "@/lib/report-throttled";
import { accountMayKeepSessions } from "@/modules/live-sessions/access";
import { authorizePlugin, type PluginRefusal, type PluginRequest } from "@/modules/obs-plugin/authorize";
import { pluginDisplayName } from "@/modules/obs-plugin/display-name";

/** One stream the streamer can pick in OBS: an active output key, without the key. */
export interface PluginFeed {
  /** ingest_output_keys.id. The ingest node names the feed by the same id. */
  id: string;
  /** The label of the stream key it belongs to. */
  name: string;
}

export type ListPluginFeedsResult =
  | { ok: true; feeds: PluginFeed[] }
  | PluginRefusal
  | { ok: false; reason: "no_access" };

/** GET /api/obs-plugin/feeds: the account's feeds, oldest first. */
export async function listPluginFeeds(request: PluginRequest): Promise<ListPluginFeedsResult> {
  const auth = await authorizePlugin(request, "feeds");
  if (!auth.ok) return auth;
  const { instance } = auth;
  try {
    if (!(await accountMayKeepSessions(instance.userId))) return { ok: false, reason: "no_access" };
    const keys = await getActiveOutputKeysForUser(supabase, instance.userId);
    // Field by field: the output key itself is a secret and stays here.
    return { ok: true, feeds: keys.map((key) => ({ id: key.id, name: pluginDisplayName(key.label) })) };
  } catch (err) {
    reportThrottled(err, "plugin-feeds.list", { instanceId: instance.id });
    return { ok: false, reason: "failed" };
  }
}
