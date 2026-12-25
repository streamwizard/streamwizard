import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { fetchAllPages } from "../../../lib/fetch-all-pages";
import { OPEN_GRANT_STATES } from "../../../lib/role-grant-rows";

type DBClient = SupabaseClient<Database>;

export interface OpenLiveRoleGrant {
  id: string;
  guildId: string;
  discordUserId: string | null;
  roleId: string;
  /** The stream the role was asked for. */
  streamId: string;
}

/**
 * Every live role that is on or on its way, in all servers. Compare it with who
 * is live now and which role is chosen, to end what an event missed. A role
 * that is already being taken off isn't in here.
 */
export async function listOpenLiveRoleGrants(client: DBClient): Promise<OpenLiveRoleGrant[]> {
  const grants = await fetchAllPages((from, to) =>
    client
      .from("discord_role_grants")
      .select("id, guild_id, discord_user_id, role_id, source_key")
      .eq("source", "live")
      .in("state", OPEN_GRANT_STATES)
      .order("id")
      .range(from, to),
  );
  return grants.map((grant) => ({
    id: grant.id,
    guildId: grant.guild_id,
    discordUserId: grant.discord_user_id,
    roleId: grant.role_id,
    streamId: streamOf(grant.source_key),
  }));
}

/** requestLiveRole() writes the key: live:<server>:<stream>:<role>. */
function streamOf(sourceKey: string): string {
  const streamId = sourceKey.split(":")[2];
  if (!streamId) throw new Error(`Not the key of a live role: ${sourceKey}`);
  return streamId;
}

/** Ends these grants: the roles come off, except the ones a member had before us. Returns how many ended. */
export async function endRoleGrantsById(client: DBClient, grantIds: string[]): Promise<number> {
  if (grantIds.length === 0) return 0;
  const { data, error } = await client.rpc("end_discord_grants", { p_ids: grantIds });
  if (error) throw error;
  return data;
}
