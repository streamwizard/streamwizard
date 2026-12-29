import type { WidgetBaseDefinition } from "../../widget-definition";
import { QueueWidgetRenderer } from "./QueueWidgetRenderer";
import { QUEUE_WIDGET_PRESET_SIZES, QUEUE_WIDGET_TYPE, createDefaultQueueWidgetConfig, normalizeQueueWidgetConfig } from "./queue-widget-config";

export const QUEUE_WIDGET_DEFAULT_SIZE = QUEUE_WIDGET_PRESET_SIZES.list;

export const queueWidgetBaseDefinition: WidgetBaseDefinition<typeof QUEUE_WIDGET_TYPE> = {
  type: QUEUE_WIDGET_TYPE,
  defaultSize: { ...QUEUE_WIDGET_DEFAULT_SIZE },
  createDefaultConfig: createDefaultQueueWidgetConfig,
  Renderer: QueueWidgetRenderer,
  collectFontFamilies: (item) => [normalizeQueueWidgetConfig(item.config).fontFamily],
};
