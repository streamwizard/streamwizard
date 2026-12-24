import { supabase } from "@repo/supabase";
import type { ActiveClipRule } from "@repo/supabase/queries/discord/servers/clips";
import { getUserPreferencesByUserId } from "@repo/supabase/queries/users/user";
import { readOpenProblems } from "@/modules/discord-servers/open-problems";

// Why a clip rule has nothing to post, apart from what Discord says about its
// channel (posting-problems.ts). Each is about one rule.
const DETAILS = {
  folder_gone: "The folder of this rule was deleted, so it posts nothing. Pick another folder.",
  clip_sync_off: "Automatic clip sync is off in your settings, so new clips only show up here after a sync by hand. Turn it on in your settings.",
} as const;

async function findProblem({ rule, userId }: ActiveClipRule): Promise<keyof typeof DETAILS | null> {
  // A folder can be filled by hand, so it doesn't need the sync.
  if (rule.scope === "folder") return rule.folder_id ? null : "folder_gone";
  const preferences = await getUserPreferencesByUserId(supabase, userId);
  return preferences?.sync_clips_on_end ? null : "clip_sync_off";
}

/** Shows on the dashboard what stands in the way of a rule, and takes away what no longer does. */
export async function checkRule(active: ActiveClipRule): Promise<void> {
  const problems = await readOpenProblems(active.rule.guild_id, "clips", DETAILS);
  const found = await findProblem(active);
  if (found) await problems.show(found, active.rule.id);
  for (const code of ["folder_gone", "clip_sync_off"] as const) {
    if (code !== found) await problems.over([code], active.rule.id);
  }
}
