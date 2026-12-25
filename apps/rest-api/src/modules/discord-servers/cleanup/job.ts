import { supabase } from "@repo/supabase";
import { syncEndedServers } from "@repo/supabase/queries/discord/servers/cleanup";
import { env } from "@/env";
import { createIntervalJob } from "@/lib/interval-job";
import { deleteRemovedServers } from "@/modules/discord-servers/cleanup/delete-removed-servers";
import { leaveEndedServers } from "@/modules/discord-servers/cleanup/leave-ended-servers";

export interface CleanUpResult {
  /** Servers that may no longer start anything, and those that may again. */
  ended: number;
  returned: number;
  /** Servers the bot left, and those whose data went. */
  left: number;
  deleted: number;
}

/**
 * The end of a streamer's server, in this order: note which ones ended, leave
 * those that ended 14 days ago, delete those the bot left 30 days ago. When the
 * database doesn't answer the pass stops there.
 */
export async function cleanUpServers(signal: AbortSignal): Promise<CleanUpResult> {
  const { ended, returned } = await syncEndedServers(supabase);
  const left = await leaveEndedServers(signal);
  const deleted = await deleteRemovedServers(signal);
  return { ended: ended.length, returned: returned.length, left, deleted };
}

/** Null without the bot's token. Daily, and some time after every start. */
export const discordCleanUp = env.DISCORD_BOT_TOKEN
  ? createIntervalJob({
      name: "discord-clean-up",
      firstDelayMs: 10 * 60_000,
      intervalMs: 24 * 60 * 60_000,
      pass: cleanUpServers,
      onDone: ({ ended, returned, left, deleted }) => {
        if (ended + returned + left + deleted === 0) return;
        console.log(`[discord-clean-up] ended ${ended}, back ${returned}, left ${left}, deleted ${deleted}`);
      },
      errorContext: "discord-servers.cleanup-pass",
    })
  : null;
