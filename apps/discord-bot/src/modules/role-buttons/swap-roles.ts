import type { GuildMember } from "discord.js";
import { changeRole, type RoleChange } from "@/modules/roles/change-role";
import { problemsOver, ROLE_PROBLEMS, showProblem } from "@/modules/welcome/problems";

type Why = Parameters<typeof changeRole>[3];

/** changeRole, and the dashboard shows what is wrong with the role, or that nothing is any more. */
export async function changeAndShow(
  member: GuildMember,
  roleId: string,
  change: "give" | "take",
  why: Why,
): Promise<RoleChange> {
  const outcome = await changeRole(member, roleId, change, why);
  const place = { guildId: member.guild.id, feature: "messages", subjectId: roleId } as const;
  if (outcome === "done") await problemsOver(place, ROLE_PROBLEMS);
  else if (outcome !== "left") await showProblem(place, outcome);
  return outcome;
}

export interface Swap {
  give: readonly string[];
  take: readonly string[];
  /** What is taken makes room for what is given, so it stays when that can't be given. */
  onlyOne: boolean;
}

/** The roles that changed, and the ones the bot couldn't change. */
export interface SwapResult {
  given: string[];
  taken: string[];
  failed: string[];
}

/** Gives first and then takes: stopping halfway leaves somebody with a role too many, not without one. */
export async function swapRoles(member: GuildMember, { give, take, onlyOne }: Swap, why: Why): Promise<SwapResult> {
  const result: SwapResult = { given: [], taken: [], failed: [] };
  for (const roleId of give) {
    const isDone = (await changeAndShow(member, roleId, "give", why)) === "done";
    (isDone ? result.given : result.failed).push(roleId);
  }
  if (onlyOne && result.failed.length > 0) return result;
  for (const roleId of take) {
    const isDone = (await changeAndShow(member, roleId, "take", why)) === "done";
    (isDone ? result.taken : result.failed).push(roleId);
  }
  return result;
}
