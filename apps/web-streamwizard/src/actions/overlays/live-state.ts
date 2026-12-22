"use server";

import { reportError } from "@repo/sentry";
import { guidSchema } from "@repo/schemas/ids";
import { OVERLAY_LIVE_STATE_EVENT } from "@repo/schemas/overlay-live";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { applyOverlayItemLiveOp } from "@repo/supabase/queries/overlays/live-states";
import { broadcastToUser } from "@repo/ws-client";
import { toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { env } from "@/lib/env";

/** Puts one element back as designed, after a workflow showed, hid or changed it. Open overlays follow right away. */
export async function resetOverlayItemLiveState(itemId: string): Promise<{ success: boolean; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: "Your session ran out. Refresh the page and sign in again." };
  const parsed = guidSchema.safeParse(itemId);
  if (!parsed.success) return { success: false, error: "That element doesn't exist." };

  try {
    // Owners can't write live states themselves; the function checks that the element is theirs.
    const result = await applyOverlayItemLiveOp(supabaseAdmin, ctx.user.id, parsed.data, { op: "reset" });
    if (result.outcome !== "ok") return { success: false, error: "That element doesn't exist." };
    const told = await broadcastToUser(ctx.user.id, OVERLAY_LIVE_STATE_EVENT, result.state, { wsServerUrl: env.WS_SERVER_URL });
    if (!told.ok && (told.reason === "network" || told.reason === "signing")) reportError(told.error, "overlays.reset-live-state");
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "overlays.reset-live-state", "Couldn't put it back. Try again in a minute.") };
  }
}
