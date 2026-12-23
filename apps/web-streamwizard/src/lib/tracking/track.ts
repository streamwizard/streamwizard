import { headers } from "next/headers";
import {
  configureTracking,
  isInternalEmail,
  sendsEvents,
  syncMarketingConsent,
  trackServer,
  trackSignedOut,
  type AppEvent,
  type EventMap,
  type LoginFailure,
  type PersonUpdate,
  type SetupStep,
} from "@repo/posthog/server";
import { reportError } from "@repo/sentry";
import { createClient } from "@repo/supabase/next/server";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { isAnalyticsOptedOut } from "@repo/supabase/queries/users/analytics-opt-outs";

configureTracking({
  app: "web-streamwizard",
  onError: (error) => reportError(error, "posthog: server capture"),
  isOptedOut: (userId) => isAnalyticsOptedOut(supabaseAdmin, userId),
});

interface TrackedUser {
  id: string;
  email?: string | null;
  // Twitch puts the display name in full_name; the Supabase user and the
  // session claims both carry it.
  user_metadata?: { full_name?: unknown } | null;
}

// Whoever the session cookie says is signed in. Never an id the browser sent
// along as an argument: that would let anyone file events under another
// account.
async function currentUser(): Promise<TrackedUser | null> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) return null;
  return {
    id: claims.sub,
    email: typeof claims.email === "string" ? claims.email : null,
    user_metadata: claims.user_metadata,
  };
}

interface TrackActionOptions {
  relayed?: boolean;
  // An account milestone: "update" builds or refreshes the account's PostHog
  // person with its email and display name, "forget" takes both off it
  // (account deleted).
  // Only for the milestones listed in the analytics rule, so the profile
  // stays a short list of moments PostHog Workflows can key on.
  profile?: "update" | "forget";
  // With "update": the setup step this action completes (setup emails).
  reached?: SetupStep;
  // The browser's replay session (parsed by the caller), so the event shows
  // up on that recording and in replay filters.
  sessionId?: string;
}

// The person update for a milestone. The email and name come from the
// session, never from the browser.
function personUpdate(options: TrackActionOptions | undefined, account: TrackedUser): PersonUpdate | undefined {
  if (options?.profile === "forget") return { email: null, name: null };
  if (options?.profile !== "update") return undefined;
  const name = account.user_metadata?.full_name;
  return {
    ...(account.email ? { email: account.email } : {}),
    ...(typeof name === "string" && name.trim() ? { name: name.trim() } : {}),
    ...(options.reached ? { reached: options.reached } : {}),
  };
}

// Records an account action from a server action or route handler. Pass `user`
// when the caller already has it; otherwise it is read from the session.
// Never throws: tracking must not fail the action it describes.
export async function track<E extends AppEvent>(
  event: E,
  properties: EventMap[E],
  user?: TrackedUser,
  options?: TrackActionOptions,
): Promise<void> {
  if (!sendsEvents()) return;
  try {
    const account = user ?? (await currentUser());
    if (!account) return;
    trackServer(account.id, event, properties, {
      request: { headers: await headers() },
      internal: isInternalEmail(account.email),
      relayed: options?.relayed,
      person: personUpdate(options, account),
      sessionId: options?.sessionId,
    });
  } catch (error) {
    reportError(error, "posthog: track");
  }
}

// A sign-in that went wrong, with the reason. Under the account when we got as
// far as knowing it, otherwise under nobody.
export async function trackLoginFailed(reason: LoginFailure, user?: TrackedUser): Promise<void> {
  if (user) return track("login_failed", { reason }, user);
  try {
    trackSignedOut("login_failed", { reason }, { request: { headers: await headers() } });
  } catch (error) {
    reportError(error, "posthog: login failed");
  }
}

// Mirrors a marketing email answer onto the account's PostHog person, so
// Workflows only mails people who said yes. The email comes from the session
// user the caller already authenticated, never from the browser.
// Never throws: the answer is already saved, and a failed sync is reported.
export async function trackMarketingConsent(
  user: TrackedUser,
  consent: Parameters<typeof syncMarketingConsent>[1],
): Promise<void> {
  try {
    syncMarketingConsent(user.id, consent, {
      request: { headers: await headers() },
      internal: isInternalEmail(user.email),
      email: user.email,
    });
  } catch (error) {
    reportError(error, "posthog: marketing consent");
  }
}
