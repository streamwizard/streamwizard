import posthog from "posthog-js";
import type { AppEvent, EventProps } from "./event-map";
import { isPostHogOn } from "./init";

export type { AppEvent, EventMap } from "./event-map";

// Browser capture, so it follows the visitor's cookie choice. That makes it
// right for the public pages and wrong for anything a signed-in user does:
// most of them decline, their id then changes daily, and the event can't be
// tied to the account. Those go through `trackServer` instead.
export function captureEvent<E extends AppEvent>(event: E, ...[properties]: EventProps<E>) {
  if (isPostHogOn()) posthog.capture(event, properties);
}

// For the moment a visitor leaves (pagehide, a hidden tab): sent with
// sendBeacon so the browser still delivers it once the page is gone.
export function captureEventOnLeave<E extends AppEvent>(event: E, ...[properties]: EventProps<E>) {
  if (isPostHogOn()) posthog.capture(event, properties, { transport: "sendBeacon" });
}
