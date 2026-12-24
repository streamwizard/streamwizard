import { supabase } from "@repo/supabase";
import { clearProblems, type DiscordProblemFeature, listProblems, reportProblem } from "@repo/supabase/queries/discord/servers/problems";

/**
 * The problems of one feature in one server, read once at the start of a
 * server's turn, so that a turn without trouble writes nothing. `details` has
 * a sentence per code for staff, and for a code the dashboard doesn't know yet.
 */
export async function readOpenProblems<Code extends string>(
  guildId: string,
  feature: DiscordProblemFeature,
  details: Readonly<Record<Code, string>>,
) {
  const rows = (await listProblems(supabase, guildId)).filter((row) => row.feature === feature);
  const has = (code: Code, subjectId = "") => rows.some((row) => row.code === code && row.subject_id === subjectId);

  /** Shows it on the dashboard, or says that it is still there. */
  async function show(code: Code, subjectId?: string): Promise<void> {
    await reportProblem(supabase, { guildId, feature, code, subjectId, detail: details[code] });
  }
  /** It works again, so these are over. */
  async function over(codes: readonly Code[], subjectId?: string): Promise<void> {
    for (const code of codes) {
      if (has(code, subjectId)) await clearProblems(supabase, { guildId, feature, code, subjectId: subjectId ?? "" });
    }
  }

  return {
    has,
    show,
    over,
    /** Shows one of `codes` in place of the others, for codes that can't be true at the same time. */
    async showOnly(code: Code, codes: readonly Code[], subjectId?: string): Promise<void> {
      await show(code, subjectId);
      await over(codes.filter((other) => other !== code), subjectId);
    },
  };
}
