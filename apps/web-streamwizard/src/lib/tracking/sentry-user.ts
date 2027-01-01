import type * as SentrySdk from "@sentry/nextjs";

// Who is signed in, so Sentry can count how many people an error hits. Only the
// StreamWizard user id, never a name, an email or a Twitch id.
//
// Sentry loads when the browser is idle (instrumentation-client.ts), usually
// after the session is known. So the id waits here until Sentry has started.

let userId: string | null = null;
let sentry: Pick<typeof SentrySdk, "setUser"> | null = null;

function apply(): void {
  sentry?.setUser(userId ? { id: userId } : null);
}

/** Right after Sentry.init. */
export function startSentryUser(sdk: Pick<typeof SentrySdk, "setUser">): void {
  sentry = sdk;
  apply();
}

/** The signed-in user, or null after logging out. */
export function setSentryUser(id: string | null): void {
  userId = id;
  apply();
}
