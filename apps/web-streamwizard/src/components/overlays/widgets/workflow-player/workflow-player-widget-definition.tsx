// No "use client": the workflow builder's server action makes a player with this too.
import type { OverlayItem } from "@repo/ui/components/overlay/types/item";
import { WORKFLOW_PLAYER_WIDGET_DEFAULT_SIZE, createDefaultWorkflowPlayerWidgetConfig } from "@repo/ui/overlay";
import type { CreateRootItemContext } from "@/components/overlays/registry/overlay-widget-registry.types";
import { createCenteredRootItem } from "@/components/overlays/registry/create-root-item";

export { WORKFLOW_PLAYER_WIDGET_DEFAULT_SIZE } from "@repo/ui/overlay";

/** Places one Workflow player, centred, labelled "Workflow player 2" and so on. */
export function createWorkflowPlayerWidgetRootItems(ctx: CreateRootItemContext): OverlayItem[] {
  return [
    createCenteredRootItem(ctx, {
      type: "workflow_player_widget",
      size: WORKFLOW_PLAYER_WIDGET_DEFAULT_SIZE,
      label: "Workflow player",
      config: createDefaultWorkflowPlayerWidgetConfig(),
    }),
  ];
}
