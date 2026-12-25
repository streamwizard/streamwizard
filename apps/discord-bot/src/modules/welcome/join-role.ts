import type { Guild, GuildMember } from "discord.js";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { changeRole } from "@/modules/roles/change-role";
import { whyNotForEverybody } from "@/modules/roles/open-role";
import { problemsOver, ROLE_PROBLEMS, showProblem, type Problem } from "./problems";

export type JoinRoleSettings = Pick<DiscordServerSettings, "join_role_enabled" | "join_role_id" | "live_role_id">;

const JOIN_ROLE_PROBLEMS = [...ROLE_PROBLEMS, "no_role_chosen"] as const satisfies readonly Problem[];

/** Shows what is wrong with the join role, or that nothing is any more. */
async function setProblem(guildId: string, problem: Problem | null): Promise<void> {
  const place = { guildId, feature: "join_role" } as const;
  if (problem) await showProblem(place, problem);
  await problemsOver(place, JOIN_ROLE_PROBLEMS, problem);
}

/** For the dashboard: says what keeps the join role from working before somebody joins. */
export async function checkJoinRole(guild: Guild, settings: JoinRoleSettings): Promise<void> {
  if (!settings.join_role_enabled) return;
  const roleId = settings.join_role_id;
  await setProblem(guild.id, roleId ? await whyNotForEverybody(guild, roleId, settings.live_role_id) : "no_role_chosen");
}

/** Gives somebody who just joined the join role. Throws when Discord or the database gave no usable answer. */
export async function giveJoinRole(member: GuildMember, settings: JoinRoleSettings): Promise<void> {
  const { join_role_enabled: isOn, join_role_id: roleId, live_role_id: liveRoleId } = settings;
  if (!isOn || (roleId && member.roles.cache.has(roleId))) return;
  const outcome = roleId ? await changeRole(member, roleId, "give", { reason: "Join role", liveRoleId }) : "no_role_chosen";
  await setProblem(member.guild.id, outcome === "done" || outcome === "left" ? null : outcome);
}
