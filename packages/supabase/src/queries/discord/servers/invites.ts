import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { isDuplicateRow } from "../../../lib/discord-posts";
import { fetchAllPages } from "../../../lib/fetch-all-pages";
import { missingFromMembers } from "../../../lib/member-list";
import { readByIds } from "../../../lib/read-by-ids";

type DBClient = SupabaseClient<Database>;
type Links = Database["public"]["Tables"]["discord_invite_links"];

export type DiscordInviteLink = Links["Row"];
/**
 *   discord    made in Discord itself
 *   dashboard  made on our page
 *   voice      made by a voice channel's owner; counted as one group
 *   vanity     the server's own address
 */
export type InviteSource = "discord" | "dashboard" | "voice" | "vanity";

// Which invite link brings people into a streamer's server. Discord doesn't
// say which link somebody used, so the bot keeps the use count of every link
// (last_uses) and sees at a join which one went up.

/** What Discord says about one invite. */
export interface InviteDetails {
  code: string;
  uses: number;
  channelId: string | null;
  inviterDiscordUserId: string | null;
  /** 0: no limit. */
  maxUses: number | null;
  createdAt: string | null;
  expiresAt: string | null;
}

const linkRow = (guildId: string, invite: InviteDetails) => ({
  guild_id: guildId,
  code: invite.code,
  channel_id: invite.channelId,
  inviter_discord_user_id: invite.inviterDiscordUserId,
  last_uses: invite.uses,
  max_uses: invite.maxUses,
  invite_created_at: invite.createdAt,
  expires_at: invite.expiresAt,
  gone_at: null,
});

// ---------------------------------------------------------------------------
// The links
// ---------------------------------------------------------------------------

/** Every link of a server, newest first. With `onlyOpen`: without the ones that are gone from Discord. */
export async function listInviteLinks(
  client: DBClient,
  guildId: string,
  { onlyOpen = false }: { onlyOpen?: boolean } = {},
): Promise<DiscordInviteLink[]> {
  return fetchAllPages((from, to) => {
    const links = client.from("discord_invite_links").select("*").eq("guild_id", guildId);
    return (onlyOpen ? links.is("gone_at", null) : links)
      .order("created_at", { ascending: false })
      .order("code")
      .range(from, to);
  });
}

export interface InviteSnapshot {
  /** Every invite the server has right now. */
  invites: InviteDetails[];
  /** The server's own address. Null: it has none. Leave it out when Discord wasn't asked, or didn't answer. */
  vanity?: { code: string; uses: number } | null;
  /** When Discord was asked. A link that was saved after that isn't missing, it is new. */
  askedAt: Date;
}

/**
 * Saves what Discord just said about all links of a server: new ones are
 * added, the counts are updated and the ones that are no longer there are
 * marked as gone. A link keeps its name and where it came from.
 */
export async function saveInviteSnapshot(
  client: DBClient,
  guildId: string,
  { invites, vanity, askedAt }: InviteSnapshot,
): Promise<void> {
  const known = new Map((await listInviteLinks(client, guildId)).map((link) => [link.code, link]));

  const added = invites.filter((invite) => !known.has(invite.code)).map((invite) => linkRow(guildId, invite));
  // Nothing else about a link can change.
  const counted = invites
    .filter((invite) => {
      const link = known.get(invite.code);
      return link && (link.last_uses !== invite.uses || link.gone_at !== null);
    })
    .map((invite) => ({ guild_id: guildId, code: invite.code, last_uses: invite.uses, gone_at: null }));
  const own = vanity
    ? [{ guild_id: guildId, code: vanity.code, source: "vanity", last_uses: vanity.uses, gone_at: null }]
    : [];

  // One write each: rows of one write need the same columns.
  for (const rows of [added, counted, own]) {
    if (rows.length === 0) continue;
    const { error } = await client.from("discord_invite_links").upsert(rows, { onConflict: "guild_id,code" });
    if (error) throw error;
  }

  const here = new Set([...invites.map((invite) => invite.code), ...own.map((link) => link.code)]);
  const gone = [...known.values()].filter(
    (link) =>
      link.gone_at === null &&
      !here.has(link.code) &&
      Date.parse(link.updated_at) < askedAt.getTime() &&
      (link.source !== "vanity" || vanity !== undefined),
  );
  await markGone(
    client,
    guildId,
    gone.map((link) => link.code),
    askedAt,
  );
}

async function markGone(client: DBClient, guildId: string, codes: string[], at: Date): Promise<void> {
  await readByIds(codes, (some) =>
    client
      .from("discord_invite_links")
      .update({ gone_at: at.toISOString() })
      .eq("guild_id", guildId)
      .in("code", some)
      .is("gone_at", null)
      .select("code"),
  );
}

/**
 * Saves one new link. `source` and `name` are for the ones we make ourselves:
 * Discord also tells the bot about those, and that save leaves both as they are.
 */
export async function saveInviteLink(
  client: DBClient,
  guildId: string,
  invite: InviteDetails,
  own?: { source: "dashboard" | "voice"; name?: string },
): Promise<void> {
  const { error } = await client
    .from("discord_invite_links")
    .upsert({ ...linkRow(guildId, invite), ...own }, { onConflict: "guild_id,code" });
  if (error) throw error;
}

export async function getInviteLink(client: DBClient, guildId: string, code: string): Promise<DiscordInviteLink | null> {
  const { data, error } = await client
    .from("discord_invite_links")
    .select("*")
    .eq("guild_id", guildId)
    .eq("code", code)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** The link was deleted, ran out or was used up. Who came in through it still counts. */
export const markInviteLinkGone = (client: DBClient, guildId: string, code: string, at = new Date()): Promise<void> =>
  markGone(client, guildId, [code], at);

/** The streamer's own name for a link, up to 60 characters, or null for none. False when there is no such link. */
export async function nameInviteLink(
  client: DBClient,
  guildId: string,
  code: string,
  name: string | null,
): Promise<boolean> {
  const { data, error } = await client
    .from("discord_invite_links")
    .update({ name })
    .eq("guild_id", guildId)
    .eq("code", code)
    .select("code");
  if (error) throw error;
  return data.length > 0;
}

// ---------------------------------------------------------------------------
// Who came in, and who left again
// ---------------------------------------------------------------------------

export interface InviteJoin {
  guildId: string;
  discordUserId: string;
  /** Null: nobody knows which link it was. */
  code: string | null;
  /** When they joined, as Discord gives it with the member: a join that is told twice has the same time. */
  joinedAt: Date;
  /** How many people joined in this very millisecond, this one included. In a raid that happens. */
  sameMoment?: number;
}

/** Counts a join. False when this one was counted already. */
export async function recordInviteJoin(
  client: DBClient,
  { guildId, discordUserId, code, joinedAt, sameMoment = 1 }: InviteJoin,
): Promise<boolean> {
  // A join that comes again (two bots during a deploy) can be of somebody who is
  // gone by now. Their row has no id any more, so only the moment tells: it was
  // counted when there is a row for everybody who joined right then.
  const { data: counted, error: countedError } = await client
    .from("discord_invite_joins")
    .select("left_at")
    .eq("guild_id", guildId)
    .eq("joined_at", joinedAt.toISOString());
  if (countedError) throw countedError;
  if (counted.length >= sameMoment && counted.some((join) => join.left_at !== null)) return false;

  const insert = async () => {
    const { error } = await client
      .from("discord_invite_joins")
      .insert({ guild_id: guildId, discord_user_id: discordUserId, code, joined_at: joinedAt.toISOString() });
    if (error && !isDuplicateRow(error)) throw error;
    return error === null;
  };
  if (await insert()) return true;

  // They are here already by our count: the same join again, or a leave nobody saw.
  const { data: missed, error } = await client
    .from("discord_invite_joins")
    .update(leftAt(joinedAt))
    .eq("guild_id", guildId)
    .eq("discord_user_id", discordUserId)
    .is("left_at", null)
    .lt("joined_at", joinedAt.toISOString())
    .select("id");
  if (error) throw error;
  return missed.length > 0 && (await insert());
}

/** People who came in together and not all through the same link: how many used each link is known, not who used which. */
export interface InviteCrowd {
  /** When each of them joined, exactly as it was saved with recordInviteJoin. */
  joinedAt: Date[];
  /** How many of them each link brought in. Fewer than there are in `joinedAt`: of the rest nobody knows a link. */
  links: ReadonlyMap<string, number>;
}

/**
 * Counts a crowd for its links, after the join of each of them was saved
 * without a code. With one link for all of them, that becomes everybody's own
 * link. False when nothing was saved: they are in a crowd already, or one of
 * these joins isn't there or has a link. Safe to repeat, and two bots that see
 * the same people never count them twice.
 */
export async function recordInviteCrowd(client: DBClient, guildId: string, { joinedAt, links }: InviteCrowd): Promise<boolean> {
  const { data, error } = await client.rpc("save_discord_invite_crowd", {
    p_guild_id: guildId,
    p_joined_at: joinedAt.map((at) => at.toISOString()),
    p_links: Object.fromEntries(links),
  });
  if (error) throw error;
  return data;
}

/**
 * The link somebody came in with, for as long as they are in the server. Null:
 * nobody knows which one it was. Undefined: this join of theirs isn't saved.
 */
export async function getInviteCodeOf(
  client: DBClient,
  { guildId, discordUserId, joinedAt }: Pick<InviteJoin, "guildId" | "discordUserId" | "joinedAt">,
): Promise<string | null | undefined> {
  const { data, error } = await client
    .from("discord_invite_joins")
    .select("code")
    .eq("guild_id", guildId)
    .eq("discord_user_id", discordUserId)
    .eq("joined_at", joinedAt.toISOString())
    .is("left_at", null)
    .maybeSingle();
  if (error) throw error;
  return data?.code;
}

/** Only the count stays of somebody who left, not who it was. */
const leftAt = (at: Date) => ({ left_at: at.toISOString(), discord_user_id: null });

async function recordLeaves(client: DBClient, guildId: string, discordUserIds: string[], at: Date): Promise<number> {
  const left = await readByIds(discordUserIds, (ids) =>
    client
      .from("discord_invite_joins")
      .update(leftAt(at))
      .eq("guild_id", guildId)
      .in("discord_user_id", ids)
      .is("left_at", null)
      // A leave that comes late isn't about somebody who joined again after it.
      .lt("joined_at", at.toISOString())
      .select("id"),
  );
  return left.length;
}

/** Somebody left the server. False when their join wasn't counted. */
export async function recordInviteLeave(
  client: DBClient,
  guildId: string,
  discordUserId: string,
  at = new Date(),
): Promise<boolean> {
  return (await recordLeaves(client, guildId, [discordUserId], at)) > 0;
}

/**
 * Counts everybody who left while the bot was off, by the server's whole
 * member list. `askedAt` is when Discord was asked for it: somebody who joined
 * after that isn't missing. Returns how many left. Throws on an empty list,
 * which can only be one that didn't load.
 */
export async function recordMissedLeaves(
  client: DBClient,
  guildId: string,
  memberIds: string[],
  askedAt: Date,
): Promise<number> {
  const here = await fetchAllPages((from, to) =>
    client
      .from("discord_invite_joins")
      .select("discord_user_id")
      .eq("guild_id", guildId)
      .is("left_at", null)
      .lt("joined_at", askedAt.toISOString())
      .order("id")
      .range(from, to),
  );
  const people = here.flatMap((join) => join.discord_user_id ?? []);
  return recordLeaves(client, guildId, missingFromMembers(people, memberIds), askedAt);
}

// ---------------------------------------------------------------------------
// The numbers
// ---------------------------------------------------------------------------

/**
 * One line of the statistics:
 *   code and source       that link; its name and details are in listInviteLinks()
 *   code, no source       a link we no longer have a row for
 *   no code, "voice"      every link of a voice channel's owner together
 *   neither               joins nobody knows the link of, those of a crowd too
 * All lines together are all joins.
 */
export interface InviteStat {
  code: string | null;
  source: InviteSource | null;
  joined: number;
  /** Without the people in `in_crowds`: nobody knows which of them left. */
  still_here: number;
  /** How many of `joined` came in a crowd (InviteCrowd). */
  in_crowds: number;
}

/** How many people each link brought in since `since` (null: ever) and how many of them are still here. The best one on top. */
export async function getInviteStats(
  client: DBClient,
  guildId: string,
  since: Date | null = null,
): Promise<InviteStat[]> {
  return fetchAllPages((from, to) =>
    client
      .rpc("discord_invite_stats", { p_guild_id: guildId, p_since: since?.toISOString() })
      .order("joined", { ascending: false })
      .order("still_here", { ascending: false })
      .order("code")
      .order("source")
      .range(from, to)
      // The generator can't know that code and source can be null.
      .overrideTypes<InviteStat[], { merge: false }>(),
  );
}
