import { supabase } from "@repo/supabase";
import { forgetMemberNumbers } from "@repo/supabase/queries/discord/servers/member-numbers";
import type { ServerAccess } from "@/modules/servers/access";
import { activity } from "./counter";
import { reportAnalyticsError } from "./report";

// Somebody who leaves takes their numbers with them. Not right when they leave:
// what they just wrote may still be on its way to the database, and would come
// after it. So jobs.ts does this once everything else is saved.

const gone = new Map<string, Set<string>>();

/** Whether a streamer's server has numbers per member: also after its plan ended, because they stay for a while. */
export const hasMemberNumbers = (access: ServerAccess | null): boolean =>
  (access?.kind === "active" || access?.kind === "ended") && access.switchedOn.has("analytics_members");

export function memberIsGone(guildId: string, userId: string): void {
  activity.forgetPerson(guildId, userId);
  gone.set(guildId, (gone.get(guildId) ?? new Set()).add(userId));
}

/**
 * Erases who left. Whoever can't be erased stays for the next time, and doesn't
 * hold up the other servers.
 */
export async function eraseDeparted(): Promise<void> {
  for (const [guildId, userIds] of [...gone]) {
    const ids = [...userIds];
    try {
      await forgetMemberNumbers(supabase, guildId, ids);
    } catch (error) {
      reportAnalyticsError(error, guildId);
      continue;
    }
    for (const id of ids) userIds.delete(id);
    if (userIds.size === 0) gone.delete(guildId);
  }
}
