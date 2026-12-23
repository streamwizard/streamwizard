import { overlayItemFromDbRow } from "@repo/ui/components/overlay/types/item";
import { NextResponse, type NextRequest } from "next/server";
import { loadOverlayBySubscriberToken } from "@/lib/overlay-loader";
import { bearerToken, isPlausibleToken, isRateLimited } from "@/lib/widget-api";

/**
 * The elements and live states of the overlay this subscriber token belongs
 * to: what the page itself was rendered with, as it is now. The open page asks
 * for it after a lost connection and when a workflow shows an element it
 * doesn't have. A route rather than a server action: an overlay stays open in
 * OBS for days, and action ids change with every deploy.
 */
export async function GET(req: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  const token = bearerToken(req);
  if (!isPlausibleToken(token)) return NextResponse.json({ error: "Not found or unauthorized" }, { status: 403, headers });
  if (isRateLimited(token)) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers });

  const result = await loadOverlayBySubscriberToken(token);
  if (!result.ok) {
    const missing = result.code === "SCENE_NOT_FOUND";
    return NextResponse.json({ error: missing ? "Not found or unauthorized" : result.message }, { status: missing ? 403 : 500, headers });
  }
  return NextResponse.json({ items: result.items.map(overlayItemFromDbRow), liveStates: result.liveStates }, { headers });
}
