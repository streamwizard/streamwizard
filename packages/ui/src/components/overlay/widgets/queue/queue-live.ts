import type { OverlayQueue } from "@repo/schemas/viewer-queue";
import type { LiveWidgetSpec } from "../../hooks/use-live-widget-state";

/** Null until it is read. */
type QueueWidgetState = OverlayQueue | null;

/** The event says only that the queue changed, so the widget asks for it again. */
export const QUEUE_LIVE: LiveWidgetSpec<OverlayQueue, OverlayQueue, QueueWidgetState, { type?: string }> = {
  resource: "queue",
  parse: (body) => body,
  empty: () => null,
  seed: (_empty, queue) => queue,
  applyFrame: (state) => state,
  readAgainOn: (frame) => frame.type === "streamwizard.viewer_queue",
};
