import type { Guild, GuildMember } from "discord.js";
import { supabase } from "@repo/supabase";
import { getBuiltMessage } from "@repo/supabase/queries/discord/built-messages";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { changeRole } from "@/modules/roles/change-role";
import { whyNotForEverybody } from "@/modules/roles/open-role";
import { problemsOver, ROLE_PROBLEMS, showProblem, type Problem } from "./problems";

export type JoinRoleSettings = Pick<
  DiscordServerSettings,
  "join_role_enabled" | "join_role_id" | "live_role_id" | "join_role_after_rules" | "rules_message_id"
>;

const JOIN_ROLE_PROBLEMS = [...ROLE_PROBLEMS, "no_role_chosen"] as const satisfies readonly Problem[];

/** The message with the "I agree" button, when the role waits for it. Null: it goes to whoever joins, also after the rules were deleted. */
export const rulesToAgreeTo = ({ join_role_after_rules, rules_message_id }: JoinRoleSettings): string | null =>
  join_role_after_rules ? rules_message_id : null;

/** Shows what is wrong with the join role, or that nothing is any more. */
export async function setJoinRoleProblem(guildId: string, problem: (typeof JOIN_ROLE_PROBLEMS)[number] | null): Promise<void> {
  const place = { guildId, feature: "join_role" } as const;
  if (problem) await showProblem(place, problem);
  await problemsOver(place, JOIN_ROLE_PROBLEMS, problem);
}

/** For the dashboard: says what keeps the join role from working before somebody joins. */
export async function checkJoinRole(guild: Guild, settings: JoinRoleSettings): Promise<void> {
  if (!settings.join_role_enabled) return;
  const roleId = settings.join_role_id;
  await setJoinRoleProblem(guild.id, roleId ? await whyNotForEverybody(guild, roleId, settings.live_role_id) : "no_role_chosen");

  const place = { guildId: guild.id, feature: "join_role" } as const;
  const rulesId = rulesToAgreeTo(settings);
  const rules = rulesId && (await getBuiltMessage(supabase, guild.id, rulesId));
  if (rules && rules.message_ids.length === 0) await showProblem(place, "rules_not_posted");
  else await problemsOver(place, ["rules_not_posted"]);
}

/** Gives somebody who just joined the join role, unless they have to agree to the rules first (agree.ts). Throws when Discord or the database gave no usable answer. */
export async function giveJoinRole(member: GuildMember, settings: JoinRoleSettings): Promise<void> {
  const { join_role_enabled: isOn, join_role_id: roleId, live_role_id: liveRoleId } = settings;
  if (!isOn || rulesToAgreeTo(settings) || (roleId && member.roles.cache.has(roleId))) return;
  const outcome = roleId ? await changeRole(member, roleId, "give", { reason: "Join role", liveRoleId }) : "no_role_chosen";
  await setJoinRoleProblem(member.guild.id, outcome === "done" || outcome === "left" ? null : outcome);
}
