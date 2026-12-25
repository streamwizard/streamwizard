import { supabase } from "@repo/supabase";
import { saveRecapPart } from "@repo/supabase/queries/discord/servers/recap";
import { listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { eachApart } from "@/modules/discord-servers/each-apart";

export interface RecapStreamStart {
  broadcasterId: string;
  /** The StreamWizard user whose channel it is. */
  userId: string;
  streamId: string;
}

/**
 * A stream starts: every server of the streamer gets a recap that waits for its
 * end, or this part joins the one that still waits. There is no hook for the
 * end: each pass of send-recaps.ts finds the streams that are over, and also a
 * start that got lost here. So a restart of rest-api or a fault of the database
 * loses nothing.
 */
export async function recapOnStreamStart({ broadcasterId, userId, streamId }: RecapStreamStart): Promise<void> {
  const servers = await listActiveServers(supabase, { feature: "recap", userId });
  await eachApart(
    // An account can connect another channel while the old one is live.
    servers.filter((active) => active.broadcasterId === broadcasterId),
    (active) => active.server.guild_id,
    { context: "discord-servers.recap-start" },
    (active) => saveRecapPart(supabase, { guildId: active.server.guild_id, streamId }),
  );
}
