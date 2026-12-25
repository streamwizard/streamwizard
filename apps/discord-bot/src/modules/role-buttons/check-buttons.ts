import type { Guild } from "discord.js";
import { problemsOver, ROLE_PROBLEMS, showProblem, subjectsWithProblems } from "@/modules/welcome/problems";
import { forgetServerButtons, readServerButtons } from "./designs";
import { forgetTakenRoles, whyNotForEverybody } from "@/modules/roles/open-role";

/**
 * For the dashboard, after something was saved: which roles in the posted
 * buttons can't be given, before somebody presses one. A role that no button
 * has any more has no problem either. Throws when it can't be checked now.
 */
export async function checkRoleButtons(guild: Guild, liveRoleId: string | null): Promise<void> {
  forgetServerButtons(guild.id);
  forgetTakenRoles(guild.id);
  const { postedRoleIds, roleIds } = await readServerButtons(guild.id);
  const place = (subjectId: string) => ({ guildId: guild.id, feature: "messages", subjectId }) as const;

  for (const roleId of postedRoleIds) {
    const problem = await whyNotForEverybody(guild, roleId, liveRoleId);
    if (problem) await showProblem(place(roleId), problem);
    await problemsOver(place(roleId), ROLE_PROBLEMS, problem);
  }
  for (const roleId of await subjectsWithProblems(guild.id, "messages", ROLE_PROBLEMS)) {
    if (!roleIds.has(roleId)) await problemsOver(place(roleId), ROLE_PROBLEMS);
  }
}
