import type { WidgetBaseDefinition } from "../../widget-definition";
import {
  WORKFLOW_PLAYER_WIDGET_TYPE,
  createDefaultWorkflowPlayerWidgetConfig,
  normalizeWorkflowPlayerWidgetConfig,
} from "./workflow-player-config";
import { WorkflowPlayerWidgetRenderer } from "./WorkflowPlayerWidgetRenderer";

/** 16:9, the shape of a clip. */
export const WORKFLOW_PLAYER_WIDGET_DEFAULT_SIZE = { w: 640, h: 360 } as const;

export const workflowPlayerWidgetBaseDefinition: WidgetBaseDefinition<typeof WORKFLOW_PLAYER_WIDGET_TYPE> = {
  type: WORKFLOW_PLAYER_WIDGET_TYPE,
  defaultSize: { ...WORKFLOW_PLAYER_WIDGET_DEFAULT_SIZE },
  createDefaultConfig: createDefaultWorkflowPlayerWidgetConfig,
  Renderer: WorkflowPlayerWidgetRenderer,
  collectFontFamilies: (item) => [normalizeWorkflowPlayerWidgetConfig(item.config).fontFamily],
};
