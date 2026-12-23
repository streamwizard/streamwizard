import { supabase } from "@repo/supabase";
import type { getOverlayRoom } from "@repo/supabase/queries/overlays/overlays";
import { selectOverlayWidgetCode } from "@repo/supabase/queries/overlays/widgets";
import { isGuid } from "@repo/schemas/ids";
import { overlayEvents } from "@repo/schemas/widgets/overlay-events";
import { reportError } from "@repo/sentry";
import type { ConnectionData } from "@/types/connections";

// An overlay link only gets the events that the saved widgets of its overlay
// use (@repo/schemas/widgets/overlay-events). That is worked out when the
// socket opens, and again by the minute round of modules/revoke when the
// overlay got other elements.

/** An overlay link's scene, with its elements. */
export type OverlayRoom = NonNullable<Awaited<ReturnType<typeof getOverlayRoom>>["data"]>;
type OverlaySocket = NonNullable<ConnectionData["overlay"]>;

/** The same text for the same kinds of elements, whatever their number or order. */
function elementsOf(room: OverlayRoom): string {
  return [...new Set(room.items.map((item) => `${item.type}:${item.type === "custom_widget" ? item.widget_id : ""}`))].sort().join();
}

/** Everything the authors of the overlay's custom widgets wrote. */
async function customCodeOf(room: OverlayRoom): Promise<string> {
  const ids = room.items.flatMap((item) => (item.type === "custom_widget" && isGuid(item.widget_id) ? [item.widget_id] : []));
  if (ids.length === 0) return "";
  const { data, error } = await selectOverlayWidgetCode(supabase, room.user_id, [...new Set(ids)]);
  if (error) throw error;
  return data.map((widget) => `${widget.html}\n${widget.js}\n${JSON.stringify(widget.fields)}`).join("\n");
}

/**
 * What an overlay link's socket gets. `current` is what it had, and comes back
 * unchanged while the overlay has the same elements.
 */
export async function overlaySocket(room: OverlayRoom, current?: OverlaySocket): Promise<OverlaySocket> {
  const elements = elementsOf(room);
  if (current?.elements === elements) return current;
  const types = room.items.map((item) => item.type);
  try {
    return { elements, events: overlayEvents(types, await customCodeOf(room)) };
  } catch (error) {
    // The overlay works without its custom code: only events for moderators
    // wait. No `elements`, so the next round tries again.
    reportError(error, "ws-server.overlay-events", { sceneId: room.id });
    return { events: overlayEvents(types) };
  }
}
