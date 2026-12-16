import { headers } from "next/headers";
import {
  configureTracking,
  isInternalEmail,
  trackServer,
  type AppEvent,
  type EventMap,
  type PersonUpdate,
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
}

// Whoever the session cookie says is signed in. Never an id the browser sent
// along as an argument: that would let anyone file events under another
// account.
async function currentUser(): Promise<TrackedUser | null> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) return null;
  return { id: claims.sub, email: typeof claims.email === "string" ? claims.email : null };
}

interface TrackActionOptions {
  relayed?: boolean;
  // An account milestone: "update" builds or refreshes the account's PostHog
  // person with its email, "forget" takes the email off it (account deleted).
  // Only for the milestones listed in the analytics rule, so the profile
  // stays a short list of moments PostHog Workflows can key on.
  profile?: "update" | "forget";
  // The browser's replay session (parsed by the caller), so the event shows
  // up on that recording and in replay filters.
  sessionId?: string;
}

// The person update for a milestone. The email comes from the session, never
// from the browser.
function personUpdate(profile: TrackActionOptions["profile"], email: string | null | undefined): PersonUpdate | undefined {
  if (profile === "forget") return { email: null };
  if (profile === "update") return email ? { email } : {};
  return undefined;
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
  try {
    const account = user ?? (await currentUser());
    if (!account) return;
    trackServer(account.id, event, properties, {
      request: { headers: await headers() },
      internal: isInternalEmail(account.email),
      relayed: options?.relayed,
      person: personUpdate(options?.profile, account.email),
      sessionId: options?.sessionId,
    });
  } catch (error) {
    reportError(error, "posthog: track");
  }
}
