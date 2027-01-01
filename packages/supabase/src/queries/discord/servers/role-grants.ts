import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { isDuplicateRow } from "../../../lib/discord-posts";
import { fetchAllPages } from "../../../lib/fetch-all-pages";
import { readByIds } from "../../../lib/read-by-ids";
import { OPEN_GRANT_STATES, UNFINISHED_GRANT_STATES } from "../../../lib/role-grant-rows";
import type { DiscordRoleRule } from "./role-rules";

type DBClient = SupabaseClient<Database>;
type Grants = Database["public"]["Tables"]["discord_role_grants"];

export type DiscordRoleGrant = Grants["Row"];
export type RoleGrantSource = "live" | "twitch" | "reward" | "workflow" | "birthday";

// Roles we give in streamers' servers: one row per person, role and reason.
// Whoever has a reason asks for the role here and ends it here. The calls to
// Discord are the worker's (role-grant-worker.ts), and people who leave or come
// back are in role-grant-members.ts. The states are explained in the migration
// that makes the table.

const DAY_MS = 86_400_000;
/** The longest a role can be given for; the table's check. */
export const ROLE_GRANT_DAYS_MAX = 365;

const daysAfter = (from: Date, days: number) => new Date(from.getTime() + days * DAY_MS).toISOString();

// ---------------------------------------------------------------------------
// Asking for a role
// ---------------------------------------------------------------------------

type RoleRequest = Pick<Grants["Insert"], "guild_id" | "discord_user_id" | "role_id" | "source" | "source_key"> &
  Partial<Pick<Grants["Insert"], "twitch_user_id" | "rule_id">>;
type KnownGrant = Pick<DiscordRoleGrant, "id" | "source_key" | "state">;

const isOpen = (grant: KnownGrant | undefined) => grant !== undefined && OPEN_GRANT_STATES.includes(grant.state);

/**
 * Asks for roles that last as long as their reason does. `known` holds the
 * rows there are for these reasons: an open one stays as it is, one that ended
 * is opened again.
 */
async function requestRoles(client: DBClient, requests: RoleRequest[], known: KnownGrant[]): Promise<void> {
  const byKey = new Map(known.map((grant) => [grant.source_key, grant]));
  const missing = requests.filter((request) => !isOpen(byKey.get(request.source_key)));
  const ended = missing.flatMap((request) => byKey.get(request.source_key)?.id ?? []);

  // About to come off: it stays on, and it is still a role we gave.
  await readByIds(ended, (ids) =>
    client
      .from("discord_role_grants")
      .update({ state: "give", attempts: 0, next_attempt_at: new Date().toISOString() })
      .in("id", ids)
      .eq("state", "take")
      .select("id"),
  );
  await readByIds(ended, (ids) =>
    client.from("discord_role_grants").delete().in("id", ids).eq("state", "done").select("id"),
  );

  if (missing.length === 0) return;
  const { error } = await client.from("discord_role_grants").upsert(
    missing.map((request) => ({ ...request, state: "give" })),
    { onConflict: "source_key", ignoreDuplicates: true },
  );
  if (error) throw error;
}

export interface LiveRoleRequest {
  guildId: string;
  streamId: string;
  discordUserId: string;
  roleId: string;
}

/** The role for being live. Take it back with endRoleGrants({ guildId, sources: ["live"] }). */
export async function requestLiveRole(
  client: DBClient,
  { guildId, streamId, discordUserId, roleId }: LiveRoleRequest,
): Promise<void> {
  const sourceKey = `live:${guildId}:${streamId}:${roleId}`;
  const { data, error } = await client
    .from("discord_role_grants")
    .select("id, source_key, state")
    .eq("source_key", sourceKey)
    .maybeSingle();
  if (error) throw error;
  await requestRoles(
    client,
    [{ guild_id: guildId, discord_user_id: discordUserId, role_id: roleId, source: "live", source_key: sourceKey }],
    data ? [data] : [],
  );
}

export interface TwitchRoleAnswer {
  rule: Pick<DiscordRoleRule, "id" | "role_id">;
  discordUserId: string;
  twitchUserId: string;
  /** What Twitch said. Leave the answer out when Twitch couldn't be asked: that takes nothing away. */
  applies: boolean;
}

/** Gives and takes back the follower, subscriber, VIP and moderator roles of a server, by what Twitch just answered. */
export async function applyTwitchAnswers(
  client: DBClient,
  guildId: string,
  answers: TwitchRoleAnswer[],
): Promise<void> {
  const rows = await readByIds(
    answers.map((answer) => answer.discordUserId),
    async (ids) => ({
      data: await fetchAllPages((from, to) =>
        client
          .from("discord_role_grants")
          .select("id, source_key, state")
          .eq("guild_id", guildId)
          .eq("source", "twitch")
          .in("discord_user_id", ids)
          .order("id")
          .range(from, to),
      ),
      error: null,
    }),
  );

  const answered = new Set<string>();
  const wanted = new Map<string, RoleRequest>();
  for (const { rule, discordUserId, twitchUserId, applies } of answers) {
    const reason = `twitch:${rule.id}:${discordUserId}`;
    answered.add(reason);
    if (!applies) continue;
    const sourceKey = `${reason}:${rule.role_id}`;
    wanted.set(sourceKey, {
      guild_id: guildId,
      discord_user_id: discordUserId,
      twitch_user_id: twitchUserId,
      role_id: rule.role_id,
      source: "twitch",
      rule_id: rule.id,
      source_key: sourceKey,
    });
  }
  await requestRoles(client, [...wanted.values()], rows);

  // Also a grant for the role the rule had before.
  const over = rows.filter(
    (row) =>
      isOpen(row) &&
      !wanted.has(row.source_key) &&
      answered.has(row.source_key.slice(0, row.source_key.lastIndexOf(":"))),
  );
  if (over.length === 0) return;
  const { error } = await client.rpc("end_discord_grants", { p_ids: over.map((row) => row.id) });
  if (error) throw error;
}

export interface RewardRedemption {
  redemptionId: string;
  rule: Pick<DiscordRoleRule, "id">;
  twitchUserId: string;
}

/**
 * The role of a channel point reward. The viewer gets it once they are linked
 * and in the server, within 30 days. Redeeming again while it is open adds the
 * days to it ("extended"). "duplicate": this redemption was counted already.
 * When it throws nothing was counted, so the same redemption can be sent again.
 */
export async function redeemRewardRole(
  client: DBClient,
  { redemptionId, rule, twitchUserId }: RewardRedemption,
): Promise<"opened" | "extended" | "duplicate"> {
  const { data, error } = await client.rpc("redeem_discord_reward_role", {
    p_rule_id: rule.id,
    p_redemption_id: redemptionId,
    p_twitch_user_id: twitchUserId,
  });
  if (error) throw error;
  return data as "opened" | "extended" | "duplicate";
}

export interface WorkflowRoleRequest {
  guildId: string;
  runId: string;
  stepId: string;
  roleId: string;
  /** How long the role stays, 365 at most. Null: until something ends it. */
  days: number | null;
  /** Somebody who is in the server, or a Twitch account that isn't linked yet and waits for that. */
  person: { discordUserId: string } | { twitchUserId: string; waitDays: number };
}

/** The role a workflow step gives. False when this step of this run asked for it before: a retry gives it once. */
export async function requestWorkflowRole(
  client: DBClient,
  { guildId, runId, stepId, roleId, days, person }: WorkflowRoleRequest,
  now = new Date(),
): Promise<boolean> {
  const { error } = await client.from("discord_role_grants").insert({
    guild_id: guildId,
    role_id: roleId,
    source: "workflow",
    source_key: `workflow:${runId}:${stepId}`,
    grant_days: days,
    ...("discordUserId" in person
      ? { state: "give", discord_user_id: person.discordUserId }
      : { state: "waiting", twitch_user_id: person.twitchUserId, give_before: daysAfter(now, person.waitDays) }),
  });
  if (error && !isDuplicateRow(error)) throw error;
  return error === null;
}

/** How long a birthday role stays. */
const BIRTHDAY_MS = DAY_MS;

export interface BirthdayRoleRequest {
  guildId: string;
  discordUserIds: string[];
  roleId: string;
  year: number;
}

/** The role for somebody's birthday, for 24 hours from now. Asked again for the same year it changes nothing. */
export async function requestBirthdayRoles(
  client: DBClient,
  { guildId, discordUserIds, roleId, year }: BirthdayRoleRequest,
  now = new Date(),
): Promise<void> {
  if (discordUserIds.length === 0) return;
  const { error } = await client.from("discord_role_grants").upsert(
    discordUserIds.map((discordUserId) => ({
      guild_id: guildId,
      discord_user_id: discordUserId,
      role_id: roleId,
      source: "birthday",
      source_key: `birthday:${guildId}:${discordUserId}:${year}`,
      state: "give",
      expires_at: new Date(now.getTime() + BIRTHDAY_MS).toISOString(),
    })),
    { onConflict: "source_key", ignoreDuplicates: true },
  );
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Ending them
// ---------------------------------------------------------------------------

export interface RoleGrantFilter {
  guildId?: string;
  /** A person is matched by either of their ids. */
  discordUserId?: string;
  twitchUserId?: string;
  roleId?: string;
  ruleId?: string;
  sources?: RoleGrantSource[];
}

/**
 * Ends every open grant that matches all of these; name at least a server, a
 * person or a rule. The worker then takes off the roles we gave. For a switch
 * that goes off, a stream that ends, a workflow that takes a role away, a
 * server that ended. Returns how many.
 */
export async function endRoleGrants(client: DBClient, filter: RoleGrantFilter): Promise<number> {
  const { data, error } = await client.rpc("end_discord_role_grants", {
    p_guild_id: filter.guildId,
    p_discord_user_id: filter.discordUserId,
    p_twitch_user_id: filter.twitchUserId,
    p_role_id: filter.roleId,
    p_rule_id: filter.ruleId,
    p_sources: filter.sources,
  });
  if (error) throw error;
  return data;
}

/** The role was deleted in Discord, so nobody has it any more. */
export async function closeDeletedRoleGrants(client: DBClient, guildId: string, roleId: string): Promise<void> {
  const { error } = await client
    .from("discord_role_grants")
    .update({ state: "done" })
    .eq("guild_id", guildId)
    .eq("role_id", roleId)
    .in("state", UNFINISHED_GRANT_STATES);
  if (error) throw error;
}
