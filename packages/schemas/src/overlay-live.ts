import { z } from "zod";

/**
 * What a workflow changed about overlay elements on stream, as overlays get it:
 * from the database when they load, and in a `workflow.overlay_state` message
 * on the user's room after every change. The rows are `overlay_item_live_states`,
 * written only by `apply_overlay_item_live_op`.
 */

export const OVERLAY_LIVE_STATE_EVENT = "workflow.overlay_state";

/** Sent when an element was added outside the editor, so an overlay that is open can pick it up. */
export const OVERLAY_ITEMS_ADDED_EVENT = "overlay.items_added";

export const LIVE_TEXT_MAX = 500;

export const overlayItemLiveStateSchema = z.object({
  itemId: z.guid(),
  sceneId: z.guid(),
  /** Goes up with every change; a lower one that arrives later is old news. */
  revision: z.number().int(),
  /** Null here and below: as designed. */
  visible: z.boolean().nullable(),
  text: z.string().max(LIVE_TEXT_MAX).nullable(),
  timer: z
    .object({
      /** What it showed when it was last changed: time left for a countdown, time passed for a stopwatch. */
      ms: z.number().min(0),
      /** How long it has been running since then, or null while it stands still. Not a time of day: the PC's clock may be off. */
      runningForMs: z.number().min(0).nullable(),
    })
    .nullable(),
});
export const overlayItemLiveStatesSchema = z.array(overlayItemLiveStateSchema);
export type OverlayItemLiveState = z.infer<typeof overlayItemLiveStateSchema>;

export const overlayItemsAddedSchema = z.object({ sceneId: z.guid() });

/** What can be done to an element, and the answer when it can't. */
export type OverlayLiveOp =
  | { op: "show" | "hide" | "toggle" | "timer_start" | "timer_pause" | "timer_restart" | "reset" }
  /** Null puts the designed text back. */
  | { op: "set_text"; text: string | null }
  /** Negative takes time off. */
  | { op: "timer_add"; ms: number };

export const overlayLiveOpResultSchema = z.union([
  z.object({ outcome: z.literal("ok"), state: overlayItemLiveStateSchema }),
  z.object({ outcome: z.enum(["gone", "wrong_type", "not_started_by_workflow"]) }),
]);
export type OverlayLiveOpResult = z.infer<typeof overlayLiveOpResultSchema>;
