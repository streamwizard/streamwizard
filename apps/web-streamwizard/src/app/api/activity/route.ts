import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@repo/supabase/next/server";
import { createWindowLimit } from "@repo/ttl-cache/window-limit";
import { isInternalEmail, parseSessionId, sendsEvents } from "@repo/posthog/server";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { countAccountVisit } from "@repo/supabase/queries/users/account-visits";
import { isRelayedEvent, RELAYED_EVENTS } from "@/lib/tracking/activity-events";
import { track } from "@/lib/tracking/track";

/**
 * POST /api/activity — the dashboard reporting an action that no server action
 * sees. See lib/tracking/activity-events.ts for which ones and why.
 *
 * A route handler rather than a server action: Next runs a client's server
 * actions one at a time, so a tracking action would queue in front of Save.
 * Named "activity" because "track", "analytics" and "collect" are on every
 * ad-block list.
 *
 * It only ever writes an analytics event about the caller's own account, but
 * it is still a cookie-authenticated POST, so it refuses cross-site callers,
 * unknown events, oversized bodies and anyone sending more than a person
 * clicking could.
 */

const MAX_BODY_BYTES = 2048;
const MAX_REQUESTS_PER_MINUTE = 30;
const isRateLimited = createWindowLimit({ limit: MAX_REQUESTS_PER_MINUTE, windowMs: 60_000, maxEntries: 5000 });

// Browsers put Sec-Fetch-Site on every fetch and a page cannot forge it. The
// few that predate the header fall back to comparing Origin with our own host.
function isSameOrigin(request: NextRequest): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === request.headers.get("host");
  } catch {
    return false;
  }
}

function refuse(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

// Null when there is nothing to send: today was already counted, by another
// tab or another server, or the account is one of ours. A count that failed
// sends nothing either, and is reported.
async function firstVisitToday(user: { id: string; email: string | null }) {
  if (!sendsEvents() || isInternalEmail(user.email)) return null;
  try {
    const visit = await countAccountVisit(supabaseAdmin, user.id);
    return visit && { days_since_last_visit: visit.daysSinceLastVisit };
  } catch (error) {
    reportError(error, "activity.count-visit", { userId: user.id });
    return null;
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return refuse("Forbidden", 403);

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return refuse("Body too large", 413);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return refuse("Invalid JSON", 400);
  }
  if (typeof body !== "object" || body === null) return refuse("Invalid body", 400);
  const { event, properties: input, session_id } = body as {
    event?: unknown;
    properties?: unknown;
    session_id?: unknown;
  };
  if (!isRelayedEvent(event)) return refuse("Unknown event", 400);
  const properties = RELAYED_EVENTS[event](
    typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {},
  );
  if (!properties) return refuse("Invalid properties", 400);

  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) return refuse("Unauthorized", 401);
  if (isRateLimited(claims.sub)) return refuse("Too many requests", 429);

  const user = { id: claims.sub, email: typeof claims.email === "string" ? claims.email : null };
  if (event === "account_active") {
    const visit = await firstVisitToday(user);
    if (!visit) return new NextResponse(null, { status: 204 });
    Object.assign(properties, visit);
  }

  await track(
    event,
    properties,
    user,
    // Only sent by a browser that accepted cookies. A malformed one is left
    // off rather than refused.
    { relayed: true, sessionId: parseSessionId(session_id) },
  );
  return new NextResponse(null, { status: 204 });
}
