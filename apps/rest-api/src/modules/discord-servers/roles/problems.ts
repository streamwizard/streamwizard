import { supabase } from "@repo/supabase";
import { clearProblems, listProblems, reportProblem } from "@repo/supabase/queries/discord/servers/problems";
import { TtlCache } from "@repo/ttl-cache";

export interface ProblemPlace {
  guildId: string;
  feature: "live_role" | "twitch_roles";
  /**
   * The rule whose role can't be given, or the Discord role itself when it
   * can't be taken off or a workflow gives it. Left out: the whole feature.
   */
  subjectId?: string;
}

// Why somebody doesn't get a role, by its code in discord_server_problems. The
// dashboard has its own text per code; these sentences are for staff and for a
// code the dashboard doesn't know yet.
const DETAILS = {
  no_role_chosen: "No role is chosen yet. Pick the role you get while you're live.",
  no_discord_account: "We don't know your Discord account. Connect Discord in your StreamWizard settings.",
  streamer_not_in_server:
    "Your connected Discord account isn't in this server. Join with it, or connect the one you use here.",
  twitch_not_connected: "Your StreamWizard account has no Twitch channel. Connect Twitch in your settings.",
  twitch_login_expired: "Twitch no longer accepts your login. Reconnect Twitch in your settings.",
  twitch_permission_missing: "StreamWizard may not read this from Twitch yet. Reconnect Twitch and allow it.",
  not_affiliate: "Twitch only has subscribers for Affiliates and Partners, so nobody can get this role yet.",
  role_gone: "This role was deleted in Discord. Pick another one.",
  role_managed:
    "This role belongs to a bot, to boosts or to another app, so only Discord can give it. Pick another one.",
  role_reserved:
    "This role is used for staff or for bot commands, so the bot doesn't give it to viewers. Pick another one.",
  role_too_powerful:
    "This role can do too much in your server to give it out by itself. Take those permissions off it, or pick another one.",
  role_too_high: "This role is above the bot's own role. In Discord, drag the bot's role above it.",
  bot_cannot_manage_roles:
    "The bot can't change roles here. In Discord, give it Manage Roles and drag its role above the ones it gives.",
} as const;

export type RoleProblem = keyof typeof DETAILS;

/** A problem that stays is written again this often. */
const SAY_AGAIN_MS = 10 * 60_000;
/** Everything here is tried again within 15 minutes, so a problem that nobody met for this long is over. */
const OLD_MS = 45 * 60_000;
/** The jobs ask about the same servers many times an hour, and nearly always there is nothing to change. */
const KNOWN_MS = 5 * 60_000;

/** The problems in the database per server, with when each was written last. */
const known = new TtlCache<Map<string, number>>({ ttlMs: KNOWN_MS, maxEntries: 20_000 });

const problemKey = (feature: string, subjectId: string, code: string) => `${feature}:${subjectId}:${code}`;
const parseKey = (key: string) => {
  const [feature = "", subjectId = "", code = ""] = key.split(":");
  return { feature, subjectId, code };
};
const isOurs = (code: string): code is RoleProblem => Object.hasOwn(DETAILS, code);

async function knownProblems(guildId: string): Promise<Map<string, number>> {
  const load = async () =>
    new Map(
      (await listProblems(supabase, guildId)).map((row) => [
        problemKey(row.feature, row.subject_id, row.code),
        Date.parse(row.last_seen_at),
      ]),
    );
  return (await known.fetch(guildId, load)) ?? new Map();
}

/** Shows a problem on the dashboard, or says that it is still there. */
export async function showProblem(
  { guildId, feature, subjectId = "" }: ProblemPlace,
  code: RoleProblem,
): Promise<void> {
  const problems = await knownProblems(guildId);
  const key = problemKey(feature, subjectId, code);
  if (Date.now() - (problems.get(key) ?? 0) < SAY_AGAIN_MS) return;
  await reportProblem(supabase, { guildId, feature, subjectId, code, detail: DETAILS[code] });
  problems.set(key, Date.now());
}

/** These problems are over. Others of the same rule stay. */
export async function problemsOver(
  { guildId, feature, subjectId = "" }: ProblemPlace,
  codes: readonly RoleProblem[],
): Promise<void> {
  const problems = await knownProblems(guildId);
  for (const code of codes) {
    const key = problemKey(feature, subjectId, code);
    if (!problems.has(key)) continue;
    await clearProblems(supabase, { guildId, feature, subjectId, code });
    problems.delete(key);
  }
}

/**
 * Ends what nobody met any more: the one viewer who waited for a role left, or
 * a role that couldn't be taken off is gone now.
 */
export async function endOldProblems(guildId: string, feature: ProblemPlace["feature"]): Promise<void> {
  for (const [key, seenAt] of await knownProblems(guildId)) {
    const { feature: of, subjectId, code } = parseKey(key);
    if (of !== feature || !isOurs(code) || Date.now() - seenAt < OLD_MS) continue;
    await problemsOver({ guildId, feature, subjectId }, [code]);
  }
}

/** For tests. */
export const forgetKnownProblems = (): void => known.clear();
