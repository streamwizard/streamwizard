import type { RoleRefusal } from "@repo/discord-api/role-rules";
import {
  type ProblemPlace,
  problemsOver,
  type RoleProblem,
  showProblem,
} from "@/modules/discord-servers/roles/problems";

/** The one that is about the bot in the whole server, not about a role. */
const BOT_PROBLEM = "bot_cannot_manage_roles";

const PROBLEM_OF: Record<Exclude<RoleRefusal, "bot_unknown">, RoleProblem> = {
  missing: "role_gone",
  everyone: "role_managed",
  managed: "role_managed",
  reserved: "role_reserved",
  powerful: "role_too_powerful",
  bot_no_manage_roles: BOT_PROBLEM,
  bot_too_low: "role_too_high",
  // These two are about a person who picks a role, and nobody picks one here.
  actor_no_manage_roles: BOT_PROBLEM,
  actor_too_low: "role_too_high",
};
const ROLE_PROBLEMS = [...new Set(Object.values(PROBLEM_OF))];

const wholeFeature = ({ guildId, feature }: ProblemPlace): ProblemPlace => ({ guildId, feature });

/** Shows why the bot can't give or take a role, in place of what was wrong with it before. */
export async function showRoleRefused(place: ProblemPlace, refusal: keyof typeof PROBLEM_OF): Promise<void> {
  const code = PROBLEM_OF[refusal];
  await showProblem(code === BOT_PROBLEM ? wholeFeature(place) : place, code);
  await problemsOver(
    place,
    ROLE_PROBLEMS.filter((other) => other !== code),
  );
  // Compared with the bot's own role, so the bot does have the permission.
  if (refusal === "bot_too_low") await problemsOver(wholeFeature(place), [BOT_PROBLEM]);
}

/** Nothing stands in the way of this role. */
export async function showRoleFine(place: ProblemPlace): Promise<void> {
  await problemsOver(place, ROLE_PROBLEMS);
  await problemsOver(wholeFeature(place), [BOT_PROBLEM]);
}
