import { NextResponse, type NextRequest } from "next/server";
import { reportError } from "@repo/sentry";
import { liveFollowerTotal, liveSubscriberTotal, resolveGame } from "@repo/twitch-assets";
import {
  answerSharedResource,
  ASSET_CACHE_CONTROL,
  isSharedResource,
  LIVE_CACHE_CONTROL,
  type ResourceAnswer,
  type SharedResource,
} from "@repo/twitch-assets/request";
import {
  bearerToken,
  broadcasterIdForToken,
  corsHeaders,
  isRateLimited,
  isUsersLookupLimited,
  isWidgetApiToken,
  takeUsersHelixBudget,
} from "@/lib/widget-api";

/**
 * Twitch lookups for overlay widgets.
 *
 * A widget can display any URL it already knows, but EventSub only gives it
 * ids: `badges[].set_id`, a cheermote `prefix`, a `user_id`. Helix has the
 * pictures, and the iframe can reach neither Helix (CSP) nor a credential
 * (it ships to every viewer). This route is the bridge — same origin, so the
 * existing `connect-src` already allows it, with the app token staying here.
 *
 * Two response policies, and the difference is the whole point:
 *
 *   Assets (badges, cheermotes, users, game, emotes) — Supabase-cached, and
 *   safe to let the browser hold briefly. A stale badge is an old picture.
 *
 *   Live counters (followers, subscribers, stream, goals, poll, prediction, ads, labels) — `no-store`, never cached
 *   anywhere. A goal widget refreshing mid-stream must come back with the true
 *   number, not the one that was true when some cache filled.
 *
 *   Credits sit between the two: no-store while the stream runs, a few minutes
 *   once it has ended (nothing changes after that). The handler picks per call.
 */

type Resource = SharedResource | "game" | "followers" | "subscribers";

function isResource(value: string): value is Resource {
  return isSharedResource(value) || value === "game" || value === "followers" || value === "subscribers";
}

export function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(req) });
}

export async function GET(req: NextRequest, ctx: RouteContext<"/api/twitch/[resource]">) {
  const { resource } = await ctx.params;
  const headers = corsHeaders(req);

  if (!isResource(resource)) {
    return NextResponse.json({ error: "Unknown resource" }, { status: 404, headers });
  }

  // Header only, like every widget API: a token in a query string ends up in
  // server logs, referrers and error reports.
  const token = bearerToken(req);
  if (!token) {
    return NextResponse.json({ error: "Missing token" }, { status: 401, headers });
  }

  if (!isWidgetApiToken(token)) {
    return NextResponse.json({ error: "Not found or unauthorized" }, { status: 403, headers });
  }
  if (isRateLimited(token)) {
    return NextResponse.json({ error: "Rate limited" }, { status: 429, headers });
  }

  try {
    // Never from the request. See broadcasterIdForToken.
    const broadcasterId = await broadcasterIdForToken(token);
    if (!broadcasterId) {
      return NextResponse.json(
        { error: "Not found or unauthorized" },
        { status: 403, headers }
      );
    }

    const body = await handle(resource, broadcasterId, req.nextUrl.searchParams);
    if ("error" in body) {
      return NextResponse.json(body, { status: body.status, headers });
    }
    return NextResponse.json(body.data, {
      headers: { ...headers, "Cache-Control": body.cacheControl },
    });
  } catch (error) {
    reportError(error, `api/twitch/${resource}`);
    return NextResponse.json({ error: "Upstream failure" }, { status: 502, headers });
  }
}

async function handle(resource: Resource, broadcasterId: string, params: URLSearchParams): Promise<ResourceAnswer> {
  switch (resource) {
    case "game": {
      const id = params.get("id")?.trim();
      if (!id) return { error: "Missing id", status: 400 };
      if (!/^\d+$/.test(id)) return { error: "Id must be a numeric game id", status: 400 };
      return { data: { game: (await resolveGame(id)) ?? null }, cacheControl: ASSET_CACHE_CONTROL };
    }

    case "followers":
      return { data: { total: await liveFollowerTotal(broadcasterId) }, cacheControl: LIVE_CACHE_CONTROL };

    case "subscribers":
      return { data: { total: await liveSubscriberTotal(broadcasterId) }, cacheControl: LIVE_CACHE_CONTROL };

    default:
      return answerSharedResource(resource, broadcasterId, params, {
        usersLimit: { isLimited: () => isUsersLookupLimited(broadcasterId), allowFetch: takeUsersHelixBudget },
      });
  }
}
