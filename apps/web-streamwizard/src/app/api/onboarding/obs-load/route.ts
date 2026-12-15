import { NextResponse, type NextRequest } from "next/server";
import { guidSchema } from "@repo/schemas/ids";
import { hasOverlayLoadedInObs } from "@repo/supabase/queries/overlays/obs-loads";
import { reportError } from "@repo/sentry";
import { tryAuthContext } from "@/lib/auth";

/**
 * GET /api/onboarding/obs-load?scene=<id>: has this overlay loaded in OBS yet?
 * Polled by the onboarding wizard's OBS step every few seconds.
 *
 * A route handler rather than a server action: Next runs a client's server
 * actions one at a time, so a poll would queue in front of everything else
 * the wizard does. It is one primary-key read, and RLS keeps it to the
 * caller's own overlays.
 */
export async function GET(request: NextRequest) {
  const ctx = await tryAuthContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = guidSchema.safeParse(request.nextUrl.searchParams.get("scene"));
  if (!parsed.success) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { loaded, error } = await hasOverlayLoadedInObs(ctx.supabase, parsed.data);
  if (error) {
    reportError(error, "onboarding.obs-load", { sceneId: parsed.data });
    return NextResponse.json({ error: "Couldn't check OBS" }, { status: 500 });
  }
  return NextResponse.json({ loaded }, { headers: { "Cache-Control": "no-store" } });
}
