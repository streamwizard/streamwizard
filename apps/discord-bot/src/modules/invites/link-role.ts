import { reportError } from "@repo/sentry";
import type { Guild, GuildMember } from "discord.js";
import { changeRole } from "@/modules/roles/change-role";
import { whyNotForEverybody } from "@/modules/roles/open-role";
import { problemsOver, ROLE_PROBLEMS, showProblem, subjectsWithProblems, type ProblemPlace } from "@/modules/welcome/problems";
import { finishBeforeStop, linkRoleOf, readLinkExtras } from "./link-extras";

// The role that comes with an invite link. It has the same checks as the role
// for new members: anybody with the link gets it.

interface LinkName {
  code: string;
  name: string | null;
}

const placeOf = (guildId: string, { code, name }: LinkName): ProblemPlace => ({
  guildId,
  feature: "invites",
  subjectId: code,
  about: `Invite link "${name ?? code}"`,
});

async function setLinkRoleProblem(place: ProblemPlace, problem: (typeof ROLE_PROBLEMS)[number] | null): Promise<void> {
  if (problem) await showProblem(place, problem);
  await problemsOver(place, ROLE_PROBLEMS, problem);
}

async function give(member: GuildMember, liveRoleId: string | null): Promise<void> {
  const link = await linkRoleOf(member);
  if (!link || member.roles.cache.has(link.roleId)) return;
  const outcome = await changeRole(member, link.roleId, "give", { reason: `Invite link ${link.code}`, liveRoleId });
  await setLinkRoleProblem(placeOf(member.guild.id, link), outcome === "done" || outcome === "left" ? null : outcome);
}

/**
 * Gives somebody the role of the link they came in with, once that link is
 * known. Goes on by itself, since that can take a minute. Only call it for
 * somebody who is through the server's rules.
 */
export function giveLinkRole(member: GuildMember, liveRoleId: string | null): void {
  void finishBeforeStop(give(member, liveRoleId)).catch((error: unknown) =>
    reportError(error, "discord-bot invites: role of a link", { guildId: member.guild.id }),
  );
}

/** For the dashboard: says which of these roles can't be given, before somebody joins. Throws when it can't be checked now. */
export async function checkLinkRoles(guild: Guild, liveRoleId: string | null): Promise<void> {
  const inUse = new Set<string>();
  for (const { roleId, isGone, ...link } of (await readLinkExtras(guild.id)).values()) {
    if (roleId === null || isGone) continue;
    inUse.add(link.code);
    await setLinkRoleProblem(placeOf(guild.id, link), await whyNotForEverybody(guild, roleId, liveRoleId));
  }
  for (const code of await subjectsWithProblems(guild.id, "invites", ROLE_PROBLEMS)) {
    if (!inUse.has(code)) await problemsOver({ guildId: guild.id, feature: "invites", subjectId: code }, ROLE_PROBLEMS);
  }
}
