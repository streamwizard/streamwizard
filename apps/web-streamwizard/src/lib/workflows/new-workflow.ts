import "server-only";
import { listOverlayElements, WORKFLOW_PLAYER_ITEM_TYPE } from "@repo/supabase/queries/overlays/workflow-players";
import type { TriggerDef } from "@repo/workflows/catalog/types";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import { startInTimeZone } from "@repo/workflows/definition/time-zone";
import { isTimeZone } from "@repo/workflows/schedule/schedule";
import type { AuthContext } from "@/lib/auth";
import { persistWorkflow } from "./persist";

/** What every new workflow gets from the streamer's own account, whatever it's made from. */

export const SIGNED_OUT = "Your session ran out. Refresh the page and sign in again.";

/** The browser's timezone, or UTC when it isn't one. */
export function ownTimeZone(timeZone: unknown): string {
  return typeof timeZone === "string" && timeZone.length <= 64 && isTimeZone(timeZone) ? timeZone : "UTC";
}

/** The streamer's first visible Workflow player, for steps that play in an overlay. */
export async function firstPlayerId(ctx: AuthContext): Promise<string | null> {
  const players = await listOverlayElements(ctx.supabase, ctx.user.id, WORKFLOW_PLAYER_ITEM_TYPE);
  return players.find((player) => player.isVisible)?.id ?? null;
}

/** A workflow that only knows what starts it, switched off. Gives its id. */
export async function makeBlankWorkflow(ctx: AuthContext, trigger: Pick<TriggerDef, "type">, name: string, timeZone: unknown): Promise<string> {
  const zone = ownTimeZone(timeZone);
  const { workflowId } = await persistWorkflow(ctx, {
    target: { source: "blank" },
    name,
    definition: { ...startInTimeZone(definitionWithTrigger(trigger.type), "trigger", zone), timeZone: zone },
    enabled: false,
    expectedVersion: null,
  });
  return workflowId;
}
