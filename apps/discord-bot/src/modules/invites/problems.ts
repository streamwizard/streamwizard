import { supabase } from "@repo/supabase";
import { clearProblems, reportProblem } from "@repo/supabase/queries/discord/servers/problems";
import { TtlCache } from "@repo/ttl-cache";

// What a streamer has to put right, by its code in discord_server_problems.
// The dashboard has its own text per code; these sentences are for staff and
// for a code the dashboard doesn't know yet.
const DETAILS = {
  missing_manage_server:
    "The bot can't see how often each invite link was used, so everybody who joins is counted without a link. Give it Manage Server.",
  missing_manage_channels:
    "The bot isn't told about invite links that are made or deleted, so it often can't tell who came in through a one-time link. Give it Manage Channels.",
} as const;

type InviteProblem = keyof typeof DETAILS;
const PROBLEMS = Object.keys(DETAILS) as InviteProblem[];

/** What was last written per server. A problem that stays is written again after this, so the dashboard knows it is still there. */
const written = new TtlCache<string>({ ttlMs: 50 * 60_000 });

/** After a save on the dashboard: it clears the problems of a feature that goes off. */
export const forgetInviteProblems = (guildId: string): void => written.delete(guildId);

/** Shows these problems on the dashboard, and takes the others away. */
export async function setInviteProblems(guildId: string, problems: readonly InviteProblem[]): Promise<void> {
  const state = problems.join();
  if (written.get(guildId) === state) return;
  for (const code of PROBLEMS) {
    if (problems.includes(code)) await reportProblem(supabase, { guildId, feature: "invites", code, detail: DETAILS[code] });
    else await clearProblems(supabase, { guildId, feature: "invites", code });
  }
  written.set(guildId, state);
}
