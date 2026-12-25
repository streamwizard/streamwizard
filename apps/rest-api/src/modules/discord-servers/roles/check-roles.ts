import { supabase } from "@repo/supabase";
import { type DiscordRoleRule, listRoleRules } from "@repo/supabase/queries/discord/servers/role-rules";
import { type ActiveDiscordServer, listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { getTwitchLinkByUserId } from "@repo/supabase/queries/users/user";
import { TtlCache } from "@repo/ttl-cache";
import { eachApart } from "@/modules/discord-servers/each-apart";
import { endOldProblems, type ProblemPlace, problemsOver, showProblem } from "@/modules/discord-servers/roles/problems";
import { countRefusal, hasTooManyRefusals } from "@/modules/discord-servers/roles/refusals";
import { showRoleFine, showRoleRefused } from "@/modules/discord-servers/roles/role-problems";
import { whyNotGive } from "@/modules/discord-servers/roles/server-roles";
import { isGranted } from "@/modules/discord-servers/roles/twitch-scopes";

// Looks at the roles a streamer picked before anybody has to get one, so the
// dashboard shows what is wrong in time, and stops showing it when it's fixed.

const CHECK_EVERY_MS = 15 * 60_000;
/** Somebody is probably busy with it. */
const CHECK_PROBLEM_EVERY_MS = 2 * 60_000;

/** The servers that aren't due yet. */
const checked = new TtlCache<true>({ ttlMs: CHECK_EVERY_MS, maxEntries: 20_000 });

export async function checkRoles(signal: AbortSignal): Promise<void> {
  const servers = await listActiveServers(supabase);
  const due = servers.filter(({ server }) => checked.get(server.guild_id) === undefined);
  await eachApart(
    due,
    ({ server }) => server.guild_id,
    { context: "discord-servers.role-checks", signal, inTurn: true },
    async (active) => {
      if (hasTooManyRefusals()) return;
      // Before the work: a server that fails is due again after the same time.
      checked.set(active.server.guild_id, true);
      try {
        if (!(await checkServer(active))) checked.set(active.server.guild_id, true, { ttlMs: CHECK_PROBLEM_EVERY_MS });
      } catch (error) {
        countRefusal(error);
        throw error;
      }
    },
  );
}

/** False when something is wrong. */
async function checkServer(active: ActiveDiscordServer): Promise<boolean> {
  const { live_role_enabled, live_role_id, twitch_roles_enabled } = active.settings;
  const guildId = active.server.guild_id;
  // Without a live role yet, live-role.ts says so.
  const liveRole = live_role_enabled ? live_role_id : null;
  const liveRoleIsFine = !liveRole || (await checkRole({ guildId, feature: "live_role" }, liveRole, null));
  const rulesAreFine = !twitch_roles_enabled || (await checkRules(active));

  // After the look, which says again what is still wrong. Also with the switch
  // off: a role that had to come off can have been stuck.
  await endOldProblems(guildId, "live_role");
  await endOldProblems(guildId, "twitch_roles");
  return liveRoleIsFine && rulesAreFine;
}

async function checkRole(place: ProblemPlace, roleId: string, ruleId: string | null): Promise<boolean> {
  const refusal = await whyNotGive(place.guildId, roleId, ruleId);
  if (refusal === null) await showRoleFine(place);
  else if (refusal !== "bot_unknown") await showRoleRefused(place, refusal);
  return refusal === null;
}

async function checkRules({ server }: ActiveDiscordServer): Promise<boolean> {
  const place = { guildId: server.guild_id, feature: "twitch_roles" } as const;
  const rules = await listRoleRules(supabase, server.guild_id);
  let fine = true;
  for (const rule of rules) fine = (await checkRole({ ...place, subjectId: rule.id }, rule.role_id, rule.id)) && fine;

  const link = rules.length > 0 ? await getTwitchLinkByUserId(supabase, server.user_id) : null;
  if (rules.length > 0 && !link) {
    await showProblem(place, "twitch_not_connected");
    return false;
  }
  await problemsOver(place, ["twitch_not_connected"]);
  for (const rule of rules) fine = (await checkScope(server.guild_id, rule, link?.twitch_scopes ?? null)) && fine;
  return fine;
}

async function checkScope(guildId: string, rule: DiscordRoleRule, scopes: string[] | null): Promise<boolean> {
  const place = { guildId, feature: "twitch_roles", subjectId: rule.id } as const;
  const granted = isGranted(rule.kind, scopes);
  if (granted) await problemsOver(place, ["twitch_permission_missing"]);
  if (granted === false) await showProblem(place, "twitch_permission_missing");
  return granted !== false;
}

/** For tests: every server is due again. */
export const forgetCheckedServers = (): void => checked.clear();
