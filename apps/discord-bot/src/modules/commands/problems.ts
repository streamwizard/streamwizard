import { supabase } from "@repo/supabase";
import { clearProblems, listProblems, reportProblem } from "@repo/supabase/queries/discord/servers/problems";
import { TtlCache } from "@repo/ttl-cache";

/** What a streamer sees about the slash commands in their server. The dashboard shows `detail` as it is. */
export interface CommandProblem {
  code: "too_many_today" | "command_refused" | "missing_permission";
  /** The name of the command it is about. "" is all of them. */
  subjectId: string;
  detail: string;
}

export const TOO_MANY_TODAY: CommandProblem = {
  code: "too_many_today",
  subjectId: "",
  detail: "Discord lets a server get only so many new commands per day. The rest is added as soon as Discord allows it, you don't have to do anything.",
};

export const MAY_NOT_ADD: CommandProblem = {
  code: "missing_permission",
  subjectId: "",
  detail: "The bot may not add commands to your server. Add it to your server again, then it may.",
};

export const refusedCommand = (name: string): CommandProblem => ({
  code: "command_refused",
  subjectId: name,
  detail: `Discord doesn't take the command /${name}. Give it another name or description in your workflow.`,
});

/** What was last written per server. A problem that stays is written again after this, so the dashboard knows it is still there. */
const written = new TtlCache<string>({ ttlMs: 50 * 60_000 });

/** Shows these problems on the dashboard, and takes the others about commands away. */
export async function setCommandProblems(guildId: string, problems: readonly CommandProblem[]): Promise<void> {
  const state = JSON.stringify(problems);
  if (written.get(guildId) === state) return;
  const isThere = (code: string, subjectId: string) => problems.some((one) => one.code === code && one.subjectId === subjectId);
  for (const { feature, code, subject_id: subjectId } of await listProblems(supabase, guildId)) {
    if (feature === "commands" && !isThere(code, subjectId)) await clearProblems(supabase, { guildId, feature, subjectId, code });
  }
  for (const problem of problems) await reportProblem(supabase, { guildId, feature: "commands", ...problem });
  written.set(guildId, state);
}
