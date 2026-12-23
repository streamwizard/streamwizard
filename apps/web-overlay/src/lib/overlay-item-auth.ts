import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getOverlayItemById, getOverlaySceneBySubscriberToken } from "@repo/supabase/queries/overlays/overlays";
import type { Json } from "@repo/supabase";
import { isPlausibleToken } from "@/lib/widget-api";
import { isGuid } from "@repo/schemas/ids";

/**
 * Server actions the overlay page calls (clips, custom widgets) run on the
 * service role. They used to take the owner's user id and the item config as
 * arguments, so anyone could call them with another streamer's id and read
 * their clip library or mint signed MP4 URLs. They now take the overlay's own
 * credential instead: the scene's subscriber_token plus the item id. The
 * owner and the config are looked up here, never taken from the caller.
 */

export type AuthorizedOverlayItem = {
  /** The scene owner: the only tenant the action may read. */
  userId: string;
  type: string;
  config: Json;
};

/** PostgREST's "no row" from a `.single()` query. Any other error is a failed lookup. */
const NO_ROW = "PGRST116";

/** The item behind a (token, item id) pair, or null when there is none. Throws when a lookup fails. */
export async function resolveOverlayItem(
  subscriberToken: unknown,
  overlayItemId: unknown,
): Promise<AuthorizedOverlayItem | null> {
  if (!isPlausibleToken(subscriberToken) || typeof overlayItemId !== "string" || !isUuid(overlayItemId)) {
    return null;
  }
  const { data: scene, error: sceneError } = await getOverlaySceneBySubscriberToken(supabaseAdmin, subscriberToken);
  if (sceneError) throw sceneError;
  if (!scene) return null;
  // Scoped by scene id, so an item from another scene never matches.
  const { data: item, error: itemError } = await getOverlayItemById(supabaseAdmin, overlayItemId, scene.id);
  if (itemError && itemError.code !== NO_ROW) throw itemError;
  if (!item) return null;
  return { userId: scene.user_id, type: item.type, config: item.config };
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && isGuid(value);
}
