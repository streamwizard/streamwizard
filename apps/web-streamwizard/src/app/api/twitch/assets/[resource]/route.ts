import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@repo/supabase/next/server";
import { getTwitchProfile, getTwitchUserIdByUserId } from "@repo/supabase/queries/users/user";
import { reportError } from "@repo/sentry";
import { isEmoteSearchProvider, resolveEmoteLibrary, searchEmotes } from "@repo/twitch-assets";
import {
  answerSharedResource,
  ASSET_CACHE_CONTROL,
  isSharedResource,
  type ResourceAnswer,
  type SharedResource,
} from "@repo/twitch-assets/request";
import { orNull } from "@/lib/or-null";
import { isAssetRequestLimited, isUsersLookupLimited, takeSharedLookup } from "@/lib/twitch/lookup-limits";

/**
 * Twitch chat assets for signed-in app surfaces (the deck's chat tab, the
 * overlay editor's widgets), plus the live goals, poll, prediction and ad
 * schedule the goal, poll, prediction and ad widgets start from.
 *
 * The overlay has an equivalent route, but it authorises with a scene's
 * subscriber token — a credential the deck neither has nor should mint. Same
 * resolvers underneath, same Supabase-backed asset cache; only the way the
 * caller proves who it is differs, and the emote picker lookups are only here. Being same-origin, this one needs no CORS.
 * Its limits count per user (lib/twitch/lookup-limits).
 *
 * The broadcaster id comes from the session's Twitch integration and never
 * from the request, so this can't be used as an open Helix proxy.
 */

type Resource = SharedResource | "emote_library" | "emote_search";

/** Their widget settings link into the streamer's own Creator Dashboard, so the answer carries the login. */
const WITH_LOGIN = new Set<Resource>(["goals", "poll", "prediction", "ads"]);

function isResource(value: string): value is Resource {
  return isSharedResource(value) || value === "emote_library" || value === "emote_search";
}

export async function GET(
  req: NextRequest,
  ctx: RouteContext<"/api/twitch/assets/[resource]">,
) {
  const { resource } = await ctx.params;

  if (!isResource(resource)) {
    return NextResponse.json({ error: "Unknown resource" }, { status: 404 });
  }

  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (isAssetRequestLimited(user.id)) return rateLimited();

  try {
    const broadcasterId = await getTwitchUserIdByUserId(supabase, user.id);
    if (!broadcasterId) {
      return NextResponse.json({ error: "No Twitch integration" }, { status: 403 });
    }

    const [body, login] = await Promise.all([
      handle(resource, broadcasterId, user.id, req.nextUrl.searchParams),
      WITH_LOGIN.has(resource) ? twitchLogin(supabase) : null,
    ]);
    if ("error" in body) {
      return NextResponse.json(body, { status: body.status });
    }
    return NextResponse.json(WITH_LOGIN.has(resource) ? { ...body.data, login } : body.data, {
      headers: { "Cache-Control": body.cacheControl },
    });
  } catch (error) {
    reportError(error, `api/twitch/assets/${resource}`);
    return NextResponse.json({ error: "Upstream failure" }, { status: 502 });
  }
}

const rateLimited = () =>
  NextResponse.json({ error: "Rate limited" }, { status: 429, headers: { "Retry-After": "60" } });

/** Only for a link in the settings, so the widget's own data still comes when this read fails. */
async function twitchLogin(supabase: Awaited<ReturnType<typeof createClient>>): Promise<string | null> {
  const profile = await orNull(getTwitchProfile(supabase), "api/twitch/assets: login");
  return profile?.twitch_username?.trim().toLowerCase() || null;
}

async function handle(
  resource: Resource,
  broadcasterId: string,
  userId: string,
  params: URLSearchParams,
): Promise<ResourceAnswer> {
  switch (resource) {
    // The editor's emote picker: every emote group the channel has.
    case "emote_library":
      return { data: { sections: await resolveEmoteLibrary(broadcasterId) }, cacheControl: ASSET_CACHE_CONTROL };

    // The emote picker's search across all of 7TV or FFZ.
    case "emote_search": {
      const provider = params.get("provider")?.trim() ?? "";
      if (!isEmoteSearchProvider(provider)) return { error: "Unknown provider", status: 400 };
      const q = params.get("q")?.trim() ?? "";
      if (q.length < 2 || q.length > 50) return { error: "Search must be 2 to 50 characters", status: 400 };
      const emotes = await searchEmotes(provider, q);
      if (!emotes) return { error: "The emote search didn't answer", status: 502 };
      return { data: { emotes }, cacheControl: "private, max-age=300" };
    }

    default:
      return answerSharedResource(resource, broadcasterId, params, {
        usersLimit: { isLimited: () => isUsersLookupLimited(userId), allowFetch: takeSharedLookup },
      });
  }
}
