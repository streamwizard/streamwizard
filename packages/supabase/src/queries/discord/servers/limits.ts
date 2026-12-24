import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";

type DBClient = SupabaseClient<Database>;

export type DiscordPlanLimits = Database["public"]["Tables"]["discord_plan_limits"]["Row"];
export type DiscordLimit = Extract<keyof DiscordPlanLimits, `max_${string}`>;

/** Which server, and whose it is: servers and commands count per account, the rest per server. */
export interface LimitOwner {
  guildId: string;
  userId: string;
}

export interface LimitUsage {
  used: number;
  allowed: number;
}

/** What an account's plan allows: the most generous of their plans that count, or the free row. Service role only. */
export async function getDiscordLimitsForUser(client: DBClient, userId: string): Promise<DiscordPlanLimits> {
  const { data, error } = await client.rpc("discord_limits_for_user", { p_user_id: userId }).single();
  if (error) throw error;
  return data;
}

// The triggers that hold the limits refuse a row with this code and message,
// and the allowed number in the details. The code alone is every other check
// constraint too.
const CHECK_VIOLATION = "23514";
const LIMIT_MESSAGE = /^discord limit reached: (max_\w+)$/;

/** Which limit refused a write and how many it allows, or null for any other error. */
export function readDiscordLimitError(error: unknown): { limit: DiscordLimit; allowed: number } | null {
  if (typeof error !== "object" || error === null) return null;
  const { code, message, details } = error as { code?: unknown; message?: unknown; details?: unknown };
  if (code !== CHECK_VIOLATION || typeof message !== "string") return null;
  const limit = LIMIT_MESSAGE.exec(message)?.[1];
  return limit ? { limit: limit as DiscordLimit, allowed: Number(details) } : null;
}

/** Whether a write was refused because the plan allows no more of them. */
export function isDiscordLimitError(error: unknown): boolean {
  return readDiscordLimitError(error) !== null;
}

const ONLY_COUNT = { count: "exact", head: true } as const;

type CountedTable =
  | "discord_clip_rules"
  | "discord_ticket_panels"
  | "discord_voice_hubs"
  | "discord_built_messages"
  | "discord_message_schedules"
  | "discord_stat_channels";

const allRows =
  (table: CountedTable) =>
  (client: DBClient, { guildId }: LimitOwner) =>
    client.from(table).select("id", ONLY_COUNT).eq("guild_id", guildId);

/** Workflows that start with a slash command. One that is off has no command in Discord. */
const switchedOnCommands = (client: DBClient, userId: string) =>
  client
    .from("workflow_triggers")
    .select("workflow_id, workflows!inner(enabled)", ONLY_COUNT)
    .eq("user_id", userId)
    .eq("event_type", "discord.command_used")
    .eq("workflows.enabled", true);

/** What each limit counts: the same rows as the triggers on those tables. */
const COUNTED: Record<
  DiscordLimit,
  (client: DBClient, owner: LimitOwner) => PromiseLike<{ count: number | null; error: unknown }>
> = {
  max_servers: (client, { userId }) =>
    client.from("discord_servers").select("guild_id", ONLY_COUNT).eq("user_id", userId).is("removed_at", null),
  max_alert_targets: (client, { guildId }) =>
    client.from("discord_alert_targets").select("id", ONLY_COUNT).eq("guild_id", guildId).eq("is_own", false),
  max_clip_rules: allRows("discord_clip_rules"),
  max_reward_roles: (client, { guildId }) =>
    client.from("discord_role_rules").select("id", ONLY_COUNT).eq("guild_id", guildId).eq("kind", "reward"),
  max_ticket_panels: allRows("discord_ticket_panels"),
  max_voice_hubs: allRows("discord_voice_hubs"),
  max_messages: allRows("discord_built_messages"),
  max_message_schedules: allRows("discord_message_schedules"),
  max_stat_channels: allRows("discord_stat_channels"),
  max_commands: (client, { userId }) => switchedOnCommands(client, userId),
};

/** How many of one thing are in use, for "2 of 5" next to the allowed number in the limits. */
export async function countLimitUsage(client: DBClient, owner: LimitOwner, limit: DiscordLimit): Promise<number> {
  const { count, error } = await COUNTED[limit](client, owner);
  if (error) throw error;
  return count ?? 0;
}

/**
 * Switched-on workflows of an account that start with a slash command, not
 * counting `exceptWorkflowId`. Compare with max_commands before a workflow is
 * saved or switched on, to say what to do: the database only refuses it.
 */
export async function countOtherCommands(client: DBClient, userId: string, exceptWorkflowId: string): Promise<number> {
  const { count, error } = await switchedOnCommands(client, userId).neq("workflow_id", exceptWorkflowId);
  if (error) throw error;
  return count ?? 0;
}

/** Every limit with what is in use, for the overview of one server. */
export async function getLimitUsage(
  client: DBClient,
  owner: LimitOwner,
  limits: DiscordPlanLimits,
): Promise<Record<DiscordLimit, LimitUsage>> {
  const names = Object.keys(COUNTED) as DiscordLimit[];
  const usage = await Promise.all(
    names.map(async (name) => [name, { used: await countLimitUsage(client, owner, name), allowed: limits[name] }] as const),
  );
  return Object.fromEntries(usage) as Record<DiscordLimit, LimitUsage>;
}
