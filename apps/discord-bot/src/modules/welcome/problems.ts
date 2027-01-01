import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { clearProblems, listProblems, reportProblem } from "@repo/supabase/queries/discord/servers/problems";
import { TtlCache } from "@repo/ttl-cache";

/** What a problem is about. */
export interface ProblemPlace {
  guildId: string;
  feature: "welcome" | "leave" | "boost" | "join_role" | "messages" | "birthdays";
  /** The role of a button. Left out: the whole feature. */
  subjectId?: string;
}

// What a streamer has to put right, by its code in discord_server_problems.
const DETAILS = {
  no_message: "No message is saved yet. Write one first.",
  no_channel: "No channel is chosen yet. Pick the channel for the message.",
  channel_gone: "This channel was deleted in Discord. Pick another one.",
  missing_permission: "The bot may not post in this channel.",
  message_refused: "Discord doesn't take this message as it is. Open it, fix what is marked and save it again.",
  no_birthday_channel: "No channel is chosen yet. Pick the channel for the birthday message.",
  birthday_not_sent: "Discord had trouble, so today's birthday message may be missing. Check the channel.",
  no_role_chosen: "No role is chosen yet. Pick the role that new members get.",
  rules_not_posted:
    "New members get their role after they agree to the rules, but the rules aren't in Discord. Post them, or give the role right away.",
  role_gone: "This role was deleted in Discord. Pick another one.",
  role_managed:
    "This role belongs to a bot, to boosts or to another app, so only Discord can give it. Pick another one.",
  role_reserved:
    "This role is used for staff or for bot commands, so the bot doesn't give it to everybody. Pick another one.",
  role_too_powerful:
    "This role can do too much in your server to give it to everybody. Take those permissions off it, or pick another one.",
  role_too_high: "This role is above the bot's own role. In Discord, drag the bot's role above it.",
  bot_cannot_manage_roles:
    "The bot can't change roles here. In Discord, give it Manage Roles and drag its role above the ones it gives.",
  role_from_twitch:
    "People get this role for something on Twitch, so it can't go to everybody. Pick another one, or delete that Twitch role.",
} as const;

export type Problem = keyof typeof DETAILS;

/** What can be wrong with a role that everybody can get. */
export const ROLE_PROBLEMS = [
  "role_gone",
  "role_managed",
  "role_reserved",
  "role_too_powerful",
  "role_too_high",
  "bot_cannot_manage_roles",
  "role_from_twitch",
] as const satisfies readonly Problem[];

/** What can be wrong with posting the join, leave or boost message. */
export const POST_PROBLEMS = [
  "no_message",
  "no_channel",
  "channel_gone",
  "missing_permission",
  "message_refused",
] as const satisfies readonly Problem[];

/** A problem that stays is written again this often, so the dashboard knows it is still there. */
const SAY_AGAIN_MS = 10 * 60_000;

/** The problems in the database per server, with when each was written last. Many joins or presses in a row ask for the same ones. */
const known = new TtlCache<Map<string, number>>({ ttlMs: 5 * 60_000 });

const problemKey = (feature: string, subjectId: string, code: string) => `${feature}:${subjectId}:${code}`;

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

/** After a switch or a setting was saved: the dashboard may have cleared some. */
export const forgetKnownProblems = (guildId: string): void => known.delete(guildId);

/** A problem that can't be written down doesn't stop what it is about. */
async function quietly(guildId: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    reportError(error, "discord-bot welcome: problems", { guildId });
  }
}

const inWords = new Intl.ListFormat("en");

/** Shows a problem on the dashboard, or says that it is still there. `missing`: the permissions, in the words of Discord's settings. */
export const showProblem = (
  { guildId, feature, subjectId = "" }: ProblemPlace,
  code: Problem,
  missing: readonly string[] = [],
): Promise<void> =>
  quietly(guildId, async () => {
    const problems = await knownProblems(guildId);
    const key = problemKey(feature, subjectId, code);
    if (Date.now() - (problems.get(key) ?? 0) < SAY_AGAIN_MS) return;
    problems.set(key, Date.now());
    const detail = missing.length > 0 ? `${DETAILS[code]} Give it ${inWords.format(missing)} there.` : DETAILS[code];
    await reportProblem(supabase, { guildId, feature, subjectId, code, detail });
  });

/** What the open problems of a feature are about, for these codes. */
export async function subjectsWithProblems(
  guildId: string,
  feature: ProblemPlace["feature"],
  codes: readonly Problem[],
): Promise<Set<string>> {
  const subjects = [...(await knownProblems(guildId)).keys()]
    .map((key) => key.split(":"))
    .filter(([of, , code]) => of === feature && codes.some((one) => one === code));
  return new Set(subjects.map(([, subjectId = ""]) => subjectId));
}

/** These problems are over, except the one that is there now. Others of the same feature stay. */
export const problemsOver = (
  { guildId, feature, subjectId = "" }: ProblemPlace,
  codes: readonly Problem[],
  except: Problem | null = null,
): Promise<void> =>
  quietly(guildId, async () => {
    const problems = await knownProblems(guildId);
    for (const code of codes) {
      const key = problemKey(feature, subjectId, code);
      if (code === except || !problems.has(key)) continue;
      await clearProblems(supabase, { guildId, feature, subjectId, code });
      problems.delete(key);
    }
  });
