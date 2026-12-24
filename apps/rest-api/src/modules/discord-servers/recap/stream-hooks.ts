import { supabase } from "@repo/supabase";
import { joinWaitingRecap, queueRecap } from "@repo/supabase/queries/discord/servers/recap";
import { listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { getLiveStream } from "@repo/supabase/queries/stream/live-status";
import { retry } from "@/lib/retry";
import { eachApart } from "@/modules/discord-servers/each-apart";

// When a stream starts and ends, for the recap in the streamer's own Discord
// servers. These only write down when a recap is due; send-recaps.ts sends it,
// so a restart of rest-api in the meantime loses nothing.

const MINUTE_MS = 60_000;

/** A stream that starts again within this time after its end is the same stream to viewers. */
export const RESTART_WINDOW_MS = 20 * MINUTE_MS;

/**
 * How long after the start of a stream we can hear about it: stream.online
 * waits until Twitch lists the stream. The recap waits this much longer, or it
 * would go out just before a restart joins it.
 */
const START_IS_KNOWN_WITHIN_MS = 2 * MINUTE_MS;

/** From the end of a stream to its recap. */
export const RECAP_DELAY_MS = RESTART_WINDOW_MS + START_IS_KNOWN_WITHIN_MS;

/** Twitch ends a stream after 48 hours, so a recap held for a part that runs waits no longer, whatever happens to its end. */
const LONGEST_STREAM_MS = 48 * 60 * MINUTE_MS;

/** Waits between tries of a write. A lost one loses the recap. */
const RETRY_DELAYS_MS = [1_000, 5_000, 15_000];

interface Channel {
  broadcasterId: string;
  /** The StreamWizard user whose channel it is. */
  userId: string;
}

export interface RecapStreamStart extends Channel {
  streamId: string;
  startedAt: Date;
}

export interface RecapStreamEnd extends Channel {
  /** Null when we never knew which stream it was: there is nothing to tell about it then. */
  streamId: string | null;
  endedAt: Date;
}

async function forEachServer(
  { broadcasterId, userId }: Channel,
  delays: readonly number[],
  context: string,
  work: (guildId: string) => Promise<unknown>,
): Promise<void> {
  const servers = await retry(() => listActiveServers(supabase, { feature: "recap", userId }), delays);
  // An account can connect another channel while the old one is live.
  const guildIds = servers.filter((active) => active.broadcasterId === broadcasterId).map((active) => active.server.guild_id);
  await eachApart(guildIds, (guildId) => guildId, { context }, (guildId) => retry(() => work(guildId), delays));
}

/**
 * A stream starts: when the recap of the part before it still waits, this part
 * joins it. Throws when the servers can't be read.
 */
export async function recapOnStreamStart(
  { streamId, startedAt, ...channel }: RecapStreamStart,
  delays: readonly number[] = RETRY_DELAYS_MS,
): Promise<void> {
  const holdUntil = new Date(startedAt.getTime() + LONGEST_STREAM_MS);
  await forEachServer(channel, delays, "discord-servers.recap-start", async (guildId) => {
    const isWaiting = await joinWaitingRecap(supabase, { guildId, streamId, startedAt, holdUntil });
    // A stream can also come back with the id it had. It is in that recap
    // already then, and joining it again doesn't hold it.
    if (isWaiting) await queueRecap(supabase, { guildId, streamId, dueAt: holdUntil });
  });
}

/**
 * A stream ended: its recap is due once it can no longer start again. Throws
 * when the servers can't be read.
 */
export async function recapOnStreamEnd(
  { streamId, endedAt, ...channel }: RecapStreamEnd,
  delays: readonly number[] = RETRY_DELAYS_MS,
): Promise<void> {
  if (!streamId) return;
  const dueAt = new Date(endedAt.getTime() + RECAP_DELAY_MS);
  await forEachServer(channel, delays, "discord-servers.recap-end", (guildId) =>
    queueRecap(supabase, { guildId, streamId, dueAt }),
  );

  // The end can come in after the start of the next part, which found nothing
  // to join then.
  const live = await retry(() => getLiveStream(supabase, channel.broadcasterId), delays);
  if (!live?.streamId || !live.startedAt || live.streamId === streamId) return;
  await recapOnStreamStart({ ...channel, streamId: live.streamId, startedAt: live.startedAt }, delays);
}
