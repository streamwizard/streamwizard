import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { fetchAllPages } from "../../../lib/fetch-all-pages";
import { readByIds } from "../../../lib/read-by-ids";
import { type DiscordPlanLimits, getDiscordLimitsForUser } from "./limits";
import type { DiscordServerFeature, DiscordServerSettings } from "./settings";

type DBClient = SupabaseClient<Database>;

export type DiscordServer = Database["public"]["Tables"]["discord_servers"]["Row"];
export type DiscordServerBlock = Database["public"]["Tables"]["discord_blocked_servers"]["Row"];

// Discord servers of streamers that use our bot. StreamWizard's own server has
// no row here, so every lookup answers null for it.
//
// "active" (may start things) or "ended" (only finishes what is running) is
// decided by the database, in active_discord_servers(): the bot is in the
// server, the account that added it still manages it, staff didn't block it,
// and the owner isn't banned and has a plan that counts.

export interface ActiveDiscordServer {
  server: DiscordServer;
  settings: DiscordServerSettings;
  /** The owner's Twitch channel. Null when they have none connected. */
  broadcasterId: string | null;
}

export interface OpenDiscordServer extends ActiveDiscordServer {
  state: "active" | "ended";
}

export interface DiscordServerState extends OpenDiscordServer {
  limits: DiscordPlanLimits;
}

/** A server for a list, whatever happened to it. "removed": the bot left, and the data is still here. */
export interface ListedDiscordServer {
  state: "active" | "ended" | "removed";
  server: DiscordServer;
}

const WITH_SETTINGS = "*, discord_server_settings!inner(*)";
type ServerWithSettings = DiscordServer & { discord_server_settings: DiscordServerSettings };

/** The Twitch channels of these accounts, by user id. */
async function readBroadcasterIds(client: DBClient, userIds: string[]): Promise<Map<string, string>> {
  const links = await readByIds(userIds, (ids) =>
    client.from("integrations_twitch").select("user_id, twitch_user_id").in("user_id", ids),
  );
  return new Map(links.map((link) => [link.user_id, link.twitch_user_id]));
}

async function withBroadcasters(client: DBClient, rows: ServerWithSettings[]): Promise<ActiveDiscordServer[]> {
  const broadcasterIds = await readBroadcasterIds(client, rows.map((row) => row.user_id));
  return rows.map(({ discord_server_settings: settings, ...server }) => ({
    server,
    settings,
    broadcasterId: broadcasterIds.get(server.user_id) ?? null,
  }));
}

/** The ids of every server that may start things, or with a feature: that also has its switch on. */
export async function listActiveServerIds(client: DBClient, feature?: DiscordServerFeature): Promise<Set<string>> {
  const rows = await fetchAllPages((from, to) =>
    client
      .rpc("active_discord_servers", { p_feature: feature })
      .select("guild_id")
      .order("guild_id")
      .range(from, to),
  );
  return new Set(rows.map((row) => row.guild_id));
}

/**
 * What the bot may do in a server, with everything needed to do it. Null for a
 * server that isn't a streamer's, and for one the bot is no longer in.
 */
export async function getServerState(client: DBClient, guildId: string): Promise<DiscordServerState | null> {
  const { data, error } = await client
    .from("discord_servers")
    .select(WITH_SETTINGS)
    .eq("guild_id", guildId)
    .is("removed_at", null)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const { discord_server_settings: settings, ...server } = data;
  const [active, limits, broadcasterIds] = await Promise.all([
    client.rpc("active_discord_servers").select("guild_id").eq("guild_id", guildId).maybeSingle(),
    getDiscordLimitsForUser(client, server.user_id),
    readBroadcasterIds(client, [server.user_id]),
  ]);
  if (active.error) throw active.error;
  return {
    state: active.data ? "active" : "ended",
    server,
    settings,
    limits,
    broadcasterId: broadcasterIds.get(server.user_id) ?? null,
  };
}

/** The row of a server, also when the bot has left it. */
export async function getServer(client: DBClient, guildId: string): Promise<DiscordServer | null> {
  const { data, error } = await client.from("discord_servers").select("*").eq("guild_id", guildId).maybeSingle();
  if (error) throw error;
  return data;
}

/** A server that belongs to this account, whatever its state: enough to remove the bot or delete the data. */
export async function getServerOfUser(client: DBClient, userId: string, guildId: string): Promise<DiscordServer | null> {
  const { data, error } = await client
    .from("discord_servers")
    .select("*")
    .eq("guild_id", guildId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** The servers that may start things. With a feature: only those with its switch on. With a user: only theirs. */
export async function listActiveServers(
  client: DBClient,
  { feature, userId }: { feature?: DiscordServerFeature; userId?: string } = {},
): Promise<ActiveDiscordServer[]> {
  const rows = await fetchAllPages((from, to) => {
    const servers = client.rpc("active_discord_servers", { p_feature: feature }).select(WITH_SETTINGS);
    return (userId ? servers.eq("user_id", userId) : servers).order("guild_id").range(from, to);
  });
  return withBroadcasters(client, rows);
}

/** Every streamer's server the bot is in, active or ended: what is running there still has to finish. */
export async function listOpenServers(client: DBClient): Promise<OpenDiscordServer[]> {
  const [rows, active] = await Promise.all([
    fetchAllPages((from, to) =>
      client.from("discord_servers").select(WITH_SETTINGS).is("removed_at", null).order("guild_id").range(from, to),
    ),
    listActiveServerIds(client),
  ]);
  const servers = await withBroadcasters(client, rows);
  return servers.map((open) => ({ state: active.has(open.server.guild_id) ? "active" : "ended", ...open }));
}

async function listServers(client: DBClient, userId?: string): Promise<ListedDiscordServer[]> {
  const [rows, active] = await Promise.all([
    fetchAllPages((from, to) => {
      const servers = client.from("discord_servers").select("*");
      return (userId ? servers.eq("user_id", userId) : servers)
        .order("created_at", { ascending: true })
        .order("guild_id")
        .range(from, to);
    }),
    listActiveServerIds(client),
  ]);
  return rows.map((server) => ({
    state: active.has(server.guild_id) ? "active" : server.removed_at ? "removed" : "ended",
    server,
  }));
}

/** An account's servers, the first one added on top, also those the bot has left. */
export const listServersOfUser = (client: DBClient, userId: string): Promise<ListedDiscordServer[]> =>
  listServers(client, userId);

/** Every streamer's server, for staff. */
export const listAllServers = (client: DBClient): Promise<ListedDiscordServer[]> => listServers(client);

// ---------------------------------------------------------------------------
// Who has a server, and whether the bot is in it
// ---------------------------------------------------------------------------

/**
 *   linked             the server is theirs (new, or theirs already)
 *   own_other_account  the bot works there for another account: refuse
 *   needs_cleanup      another account had it. Delete its ticket files and its
 *                      data (deleteServerData with onlyIfGone), then link again
 *   blocked            staff switched the bot off for this server
 */
export type LinkServerResult = "linked" | "own_other_account" | "needs_cleanup" | "blocked";

export interface ServerLink {
  guildId: string;
  userId: string;
  name: string;
  iconHash: string | null;
  /** The Discord account that added the bot. The server ends when it can no longer manage it. */
  addedByDiscordUserId: string;
}

/**
 * Gives a server to an account. Check first with Discord that this person may
 * manage it, and that it isn't StreamWizard's own server: the database knows
 * neither. One server too many for the plan throws (isDiscordLimitError).
 */
export async function linkServer(client: DBClient, link: ServerLink): Promise<LinkServerResult> {
  const { data, error } = await client.rpc("link_discord_server", {
    p_guild_id: link.guildId,
    p_user_id: link.userId,
    p_name: link.name,
    p_added_by_discord_user_id: link.addedByDiscordUserId,
    p_icon_hash: link.iconHash ?? undefined,
  });
  if (error) throw error;
  return data as LinkServerResult;
}

/**
 * The bot is in the server again without our own page, for example through
 * Discord's own button. The server goes on for the account that had it, with
 * its posting points moved to now. "unknown": no account had it, or whoever
 * added the bot deleted theirs, so there is nobody to check for access. The bot
 * leaves then. The person that added the bot stays the one to check for access,
 * so check it right after.
 */
export async function markServerReturned(
  client: DBClient,
  { guildId, name, iconHash }: Pick<ServerLink, "guildId" | "name" | "iconHash">,
): Promise<LinkServerResult | "unknown"> {
  const server = await getServer(client, guildId);
  if (!server?.added_by_discord_user_id) return "unknown";
  return linkServer(client, {
    guildId,
    userId: server.user_id,
    name,
    iconHash,
    addedByDiscordUserId: server.added_by_discord_user_id,
  });
}

/** The bot left or was removed. False when that was known already, or it isn't a streamer's server. */
export async function markServerRemoved(client: DBClient, guildId: string): Promise<boolean> {
  const { data, error } = await client
    .from("discord_servers")
    .update({ removed_at: new Date().toISOString() })
    .eq("guild_id", guildId)
    .is("removed_at", null)
    .select("guild_id");
  if (error) throw error;
  return data.length > 0;
}

/** After a rename or a new icon in Discord. */
export async function updateServerDetails(
  client: DBClient,
  guildId: string,
  { name, iconHash }: Pick<ServerLink, "name" | "iconHash">,
): Promise<void> {
  const { error } = await client.from("discord_servers").update({ name, icon_hash: iconHash }).eq("guild_id", guildId);
  if (error) throw error;
}

/**
 * Moves the posting points of a server to now: a server that starts again
 * doesn't post what happened in the meantime. Call it before the change that
 * makes the server active.
 */
export async function restartPosting(client: DBClient, guildId: string): Promise<void> {
  const { error } = await client.rpc("restart_discord_posting", { p_guild_id: guildId });
  if (error) throw error;
}

/**
 * Whether the account that added the bot can still manage the server. Only
 * call it with an answer from Discord: a question that failed says nothing.
 * Returns whether this changed anything. Without somebody who added the bot
 * access stays lost: only linkServer() gives such a server back.
 */
export async function setAccessLost(client: DBClient, guildId: string, lost: boolean): Promise<boolean> {
  const server = await getServer(client, guildId);
  if (!server || (server.access_lost_at !== null) === lost) return false;
  if (!lost && server.added_by_discord_user_id === null) return false;
  if (!lost) await restartPosting(client, guildId);

  const { error } = await client
    .from("discord_servers")
    .update({ access_lost_at: lost ? new Date().toISOString() : null })
    .eq("guild_id", guildId);
  if (error) throw error;
  return true;
}

/**
 * After an account got its plan or its access back: its servers go on from
 * now. The clean-up (syncEndedServers) does the same for a change nobody saw.
 */
export async function restartServersOfUser(client: DBClient, userId: string): Promise<void> {
  const { data, error } = await client
    .from("discord_servers")
    .select("guild_id")
    .eq("user_id", userId)
    .is("removed_at", null);
  if (error) throw error;
  for (const { guild_id: guildId } of data) await restartServer(client, guildId);
}

/** One server that may start things again. */
export async function restartServer(client: DBClient, guildId: string): Promise<void> {
  await restartPosting(client, guildId);
  const { error } = await client.from("discord_servers").update({ ended_at: null }).eq("guild_id", guildId);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Staff's off switch
// ---------------------------------------------------------------------------

/** The block on a server, or null. It outlives the server's data and its owner. */
export async function getServerBlock(client: DBClient, guildId: string): Promise<DiscordServerBlock | null> {
  const { data, error } = await client.from("discord_blocked_servers").select("*").eq("guild_id", guildId).maybeSingle();
  if (error) throw error;
  return data;
}

/** Newest first. */
export async function listBlockedServers(client: DBClient): Promise<DiscordServerBlock[]> {
  const { data, error } = await client
    .from("discord_blocked_servers")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data;
}

/** Works for any server, also one no streamer has added. Blocking again changes the reason. */
export async function blockServer(
  client: DBClient,
  { guildId, blockedBy, reason }: { guildId: string; blockedBy: string; reason: string },
): Promise<void> {
  const { error } = await client
    .from("discord_blocked_servers")
    .upsert({ guild_id: guildId, blocked_by: blockedBy, reason }, { onConflict: "guild_id" });
  if (error) throw error;
}

export async function unblockServer(client: DBClient, guildId: string): Promise<void> {
  await restartPosting(client, guildId);
  const { error } = await client.from("discord_blocked_servers").delete().eq("guild_id", guildId);
  if (error) throw error;
}
