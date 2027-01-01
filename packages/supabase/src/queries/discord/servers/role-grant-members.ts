import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { fetchAllPages } from "../../../lib/fetch-all-pages";
import { missingFromMembers } from "../../../lib/member-list";
import { readByIds } from "../../../lib/read-by-ids";
import { UNFINISHED_GRANT_STATES } from "../../../lib/role-grant-rows";

type DBClient = SupabaseClient<Database>;
type Grants = Database["public"]["Tables"]["discord_role_grants"];

// Role grants of people who leave a streamer's server or come back to it.
// Discord takes all roles of somebody who leaves. What they are on Twitch, or
// being live, is asked again when they are back, and a birthday is over. A role from a reward or a
// workflow waits for them, and its days go on. Without an end it waits half a
// year at most: that is how long we keep who they are for it.

const WAITS_FOR_THEM = ["reward", "workflow"];
const OVER_FOR_THEM = ["live", "twitch", "birthday"];

const DAY_MS = 86_400_000;
/** How long a role without an end waits for somebody who left. */
export const LEAVER_WAIT_DAYS = 180;

/** For a grant that is given from the start again. */
const fromTheStart = (now: Date) => ({
  already_had: null,
  attempts: 0,
  claimed_at: null,
  next_attempt_at: now.toISOString(),
});

/** With `changedBefore`: only grants that haven't changed since. */
async function release(
  client: DBClient,
  guildId: string,
  discordUserIds: string[],
  now: Date,
  changedBefore?: Date,
): Promise<void> {
  const change = (
    sources: string[],
    states: string[],
    values: Grants["Update"],
    empty: ("expires_at" | "give_before")[] = [],
  ) =>
    readByIds(discordUserIds, (ids) => {
      let grants = client
        .from("discord_role_grants")
        .update(values)
        .eq("guild_id", guildId)
        .in("discord_user_id", ids)
        .in("source", sources)
        .in("state", states);
      for (const column of empty) grants = grants.is(column, null);
      return (changedBefore ? grants.lt("changed_at", changedBefore.toISOString()) : grants).select("id");
    });
  const waits = { state: "waiting", ...fromTheStart(now) };
  const atMost = new Date(now.getTime() + LEAVER_WAIT_DAYS * DAY_MS).toISOString();

  await change(OVER_FOR_THEM, UNFINISHED_GRANT_STATES, { state: "done" });
  await change(WAITS_FOR_THEM, ["take"], { state: "done" });
  // On its way to them: the time they have to claim it goes on, if it has one.
  await change(WAITS_FOR_THEM, ["give"], { ...waits, give_before: atMost }, ["give_before", "expires_at"]);
  await change(WAITS_FOR_THEM, ["give"], waits);
  // They had it already, so that time is no longer running. Its own end is.
  await change(WAITS_FOR_THEM, ["active"], { ...waits, give_before: atMost }, ["expires_at"]);
  await change(WAITS_FOR_THEM, ["active"], { ...waits, give_before: null });
}

async function resume(client: DBClient, guildId: string, discordUserIds: string[], now: Date): Promise<void> {
  await readByIds(discordUserIds, (ids) =>
    client
      .from("discord_role_grants")
      .update({ state: "give", ...fromTheStart(now) })
      .eq("guild_id", guildId)
      .in("discord_user_id", ids)
      .eq("state", "waiting")
      .or(`expires_at.is.null,expires_at.gt.${now.toISOString()}`)
      .or(`give_before.is.null,give_before.gt.${now.toISOString()}`)
      .select("id"),
  );
}

/**
 * Somebody left the server. Call removeServerViewer() first: while they count
 * as being there, claimRoleGrants() gives them back what now waits for them.
 */
export const releaseLeaverGrants = (
  client: DBClient,
  guildId: string,
  discordUserId: string,
  now = new Date(),
): Promise<void> => release(client, guildId, [discordUserId], now);

/**
 * Somebody joined the server: the roles that waited for this Discord account
 * are given. Call it for everybody: claimRoleGrants() only knows by itself
 * that linked people are back.
 */
export const resumeJoinerGrants = (
  client: DBClient,
  guildId: string,
  discordUserId: string,
  now = new Date(),
): Promise<void> => resume(client, guildId, [discordUserId], now);

/**
 * Does the same for everybody who left or came back while the bot was off, by
 * the server's whole member list. `askedAt` is when Discord was asked for it:
 * a grant that changed after that is newer than the list, and stays. Call
 * syncServerViewers() first. Throws on an empty list, which can only be one
 * that didn't load.
 */
export async function syncMemberGrants(
  client: DBClient,
  guildId: string,
  memberIds: string[],
  askedAt: Date,
  now = new Date(),
): Promise<void> {
  const grants = await fetchAllPages((from, to) =>
    client
      .from("discord_role_grants")
      .select("discord_user_id, state")
      .eq("guild_id", guildId)
      .in("state", UNFINISHED_GRANT_STATES)
      .not("discord_user_id", "is", null)
      .lt("changed_at", askedAt.toISOString())
      .order("id")
      .range(from, to),
  );
  const people = (waiting: boolean) =>
    grants.filter((grant) => (grant.state === "waiting") === waiting).flatMap((grant) => grant.discord_user_id ?? []);

  const members = new Set(memberIds);
  await release(client, guildId, missingFromMembers(people(false), members), now, askedAt);
  await resume(
    client,
    guildId,
    people(true).filter((id) => members.has(id)),
    now,
  );
}
