import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getInviteStats, listInviteLinks } from "@repo/supabase/queries/discord/servers/invites";
import { type InviteOverview, inviteOverview } from "@/lib/discord/invites/overview";
import { type InviteRange, rangeStart } from "@/lib/discord/invites/ranges";
import { readInviterNames } from "./inviters";

export interface LoadedInvites extends InviteOverview {
  /** What the people who made the links are called, by Discord id. Comes later, and never rejects. */
  inviters: Promise<Map<string, string>>;
}

/** The links of a server and what they brought in since the start of the range. */
export async function loadInvites(guildId: string, range: InviteRange, { mayList }: { mayList: boolean }): Promise<LoadedInvites> {
  const [links, stats] = await Promise.all([
    listInviteLinks(supabaseAdmin, guildId),
    getInviteStats(supabaseAdmin, guildId, rangeStart(range)),
  ]);
  const overview = inviteOverview(links, stats);
  const shown = [...overview.ranked, ...overview.waiting, ...overview.quiet];
  const people = shown.flatMap(({ kind, inviterId }) => (kind === "link" && inviterId ? [inviterId] : []));
  return { ...overview, inviters: readInviterNames(guildId, people, { mayList }) };
}
