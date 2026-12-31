import type { StreamOnlineEvent } from "@repo/schemas/eventsub/stream";
import { supabase } from "@repo/supabase";
import { dropPendingOnline, keepPendingOnline, takePendingOnline } from "@repo/supabase/queries/stream/live-status";
import { reportBroadcasterError } from "@repo/supabase/queries/users/broadcaster-error";

// stream.online can wait two minutes for Helix to list the stream. The webhook
// was answered by then, so Twitch won't send it again: the event is kept in the
// database meanwhile and picked up after a restart, or by the process that runs
// next to this one during a deploy (eventsub/resume-online.ts).
// None of this throws: without the database the stream is handled as if
// nothing was kept.

/** Whether the event is kept. When it isn't, there's nothing to take either. */
export async function keepOnline(event: StreamOnlineEvent): Promise<boolean> {
  const { broadcaster_user_id: id, broadcaster_user_name: name } = event;
  try {
    await keepPendingOnline(supabase, { id, name }, event);
    return true;
  } catch (error) {
    reportBroadcasterError(supabase, error, "pending-online.keep", id);
    return false;
  }
}

/** Whether this process is the one to handle the event. Yes when that can't be asked: twice is better than never. */
export async function takeOnline(event: StreamOnlineEvent): Promise<boolean> {
  try {
    return await takePendingOnline(supabase, event.broadcaster_user_id, event.id);
  } catch (error) {
    reportBroadcasterError(supabase, error, "pending-online.take", event.broadcaster_user_id);
    return true;
  }
}

/** Drops what is kept from before `endedAt`. A stream that started after a late stream.offline stays. */
export async function dropOnline(broadcasterId: string, endedAt: Date): Promise<void> {
  try {
    await dropPendingOnline(supabase, broadcasterId, endedAt);
  } catch (error) {
    reportBroadcasterError(supabase, error, "pending-online.drop", broadcasterId);
  }
}
