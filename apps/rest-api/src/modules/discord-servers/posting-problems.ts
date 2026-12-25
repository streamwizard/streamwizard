import { supabase } from "@repo/supabase";
import { clearProblems, listProblems, reportProblem } from "@repo/supabase/queries/discord/servers/problems";

/** Where a post goes, and what a problem with it is about. */
export interface PostPlace {
  guildId: string;
  feature: "alerts" | "clips" | "recap";
  channelId: string;
  /** The alert target or clip rule. Left out for a feature with one channel; null when it was deleted, so there is nobody to tell. */
  subjectId?: string | null;
}

// Why a post isn't in the channel, by its code in discord_server_problems.
const POSTING_PROBLEMS = {
  missing_permission: "The bot may not post in this channel. Give it View Channel, Send Messages and Embed Links there.",
  channel_gone: "This channel was deleted in Discord. Pick another one.",
  message_refused: "Discord didn't take this message. We got a report and will look at it.",
  not_sent: "Discord didn't answer in time, so one post may be missing. The next one goes out as usual.",
} as const;

export type PostingProblem = keyof typeof POSTING_PROBLEMS;

export async function reportPostingProblem(place: PostPlace, code: PostingProblem): Promise<void> {
  const { guildId, feature, subjectId = "" } = place;
  if (subjectId === null) return;
  // An answer of Discord takes the place of the one before it. No answer says
  // less than any of them.
  if (code === "not_sent") {
    const open = await listProblems(supabase, guildId);
    const saysMore = (code: string) => code in POSTING_PROBLEMS && code !== "not_sent";
    if (open.some((problem) => problem.feature === feature && problem.subject_id === subjectId && saysMore(problem.code))) return;
  }
  await reportProblem(supabase, { guildId, feature, subjectId, code, detail: POSTING_PROBLEMS[code] });
  if (code !== "not_sent") await clearCodes(place, Object.keys(POSTING_PROBLEMS).filter((other) => other !== code));
}

/** A post got through, so whatever kept them out is over. */
export const clearPostingProblems = (place: PostPlace): Promise<void> => clearCodes(place, Object.keys(POSTING_PROBLEMS));

/** Removes these problems of one subject. Its others stay: they are about something else. */
export async function clearCodes(
  { guildId, feature, subjectId = "" }: Pick<PostPlace, "guildId" | "feature" | "subjectId">,
  codes: readonly string[],
): Promise<void> {
  if (subjectId === null) return;
  // Read first: nearly always there is nothing to remove.
  for (const problem of await listProblems(supabase, guildId)) {
    if (problem.feature !== feature || problem.subject_id !== subjectId || !codes.includes(problem.code)) continue;
    await clearProblems(supabase, { guildId, feature, subjectId, code: problem.code });
  }
}
