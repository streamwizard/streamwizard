import type { WorkflowOverlayCommand } from "@repo/schemas/workflow-overlay";
import type { StepContext, StepResult, StepServices } from "../types";

/**
 * Sends one command to a Workflow player. A player that is gone or hidden,
 * or an overlay that isn't open, skips the step: a raid clip ten minutes late
 * is worse than none, so nothing is retried.
 */
export async function deliverToPlayer(
  services: StepServices,
  ctx: StepContext,
  command: WorkflowOverlayCommand,
  done: string,
): Promise<StepResult> {
  const sceneId = await services.overlay.playerScene(ctx.userId, command.itemId);
  if (!sceneId) {
    return { skip: "The Workflow player was removed or hidden. Pick a player again." };
  }
  const delivery = await services.overlay.send(ctx.userId, sceneId, command);
  if (delivery === "not_open") return { skip: "Your overlay wasn't open in OBS." };
  if (delivery === "unavailable") return { skip: "Couldn't reach your overlay." };
  return { ok: true, message: done };
}
