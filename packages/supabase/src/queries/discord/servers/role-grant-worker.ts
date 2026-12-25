import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { readByIds } from "../../../lib/read-by-ids";
import { changeRoleGrant } from "../../../lib/role-grant-rows";
import type { DiscordRoleGrant } from "./role-grants";
import { isServerActive } from "./servers";

type DBClient = SupabaseClient<Database>;

// What rest-api's worker does with the grants of role-grants.ts. For each one
// it claimed:
//
//   give: read the member's roles, markRoleChanges(), startGivingRole(), put
//         the role on, finishGivingRole()
//   take: when isRoleStillWanted() only postponeRoleGrants(), else
//         markRoleChanges(), take the role off, finishTakingRole()
//
// When Discord refuses to put it on: noteRefusedRole(). When it refuses or
// doesn't answer: postponeRoleGrants(). When the member is gone:
// releaseLeaverGrants(). When the role is gone: closeDeletedRoleGrants().

/** A grant to work on. Its member is always known. */
export type ClaimedRoleGrant = DiscordRoleGrant & { state: "give" | "take"; discord_user_id: string };

const DAY_MS = 86_400_000;

/**
 * Takes the roles that have to be put on or taken off, `perServer` of one
 * server at most. It first moves on the grants whose moment has come: somebody
 * linked and is in the server, or the time is up. A claim that isn't finished
 * or postponed comes back after 5 minutes.
 */
export async function claimRoleGrants(
  client: DBClient,
  { limit = 50, perServer = 25 }: { limit?: number; perServer?: number } = {},
): Promise<ClaimedRoleGrant[]> {
  const { data, error } = await client
    .rpc("claim_discord_role_grants", { p_limit: limit, p_per_server: perServer })
    // The table's checks hold both, which the generator can't know.
    .overrideTypes<ClaimedRoleGrant[], { merge: false }>();
  if (error) throw error;
  return data;
}

/** Our grants for this role on this member, this one included. */
const grantsOfRole = (client: DBClient, grant: ClaimedRoleGrant) =>
  client
    .from("discord_role_grants")
    .select("state")
    .eq("guild_id", grant.guild_id)
    .eq("discord_user_id", grant.discord_user_id)
    .eq("role_id", grant.role_id);

/**
 * Whether the role has to stay on: for another reason, or for this one again.
 * Ask right before taking it off. A role that is still to be given doesn't
 * count in a server that ended, because nothing is given there.
 */
export async function isRoleStillWanted(client: DBClient, grant: ClaimedRoleGrant): Promise<boolean> {
  const { data, error } = await grantsOfRole(client, grant).in("state", ["give", "active"]);
  if (error) throw error;
  if (data.some(({ state }) => state === "active")) return true;
  return data.length > 0 && (await isServerActive(client, grant.guild_id));
}

/** Also through this grant itself: on a second try the role can be on because of the first. */
async function gaveRoleBefore(client: DBClient, grant: ClaimedRoleGrant): Promise<boolean> {
  const { data, error } = await grantsOfRole(client, grant)
    .eq("already_had", false)
    .in("state", ["give", "active", "take"])
    .limit(1);
  if (error) throw error;
  return data.length > 0;
}

/**
 * Call it before the role is put on, with whether the member has the role at
 * this moment. A role they have and we didn't give is never ours to take.
 * Answers the grant to hand to finishGivingRole(), or null when it ended in
 * the meantime: don't give the role.
 */
export async function startGivingRole(
  client: DBClient,
  grant: ClaimedRoleGrant,
  hasRole: boolean,
): Promise<ClaimedRoleGrant | null> {
  const alreadyHad = hasRole && !(await gaveRoleBefore(client, grant));
  const started = await changeRoleGrant(client, grant, ["give"], () => ({ already_had: alreadyHad }));
  if (!started) await releaseClaim(client, grant);
  return started as ClaimedRoleGrant | null;
}

/**
 * Discord refused to put the role on, so it isn't ours: when somebody gives it
 * by hand before our next try, it is theirs. Not after a request without an
 * answer, because then the role can be on.
 */
export async function noteRefusedRole(client: DBClient, grant: ClaimedRoleGrant): Promise<void> {
  await changeRoleGrant(client, grant, ["give", "take"], ({ state }) =>
    state === "take" ? { state: "done", claimed_at: null } : { already_had: null },
  );
}

/**
 * The role is on. Its days start now, unless they were running already. False:
 * the grant ended in the meantime, and the role comes off again.
 */
export async function finishGivingRole(client: DBClient, grant: ClaimedRoleGrant, now = new Date()): Promise<boolean> {
  const active = await changeRoleGrant(client, grant, ["give"], ({ expires_at, grant_days }) => ({
    state: "active",
    expires_at:
      expires_at ?? (grant_days === null ? null : new Date(now.getTime() + grant_days * DAY_MS).toISOString()),
    attempts: 0,
    claimed_at: null,
  }));
  if (!active) await releaseClaim(client, grant);
  return active !== null;
}

/** The role is off. False: it is wanted again since, and is put back on. */
export async function finishTakingRole(client: DBClient, grant: ClaimedRoleGrant): Promise<boolean> {
  // The role is off for the others too: one that is still to be given can have
  // put it on in a try without an answer. When somebody gives it by hand now, it is theirs.
  const { error } = await client
    .from("discord_role_grants")
    .update({ already_had: null })
    .eq("guild_id", grant.guild_id)
    .eq("discord_user_id", grant.discord_user_id)
    .eq("role_id", grant.role_id)
    .eq("state", "give")
    .eq("already_had", false)
    .is("claimed_at", null);
  if (error) throw error;
  const done = await changeRoleGrant(client, grant, ["take"], () => ({ state: "done", claimed_at: null }));
  if (!done) await releaseClaim(client, grant);
  return done !== null;
}

/**
 * Somebody else decided about the grant while we worked on it. The next round
 * does what they want, without waiting for our claim to go stale.
 */
async function releaseClaim(client: DBClient, grant: ClaimedRoleGrant): Promise<void> {
  if (grant.claimed_at === null) return;
  const { error } = await client
    .from("discord_role_grants")
    .update({ claimed_at: null })
    .eq("id", grant.id)
    .eq("claimed_at", grant.claimed_at);
  if (error) throw error;
}

/** Gives claimed grants back, to be claimed again from `at`. */
export async function postponeRoleGrants(client: DBClient, grantIds: string[], at: Date): Promise<void> {
  await readByIds(grantIds, (ids) =>
    client
      .from("discord_role_grants")
      .update({ next_attempt_at: at.toISOString(), claimed_at: null })
      .in("id", ids)
      .select("id"),
  );
}

/** Leaves every role of a server alone until `at`: for when Discord lets us change none of them. */
export async function pauseServerRoleGrants(client: DBClient, guildId: string, at: Date): Promise<void> {
  const { error } = await client
    .from("discord_role_grants")
    .update({ next_attempt_at: at.toISOString(), claimed_at: null })
    .eq("guild_id", guildId)
    .in("state", ["give", "take"]);
  if (error) throw error;
}

/**
 * The same for one role: for when it may not be given or taken off, but others
 * in the server can. Thousands of people can wait for that role, and each round
 * only takes a few grants of one server. `state` keeps the two apart, because a
 * role that may no longer be given still has to come off.
 */
export async function pauseRoleGrantsOf(
  client: DBClient,
  { guildId, roleId, state }: { guildId: string; roleId: string; state: "give" | "take" },
  at: Date,
): Promise<void> {
  const { error } = await client
    .from("discord_role_grants")
    .update({ next_attempt_at: at.toISOString(), claimed_at: null })
    .eq("guild_id", guildId)
    .eq("role_id", roleId)
    .eq("state", state);
  if (error) throw error;
}
