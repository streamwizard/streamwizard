"use server";

import { reportError } from "@repo/sentry";
import { guidSchema } from "@repo/schemas/ids";
import { OVERLAY_ITEMS_ADDED_EVENT } from "@repo/schemas/overlay-live";
import { getOverlayItems, getOverlaySceneRow, insertOverlayItemsReturningRows } from "@repo/supabase/queries/overlays/overlays";
import { overlayItemFromDbRow } from "@repo/ui/components/overlay/types/item";
import { broadcastToUser } from "@repo/ws-client";
import { revalidatePath } from "next/cache";
import { createOverlayScene } from "@/actions/overlays/scenes";
import { createWorkflowPlayerWidgetRootItems } from "@/components/overlays/widgets/workflow-player/workflow-player-widget-definition";
import { ActionError, toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { env } from "@/lib/env";
import { overlayItemColumns } from "@/lib/overlays/overlay-items";
import { overlayItemSchema } from "@/schemas/overlay";
import { track } from "@/lib/tracking/track";

const NEW_OVERLAY_NAME = "Workflow overlay";

/**
 * Puts a Workflow player in one of the streamer's overlays, from the workflow
 * builder. `overlayId` null makes a new overlay for it. An overlay that is
 * open in OBS picks the player up by itself.
 */
export async function addWorkflowPlayer(overlayId: string | null): Promise<{ data: { itemId: string; overlayName: string; newOverlay: boolean } | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Your session ran out. Refresh the page and sign in again." };
  const parsed = guidSchema.nullable().safeParse(overlayId);
  if (!parsed.success) return { data: null, error: "That overlay doesn't exist." };

  try {
    let sceneId = parsed.data;
    if (!sceneId) {
      const created = await createOverlayScene({ name: NEW_OVERLAY_NAME });
      if (!created.data) throw new ActionError(created.error ?? "Couldn't make an overlay.");
      sceneId = created.data.id;
    }
    const [{ data: scene }, { data: rows, error: itemsError }] = await Promise.all([
      getOverlaySceneRow(ctx.supabase, sceneId, ctx.user.id),
      getOverlayItems(ctx.supabase, sceneId),
    ]);
    if (!scene) throw new ActionError("That overlay doesn't exist.");
    if (itemsError) throw itemsError;

    const items = rows.map(overlayItemFromDbRow);
    const [player] = createWorkflowPlayerWidgetRootItems({
      scene: { ...scene, items },
      maxZ: Math.max(0, ...items.map((item) => item.z_index)),
      nextId: () => crypto.randomUUID(),
    });
    const { data: inserted, error } = await insertOverlayItemsReturningRows(ctx.supabase, [
      { scene_id: sceneId, ...overlayItemColumns(overlayItemSchema.parse(player)) },
    ]);
    const itemId = inserted?.[0]?.id;
    if (error || !itemId) throw error ?? new Error("the new Workflow player came back without an id");

    const told = await broadcastToUser(ctx.user.id, OVERLAY_ITEMS_ADDED_EVENT, { sceneId }, { wsServerUrl: env.WS_SERVER_URL });
    if (!told.ok && (told.reason === "network" || told.reason === "signing")) reportError(told.error, "workflows.player-added");
    await track("widget_added", { overlay_id: sceneId, widget: "workflow_player_widget", custom: false }, ctx.user);
    revalidatePath("/dashboard/overlays");
    return { data: { itemId, overlayName: scene.name, newOverlay: parsed.data === null }, error: null };
  } catch (error) {
    return { data: null, error: toActionError(error, "workflows.add-player", "Couldn't add the Workflow player. Try again in a minute.") };
  }
}
