import type { OverlayQueue } from "@repo/schemas/viewer-queue";
import { supabase } from "@repo/supabase";
import { getOverlayQueue } from "@repo/supabase/queries/commands/viewer-queue";
import { getTwitchIntegrationByBroadcasterId } from "@repo/supabase/queries/users/user";

const NO_QUEUE: OverlayQueue = { open: false, playing: [], next: [], waiting: 0, join: null };

/**
 * The viewer queue, for the queue widget. Never cached, and no `singleFlight`
 * either: the widget reads after "something changed", and a read that started
 * before the change would give it the old queue.
 */
export async function liveQueue(broadcasterId: string): Promise<OverlayQueue> {
  const { data, error } = await getTwitchIntegrationByBroadcasterId(supabase, broadcasterId);
  if (error) throw error;
  return data ? getOverlayQueue(supabase, data.user_id) : NO_QUEUE;
}
