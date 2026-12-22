import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

/**
 * The keys of admins' AI agents. Only the sha256 of a key is stored, as
 * PostgREST bytea text ("\x" + hex). Service-role client only.
 */

type DBClient = SupabaseClient<Database>;

/** Makes a key for an admin. The database works out when it ends, and refuses anyone who is no admin. */
export const createCmsAgentKey = withMetrics(
  "cms_agent_keys",
  "insert",
  async (client: DBClient, input: { userId: string; name: string; publicId: string; keyHash: string; days: number }) =>
    client
      .rpc("cms_create_agent_key", {
        p_user_id: input.userId,
        p_name: input.name,
        p_public_id: input.publicId,
        p_key_hash: input.keyHash,
        p_days: input.days,
      })
      .single(),
);

/** Everyone's keys, newest first. Never their hashes. */
export const listCmsAgentKeys = withMetrics("cms_agent_keys", "select", async (client: DBClient) =>
  client
    .from("cms_agent_keys")
    .select("id, user_id, name, public_id, created_at, expires_at, revoked_at, last_used_at")
    .order("created_at", { ascending: false })
    .limit(200),
);

/** Turns a key off, for good. One that is off already keeps its time. */
export const revokeCmsAgentKey = withMetrics("cms_agent_keys", "update", async (client: DBClient, id: string) =>
  client.from("cms_agent_keys").update({ revoked_at: new Date().toISOString() }).eq("id", id).is("revoked_at", null),
);

/** The key with this id, also when it doesn't work: `works` says so. Null when there is none. */
export const findCmsAgentKey = withMetrics("cms_agent_keys", "select", async (client: DBClient, publicId: string) =>
  client.rpc("cms_find_agent_key", { p_public_id: publicId }).maybeSingle(),
);

/** Notes that a key was used, unless that was already noted since `unlessSince`. */
export const markCmsAgentKeyUsed = withMetrics(
  "cms_agent_keys",
  "update",
  async (client: DBClient, id: string, usedAt: Date, unlessSince: Date) =>
    client
      .from("cms_agent_keys")
      .update({ last_used_at: usedAt.toISOString() })
      .eq("id", id)
      .or(`last_used_at.is.null,last_used_at.lt.${unlessSince.toISOString()}`),
);
