import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { readActiveServerIdsOfUser } from "../../../lib/active-servers-of-user";
import { fetchAllPages } from "../../../lib/fetch-all-pages";
import { missingFromMembers } from "../../../lib/member-list";
import { readByIds } from "../../../lib/read-by-ids";

type DBClient = SupabaseClient<Database>;

export type DiscordViewerLink = Database["public"]["Tables"]["discord_viewer_links"]["Row"];
/** A linked viewer in one server, whose Twitch status has to be looked at. */
export type ClaimedServerViewer = Database["public"]["Functions"]["claim_discord_server_viewers"]["Returns"][number];

// Viewers who linked their Twitch account to their Discord account, and in
// which streamers' servers they are. The pair is personal data: one server
// never learns it from here unless the person is in it (findLinkedViewer).
// Service role only.

/** One of the two accounts of a person. */
export type ViewerAccount = { discordUserId: string } | { twitchUserId: string };

const accountColumn = (account: ViewerAccount) =>
  "discordUserId" in account
    ? ({ column: "discord_user_id", id: account.discordUserId } as const)
    : ({ column: "twitch_user_id", id: account.twitchUserId } as const);

// ---------------------------------------------------------------------------
// The link
// ---------------------------------------------------------------------------

export interface ViewerLinkInput {
  discordUserId: string;
  twitchUserId: string;
  twitchLogin: string;
  twitchDisplayName: string;
}

/**
 * Links two accounts the person just proved are theirs. An older link of
 * either one ends as in unlinkViewer(). False when they were linked already:
 * only the names are refreshed. After a new link the bot adds the servers the
 * person is in (addServerViewer).
 */
export async function linkViewer(client: DBClient, link: ViewerLinkInput): Promise<boolean> {
  const { data, error } = await client.rpc("link_discord_viewer", {
    p_discord_user_id: link.discordUserId,
    p_twitch_user_id: link.twitchUserId,
    p_twitch_login: link.twitchLogin,
    p_twitch_display_name: link.twitchDisplayName,
  });
  if (error) throw error;
  return data;
}

/** Ends a link and takes back the roles it brought, in every server. False when there was none. */
export async function unlinkViewer(client: DBClient, account: ViewerAccount): Promise<boolean> {
  const { column, id } = accountColumn(account);
  const { data, error } = await client.rpc("unlink_discord_viewer", { [`p_${column}`]: id });
  if (error) throw error;
  return data;
}

/**
 * The link of an account, wherever the person is. Only to show it to that
 * person. For a streamer or their workflow, use findLinkedViewer().
 */
export async function getViewerLink(client: DBClient, account: ViewerAccount): Promise<DiscordViewerLink | null> {
  const { column, id } = accountColumn(account);
  const { data, error } = await client.from("discord_viewer_links").select("*").eq(column, id).maybeSingle();
  if (error) throw error;
  return data;
}

export type LinkedViewer = Pick<
  DiscordViewerLink,
  "discord_user_id" | "twitch_user_id" | "twitch_login" | "twitch_display_name"
> & {
  /** This account's active servers the person is in. */
  guildIds: string[];
};

/**
 * Who a Twitch or Discord account belongs to, as far as this streamer may
 * know: only people in one of the servers of `userId` that may start things.
 * Somebody who linked but isn't there gets the same null as somebody who
 * never linked.
 */
export async function findLinkedViewer(
  client: DBClient,
  userId: string,
  account: ViewerAccount,
): Promise<LinkedViewer | null> {
  const guildIds = await readActiveServerIdsOfUser(client, userId);
  if (guildIds.length === 0) return null;

  const { column, id } = accountColumn(account);
  const { data, error } = await client
    .from("discord_server_viewers")
    .select("guild_id, discord_viewer_links!inner(discord_user_id, twitch_user_id, twitch_login, twitch_display_name)")
    .in("guild_id", guildIds)
    .eq(`discord_viewer_links.${column}`, id)
    .order("guild_id");
  if (error) throw error;
  const first = data[0];
  return first ? { ...first.discord_viewer_links, guildIds: data.map((row) => row.guild_id) } : null;
}

// ---------------------------------------------------------------------------
// Which servers a linked viewer is in
// ---------------------------------------------------------------------------

/**
 * Somebody joined a server, or linked while they were in it. Their Twitch
 * status is looked at in the next round. False when they aren't linked.
 */
export async function addServerViewer(client: DBClient, guildId: string, discordUserId: string): Promise<boolean> {
  if (!(await getViewerLink(client, { discordUserId }))) return false;
  const { error } = await client
    .from("discord_server_viewers")
    .upsert(
      { guild_id: guildId, discord_user_id: discordUserId },
      { onConflict: "guild_id,discord_user_id", ignoreDuplicates: true },
    );
  if (error) throw error;
  return true;
}

/** How many linked viewers are in a server, as far as the bot has seen them. */
export async function countServerViewers(client: DBClient, guildId: string): Promise<number> {
  const { count, error } = await client
    .from("discord_server_viewers")
    .select("discord_user_id", { count: "exact", head: true })
    .eq("guild_id", guildId);
  if (error) throw error;
  return count ?? 0;
}

/** So a big server's member list isn't one request of several megabytes. */
const MEMBERS_PER_REQUEST = 10_000;

/** Which of these Discord accounts are linked. For a member list of any length. */
async function linkedAmong(client: DBClient, discordUserIds: string[]): Promise<string[]> {
  const linked: string[] = [];
  for (let from = 0; from < discordUserIds.length; from += MEMBERS_PER_REQUEST) {
    const { data, error } = await client.rpc("linked_discord_users", {
      p_discord_user_ids: discordUserIds.slice(from, from + MEMBERS_PER_REQUEST),
    });
    if (error) throw error;
    linked.push(...data);
  }
  return linked;
}

/** Somebody left a server. Their roles are up to releaseLeaverGrants(). */
export async function removeServerViewer(client: DBClient, guildId: string, discordUserId: string): Promise<void> {
  const { error } = await client
    .from("discord_server_viewers")
    .delete()
    .eq("guild_id", guildId)
    .eq("discord_user_id", discordUserId);
  if (error) throw error;
}

/**
 * Brings the linked viewers of a server in line with its whole member list,
 * for the joins, links and leaves nobody saw. `askedAt` is when Discord was
 * asked for it: somebody who came in after that stays. Answers who was added
 * and who had left. Throws on an empty list, which can only be one that didn't
 * load.
 */
export async function syncServerViewers(
  client: DBClient,
  guildId: string,
  memberIds: string[],
  askedAt: Date,
): Promise<{ joined: string[]; left: string[] }> {
  const rows = await fetchAllPages((from, to) =>
    client
      .from("discord_server_viewers")
      .select("discord_user_id, created_at")
      .eq("guild_id", guildId)
      .order("discord_user_id")
      .range(from, to),
  );
  const known = new Set(rows.map((row) => row.discord_user_id));
  const before = rows.filter((row) => Date.parse(row.created_at) < askedAt.getTime());
  const left = missingFromMembers(
    before.map((row) => row.discord_user_id),
    memberIds,
  );

  const joined = await linkedAmong(
    client,
    memberIds.filter((id) => !known.has(id)),
  );

  if (joined.length > 0) {
    const { error } = await client.from("discord_server_viewers").upsert(
      joined.map((discordUserId) => ({ guild_id: guildId, discord_user_id: discordUserId })),
      { onConflict: "guild_id,discord_user_id", ignoreDuplicates: true },
    );
    if (error) throw error;
  }
  await readByIds(left, (ids) =>
    client
      .from("discord_server_viewers")
      .delete()
      .eq("guild_id", guildId)
      .in("discord_user_id", ids)
      .select("guild_id"),
  );
  return { joined, left };
}

// ---------------------------------------------------------------------------
// Looking at their Twitch status, for rest-api's job
// ---------------------------------------------------------------------------

/**
 * Takes viewers whose Twitch status has to be looked at, `perServer` of one
 * server at most, from servers with a rule for followers, subs, VIPs or
 * moderators. Finish them with finishViewerChecks(), also when Twitch didn't
 * answer: a claim that isn't finished comes back after 5 minutes.
 */
export async function claimServerViewers(
  client: DBClient,
  { limit = 500, perServer = 100 }: { limit?: number; perServer?: number } = {},
): Promise<ClaimedServerViewer[]> {
  const { data, error } = await client.rpc("claim_discord_server_viewers", { p_limit: limit, p_per_server: perServer });
  if (error) throw error;
  return data;
}

/** Done with these viewers of one server, until `nextCheckAt`. */
export async function finishViewerChecks(
  client: DBClient,
  guildId: string,
  discordUserIds: string[],
  nextCheckAt: Date,
): Promise<void> {
  await readByIds(discordUserIds, (ids) =>
    client
      .from("discord_server_viewers")
      .update({ next_check_at: nextCheckAt.toISOString(), claimed_at: null })
      .eq("guild_id", guildId)
      .in("discord_user_id", ids)
      .select("guild_id"),
  );
}

/**
 * Looks at every linked viewer of a server at `at`: now after a rule changed
 * or the switch went on, later when nobody can be asked about at the moment.
 */
export async function rescheduleViewerChecks(client: DBClient, guildId: string, at: Date): Promise<void> {
  const { error } = await client
    .from("discord_server_viewers")
    .update({ next_check_at: at.toISOString(), claimed_at: null })
    .eq("guild_id", guildId);
  if (error) throw error;
}
