import posthog from "posthog-js";
import { isPostHogOn } from "./init";

// The SDK drops everything while the visitor hasn't answered the cookie banner,
// so the page they answer on was not counted when it opened.
let dropped = false;

/** Counts one view of the page that is open now. */
export function countPageView(): void {
  if (!isPostHogOn()) return;
  dropped = posthog.get_explicit_consent_status() === "pending";
  posthog.capture("$pageview", { $current_url: window.location.href });
}

/**
 * Counts the open page after an answer, only when its own view was dropped.
 * When the browser answers by itself (Global Privacy Control), that can be
 * before the page was counted at all, and then its own view still comes.
 */
export function countDroppedPageView(): void {
  if (dropped) countPageView();
}
