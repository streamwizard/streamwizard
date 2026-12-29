import type { OverlayItem } from "@repo/ui/components/overlay/types/item";
import { QUEUE_WIDGET_DEFAULT_SIZE, createDefaultQueueWidgetConfig } from "@repo/ui/overlay";
import { createCenteredRootItem } from "@/components/overlays/registry/create-root-item";
import type { CreateRootItemContext } from "@/components/overlays/registry/overlay-widget-registry.types";

export { QUEUE_WIDGET_DEFAULT_SIZE } from "@repo/ui/overlay";

/** Places one queue widget, centred. */
export function createQueueWidgetRootItems(ctx: CreateRootItemContext): OverlayItem[] {
  return [createCenteredRootItem(ctx, { type: "queue_widget", size: QUEUE_WIDGET_DEFAULT_SIZE, label: "Queue", config: createDefaultQueueWidgetConfig() })];
}
