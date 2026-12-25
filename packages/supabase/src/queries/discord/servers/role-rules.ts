import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { readActiveServerIdsOfUser } from "../../../lib/active-servers-of-user";
import { isDuplicateRow } from "../../../lib/discord-posts";
import { clearProblems } from "./problems";

type DBClient = SupabaseClient<Database>;

export type DiscordRoleRule = Database["public"]["Tables"]["discord_role_rules"]["Row"];

// Which role a streamer's server gives for what somebody is on Twitch, or for
// a channel point reward. Deleting a rule, or giving it another role, takes
// back what it gave: a trigger does that. Every read and write is scoped to
// the guild.

export const ROLE_RULE_KINDS = ["follower", "subscriber", "vip", "moderator", "reward"] as const;
export type RoleRuleKind = (typeof ROLE_RULE_KINDS)[number];
/** Twitch's names for the three tiers. */
export const SUB_TIERS = ["1000", "2000", "3000"] as const;
export type SubTier = (typeof SUB_TIERS)[number];

/** What a rule is about. It stays the same: another reason is another rule. */
export type RoleRuleReason =
  | { kind: Exclude<RoleRuleKind, "subscriber" | "reward"> }
  /** No tier: a sub of any tier. */
  | { kind: "subscriber"; sub_tier: SubTier | null }
  | { kind: "reward"; reward_id: string; reward_title: string };

/** `grant_days` is for rewards only. Null: the role stays. */
export type RoleRuleInput = RoleRuleReason & { role_id: string; grant_days?: number | null };
export type RoleRulePatch = Partial<Pick<DiscordRoleRule, "role_id" | "grant_days" | "reward_title">>;

export async function listRoleRules(client: DBClient, guildId: string): Promise<DiscordRoleRule[]> {
  const { data, error } = await client
    .from("discord_role_rules")
    .select("*")
    .eq("guild_id", guildId)
    .order("created_at", { ascending: true })
    .order("id");
  if (error) throw error;
  return data;
}

export async function getRoleRule(client: DBClient, guildId: string, id: string): Promise<DiscordRoleRule | null> {
  const { data, error } = await client
    .from("discord_role_rules")
    .select("*")
    .eq("guild_id", guildId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * The reward rules of an account's servers that give Twitch roles right now.
 * Only a redemption on that account's own channel may use them.
 */
export async function listActiveRewardRules(client: DBClient, userId: string): Promise<DiscordRoleRule[]> {
  const guildIds = await readActiveServerIdsOfUser(client, userId, "twitch_roles");
  if (guildIds.length === 0) return [];
  const { data, error } = await client
    .from("discord_role_rules")
    .select("*")
    .in("guild_id", guildIds)
    .eq("kind", "reward")
    .order("created_at", { ascending: true })
    .order("id");
  if (error) throw error;
  return data;
}

/**
 * Null when the server already has a rule for that. One reward too many for
 * the plan throws (isDiscordLimitError). Look at everybody again after it
 * (rescheduleViewerChecks).
 */
export async function createRoleRule(
  client: DBClient,
  guildId: string,
  input: RoleRuleInput,
): Promise<DiscordRoleRule | null> {
  const { data, error } = await client
    .from("discord_role_rules")
    .insert({ guild_id: guildId, ...input })
    .select()
    .single();
  if (error && isDuplicateRow(error)) return null;
  if (error) throw error;
  return data;
}

/**
 * Null when the rule is gone. A new role takes the old one back from everybody
 * who has it; other days only count for redemptions from now on.
 */
export async function updateRoleRule(
  client: DBClient,
  guildId: string,
  id: string,
  patch: RoleRulePatch,
): Promise<DiscordRoleRule | null> {
  const { data, error } = await client
    .from("discord_role_rules")
    .update(patch)
    .eq("guild_id", guildId)
    .eq("id", id)
    .select()
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** Takes the role back from everybody who got it through this rule. */
export async function deleteRoleRule(client: DBClient, guildId: string, id: string): Promise<void> {
  const { error } = await client.from("discord_role_rules").delete().eq("guild_id", guildId).eq("id", id);
  if (error) throw error;
  await clearProblems(client, { guildId, feature: "twitch_roles", subjectId: id });
}
