import posthog from "posthog-js";
import { captureEvent } from "./events";
import { isPostHogOn, startReplay } from "./init";
import { countDroppedPageView } from "./page-count";

// Fired on `window` when the visitor accepts analytics. The SDK drops every
// capture — `$identify` included — while consent is pending (nothing is
// queued), and `opt_in_capturing()` then wipes persistence, so anything sent
// before the banner was answered is simply gone. Code that needs to redo work
// after acceptance (identify, Sentry replay) listens for this instead of
// polling the SDK.
export const CONSENT_GRANTED_EVENT = "posthog:consent-granted";

export type ConsentStatus = "granted" | "denied" | "pending";

export function getConsentStatus(): ConsentStatus {
  return posthog.get_explicit_consent_status();
}

export function hasGrantedConsent(): boolean {
  return getConsentStatus() === "granted";
}

// The id of this visit's replay, for an event that goes through our server
// (where PostHog cannot see the browser's session) to land on the recording
// and in replay filters. Only after a "yes": with no consent nothing is
// recorded, so there is nothing to link to.
export function getReplaySessionId(): string | undefined {
  if (!hasGrantedConsent()) return undefined;
  return posthog.get_session_id() || undefined;
}

export function grantConsent(): void {
  // Off, it only keeps the answer: there is nothing to send the event with.
  posthog.opt_in_capturing(isPostHogOn() ? undefined : { captureEventName: null });
  startReplay();
  countDroppedPageView();
  window.dispatchEvent(new Event(CONSENT_GRANTED_EVENT));
}

// With cookieless_mode "on_reject" the SDK handles the rest itself: it takes
// one distinct id for everybody who declined and keeps only the answer in the
// browser. From here on page views and clicks are counted, as the banner says,
// the page the visitor declined on included.
//
// `via` is how the "no" arrived. It goes out as one anonymous, cookieless
// event, so the share of visitors who accept can be worked out at all:
// accepts were counted ($opt_in), declines were not.
export function denyConsent(via: "button" | "gpc"): void {
  posthog.opt_out_capturing();
  countDroppedPageView();
  captureEvent("consent_declined", { via });
}

// Global Privacy Control (navigator.globalPrivacyControl) is the browser
// saying "don't track me" before we can ask. posthog-js 1.38x doesn't read
// it, so the banner does: a visitor with it on is treated as having declined,
// with no banner. Not Do-Not-Track — that header is deprecated and browsers
// ship it on by default, so it says nothing about the person.
export function hasGlobalPrivacyControl(): boolean {
  if (typeof navigator === "undefined") return false;
  return (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
}

export function onConsentGranted(callback: () => void): () => void {
  window.addEventListener(CONSENT_GRANTED_EVENT, callback);
  return () => window.removeEventListener(CONSENT_GRANTED_EVENT, callback);
}

export function resetCookieConsent(): void {
  posthog.clear_opt_in_out_capturing();
  window.location.reload();
}
