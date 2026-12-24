import { supabase } from "@repo/supabase";
import { clearProblems, listProblems, reportProblem } from "@repo/supabase/queries/discord/servers/problems";

// What a streamer has to put right before tickets work, by its code in
// discord_server_problems. The dashboard has its own text per code; these
// sentences are for staff and for a code the dashboard doesn't know yet.
const DETAILS = {
  no_staff_role: "No role is chosen for the people who answer tickets. Pick one, or nobody can open a ticket.",
  staff_role_gone: "The role of the people who answer tickets was deleted in Discord. Pick another one.",
  no_discord_category: "No Discord category is chosen for the ticket channels. Pick one.",
  discord_category_gone: "The Discord category for the ticket channels was deleted. Pick another one.",
  discord_category_full: "The Discord category for the ticket channels is full: it holds 50 channels. Close some tickets, or pick another one.",
  missing_permission: "The bot can't make ticket channels.",
  panel_gone: "This panel isn't in Discord any more. Publish it again.",
  panel_empty: "This panel has no category that people can pick. Choose at least one that is switched on, then publish it again.",
  panel_unreadable: "The bot can't read this panel. Save it again, then publish it.",
} as const;

export type TicketProblemCode = keyof typeof DETAILS;

export interface TicketProblem {
  code: TicketProblemCode;
  /** The ticket category or the panel it is about. Left out: tickets as a whole. */
  subjectId?: string;
  /** What Discord calls the missing permissions. */
  missing?: string[];
}

const inWords = new Intl.ListFormat("en");
const detailOf = ({ code, missing }: TicketProblem): string =>
  missing?.length ? `${DETAILS[code]} Give it ${inWords.format(missing)}.` : DETAILS[code];

/** Shows one problem on the dashboard, or says that it is still there. */
export const showTicketProblem = (guildId: string, problem: TicketProblem): Promise<void> =>
  reportProblem(supabase, { guildId, feature: "tickets", code: problem.code, subjectId: problem.subjectId, detail: detailOf(problem) });

/** These are the problems now, or none: writes them down and removes every other one about tickets. */
export async function replaceTicketProblems(guildId: string, problems: readonly TicketProblem[]): Promise<void> {
  for (const problem of problems) await showTicketProblem(guildId, problem);

  const isThere = (code: string, subjectId: string) => problems.some((problem) => problem.code === code && (problem.subjectId ?? "") === subjectId);
  for (const { feature, code, subject_id } of await listProblems(supabase, guildId)) {
    if (feature !== "tickets" || isThere(code, subject_id)) continue;
    await clearProblems(supabase, { guildId, feature, code, subjectId: subject_id });
  }
}

/** Nothing about this panel is wrong any more: it was just published or taken away. */
export const clearPanelProblems = (guildId: string, panelId: string): Promise<void> =>
  clearProblems(supabase, { guildId, feature: "tickets", subjectId: panelId });
