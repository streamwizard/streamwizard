import type * as SentrySdk from "@sentry/nextjs";
import { hasGrantedConsent } from "@repo/posthog";

// Session Replay is the one Sentry feature that isn't error capture: it records
// (masked) DOM interactions for a sample of sessions, whether or not anything
// went wrong. That isn't strictly necessary to run the service, so it rides on
// the same consent as PostHog instead of starting on every page load. Error
// reports themselves are still captured regardless of the cookie choice.
//
// CMS draft previews (/preview/...) are never recorded, consent or not: a
// recording holds the page's address and what is on it.

type Replay = ReturnType<typeof SentrySdk.replayIntegration>;

/** Kept, so leaving for a preview can stop it before the address changes. */
let replay: Replay | null = null;

/** Whether the page at this address, absolute or not, may be recorded. */
function mayRecord(url: string): boolean {
  return !new URL(url, window.location.origin).pathname.startsWith("/preview/");
}

/**
 * Replay for this page, or nothing: no consent, or a page that isn't recorded.
 * For Sentry.init (instrumentation-client.ts) and for enableSentryReplay.
 */
export function replayIntegrations(sdk: typeof SentrySdk, redact: (text: string) => string): Replay[] {
  if (!hasGrantedConsent() || !mayRecord(window.location.href)) return [];
  replay = sdk.replayIntegration({
    // Recording goes on after a preview, in the same document. The browser's
    // list of requests still names the ones made for it.
    beforeAddRecordingEvent: (event) => JSON.parse(redact(JSON.stringify(event))) as typeof event,
  });
  return [replay];
}

/** Starts recording if this page may be. The cookie banner calls it on accept, SentryReplayPages after every navigation. */
export async function enableSentryReplay(): Promise<void> {
  if (process.env.NODE_ENV === "development" || !hasGrantedConsent() || !mayRecord(window.location.href)) return;
  // Does nothing when it is recording already.
  if (replay) return replay.startBuffering();

  const [sdk, { redactPreviewPath }] = await Promise.all([import("@sentry/nextjs"), import("@repo/sentry")]);
  // Without a client Sentry.init is still to come, and adds it.
  if (replay || !sdk.getClient()) return;
  for (const integration of replayIntegrations(sdk, redactPreviewPath)) sdk.addIntegration(integration);
}

/**
 * Before the router goes to `url`: stops recording when that page isn't
 * recorded. What wasn't sent yet is dropped, because sending happens later,
 * when the address is the preview's.
 */
export function stopReplayBefore(url: string): void {
  if (replay && !mayRecord(url)) void replay.stop({ flush: false });
}
