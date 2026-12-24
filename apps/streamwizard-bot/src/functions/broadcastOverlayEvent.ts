import { supabase } from "@repo/supabase";
import { resolveBroadcasterUserId } from "@repo/supabase/queries/users/broadcaster-user";
import type { OverlayEventType } from "@repo/types/overlay-ws";
import { overlayWsClient } from "../overlay-ws-client";
import { enrichOverlayEvent } from "./enrichOverlayEvent";

export async function broadcastOverlayEvent(
  broadcasterId: string,
  type: OverlayEventType,
  payload: unknown
): Promise<void> {
  const userId = await resolveBroadcasterUserId(supabase, broadcasterId);
  if (!userId) return;

  // Adds badge image URLs and the subject's avatar when they're already
  // cached. Cache-only and additive, so this never reaches Helix and never
  // changes a field a widget already reads. It can await a cache read, but
  // only within its own short budget.
  overlayWsClient.send({
    userId,
    type,
    payload: await enrichOverlayEvent(broadcasterId, type, payload),
  });
}
