"use client";

import type { ComponentType, CSSProperties } from "react";
import { useMemo, type ReactNode } from "react";
import type { OverlayItem, OverlayScene } from "./types/item";
import { resolveAnchoredPosition } from "./lib/item-anchor";
import { itemTransform } from "./lib/item-flip";
import { useGoogleFonts } from "./hooks/use-google-font";
import { WidgetScaleFrame } from "./WidgetScaleFrame";
import { textWidgetBaseDefinition } from "./widgets/text/text-widget-definition";
import { timerWidgetBaseDefinition } from "./widgets/timer/timer-widget-definition";
import { clockWidgetBaseDefinition } from "./widgets/clock/clock-widget-definition";
import { TextWidgetRenderer } from "./widgets/text/TextWidgetRenderer";
import { TimerWidgetRenderer } from "./widgets/timer/TimerWidgetRenderer";
import { ClockWidgetRenderer } from "./widgets/clock/ClockWidgetRenderer";
import {
  IrlFieldWidgetRenderer,
  collectIrlFieldFontFamilies,
} from "./widgets/irl/irl-field-widget-definition";
import { alertWidgetBaseDefinition } from "./widgets/alert/alert-widget-definition";
import { AlertWidgetRenderer } from "./widgets/alert/AlertWidgetRenderer";
import { chatWidgetBaseDefinition } from "./widgets/chat/chat-widget-definition";
import { ChatWidgetRenderer } from "./widgets/chat/ChatWidgetRenderer";
import { followerGoalWidgetBaseDefinition } from "./widgets/goal/goal-widget-definition";
import { GoalWidgetRenderer } from "./widgets/goal/GoalWidgetRenderer";
import { GOAL_WIDGET_TYPES } from "./widgets/goal/goal-widget-config";
import { pollWidgetBaseDefinition } from "./widgets/poll/poll-widget-definition";
import { PollWidgetRenderer } from "./widgets/poll/PollWidgetRenderer";
import { predictionWidgetBaseDefinition } from "./widgets/prediction/prediction-widget-definition";
import { PredictionWidgetRenderer } from "./widgets/prediction/PredictionWidgetRenderer";
import { queueWidgetBaseDefinition } from "./widgets/queue/queue-widget-definition";
import { QueueWidgetRenderer } from "./widgets/queue/QueueWidgetRenderer";
import { adWidgetBaseDefinition } from "./widgets/ads/ad-widget-definition";
import { AdWidgetRenderer } from "./widgets/ads/AdWidgetRenderer";
import { uptimeWidgetBaseDefinition } from "./widgets/uptime/uptime-widget-definition";
import { UptimeWidgetRenderer } from "./widgets/uptime/UptimeWidgetRenderer";
import { workflowPlayerWidgetBaseDefinition } from "./widgets/workflow-player/workflow-player-widget-definition";
import { WorkflowPlayerWidgetRenderer } from "./widgets/workflow-player/WorkflowPlayerWidgetRenderer";
import { labelWidgetBaseDefinition } from "./widgets/label/label-widget-definition";
import { LabelWidgetRenderer } from "./widgets/label/LabelWidgetRenderer";
import { emoteWidgetBaseDefinition } from "./widgets/emote/emote-widget-definition";
import { EmoteWidgetRenderer } from "./widgets/emote/EmoteWidgetRenderer";
import { comboWidgetBaseDefinition } from "./widgets/combo/combo-widget-definition";
import { ComboWidgetRenderer } from "./widgets/combo/ComboWidgetRenderer";
import { hypeTrainWidgetBaseDefinition } from "./widgets/hype-train/hype-train-widget-definition";
import { HypeTrainWidgetRenderer } from "./widgets/hype-train/HypeTrainWidgetRenderer";
import { creditsWidgetBaseDefinition } from "./widgets/credits/credits-widget-definition";
import { CreditsWidgetRenderer } from "./widgets/credits/CreditsWidgetRenderer";
import { ImageWidgetRenderer, VideoWidgetRenderer } from "./widgets/media/MediaWidgetRenderer";
import { ShapeWidgetRenderer } from "./widgets/shape/ShapeWidgetRenderer";
import { SlideshowWidgetRenderer } from "./widgets/slideshow/SlideshowWidgetRenderer";
import { IRL_FIELD_WIDGET_TYPES } from "./types/base";

export type OverlayWidgetProps = {
  item: OverlayItem;
  scene: OverlayScene;
};

export type OverlayWidgetRegistration = {
  id: string;
  Component: ComponentType<OverlayWidgetProps>;
  collectFontFamilies?: (item: OverlayItem) => string[];
};

type W = ComponentType<OverlayWidgetProps>;

const CORE_WIDGETS: OverlayWidgetRegistration[] = [
  {
    id: "text_widget",
    Component: TextWidgetRenderer as W,
    collectFontFamilies: textWidgetBaseDefinition.collectFontFamilies,
  },
  { id: "image_widget", Component: ImageWidgetRenderer as W },
  { id: "video_widget", Component: VideoWidgetRenderer as W },
  { id: "slideshow_widget", Component: SlideshowWidgetRenderer as W },
  { id: "shape_widget", Component: ShapeWidgetRenderer as W },
  {
    id: "timer_widget",
    Component: TimerWidgetRenderer as W,
    collectFontFamilies: timerWidgetBaseDefinition.collectFontFamilies,
  },
  {
    id: "clock_widget",
    Component: ClockWidgetRenderer as W,
    collectFontFamilies: clockWidgetBaseDefinition.collectFontFamilies,
  },
  {
    id: "alert_widget",
    Component: AlertWidgetRenderer as W,
    collectFontFamilies: alertWidgetBaseDefinition.collectFontFamilies,
  },
  {
    id: "chat_widget",
    Component: ChatWidgetRenderer as W,
    collectFontFamilies: chatWidgetBaseDefinition.collectFontFamilies,
  },
  ...GOAL_WIDGET_TYPES.map((type) => ({
    id: type,
    Component: GoalWidgetRenderer as W,
    collectFontFamilies: followerGoalWidgetBaseDefinition.collectFontFamilies,
  })),
  {
    id: "poll_widget",
    Component: PollWidgetRenderer as W,
    collectFontFamilies: pollWidgetBaseDefinition.collectFontFamilies,
  },
  {
    id: "prediction_widget",
    Component: PredictionWidgetRenderer as W,
    collectFontFamilies: predictionWidgetBaseDefinition.collectFontFamilies,
  },
  {
    id: "queue_widget",
    Component: QueueWidgetRenderer as W,
    collectFontFamilies: queueWidgetBaseDefinition.collectFontFamilies,
  },
  {
    id: "ad_widget",
    Component: AdWidgetRenderer as W,
    collectFontFamilies: adWidgetBaseDefinition.collectFontFamilies,
  },
  {
    id: "uptime_widget",
    Component: UptimeWidgetRenderer as W,
    collectFontFamilies: uptimeWidgetBaseDefinition.collectFontFamilies,
  },
  {
    id: "workflow_player_widget",
    Component: WorkflowPlayerWidgetRenderer as W,
    collectFontFamilies: workflowPlayerWidgetBaseDefinition.collectFontFamilies,
  },
  {
    id: "credits_widget",
    Component: CreditsWidgetRenderer as W,
    collectFontFamilies: creditsWidgetBaseDefinition.collectFontFamilies,
  },
  {
    id: "label_widget",
    Component: LabelWidgetRenderer as W,
    collectFontFamilies: labelWidgetBaseDefinition.collectFontFamilies,
  },
  {
    id: "emote_widget",
    Component: EmoteWidgetRenderer as W,
    collectFontFamilies: emoteWidgetBaseDefinition.collectFontFamilies,
  },
  {
    id: "combo_widget",
    Component: ComboWidgetRenderer as W,
    collectFontFamilies: comboWidgetBaseDefinition.collectFontFamilies,
  },
  {
    id: "hype_train_widget",
    Component: HypeTrainWidgetRenderer as W,
    collectFontFamilies: hypeTrainWidgetBaseDefinition.collectFontFamilies,
  },
  ...IRL_FIELD_WIDGET_TYPES.map((type) => ({
    id: type,
    Component: IrlFieldWidgetRenderer as W,
    collectFontFamilies: collectIrlFieldFontFamilies,
  })),
];

function collectFonts(
  items: OverlayItem[],
  registry: Map<string, OverlayWidgetRegistration>
): string[] {
  const set = new Set<string>();
  for (const item of items) {
    const reg = registry.get(item.type);
    for (const f of reg?.collectFontFamilies?.(item) ?? []) {
      if (f.trim()) set.add(f.trim());
    }
  }
  return [...set];
}

function OverlayLayerWrapper({
  item,
  scene,
  style,
  children,
}: {
  item: OverlayItem;
  scene: OverlayScene;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const opacity =
    typeof item.opacity === "number" && Number.isFinite(item.opacity)
      ? Math.min(1, Math.max(0, item.opacity))
      : 1;
  // Same resolution the editor canvas uses, so both agree on where an anchored
  // item sits. The scene size is the live one, which is what makes a
  // bottom-right item stay bottom-right in a portrait GPS view.
  const position = resolveAnchoredPosition(item, scene);

  return (
    <div
      style={{
        position: "absolute",
        left: position.x,
        top: position.y,
        width: item.w,
        height: item.h,
        zIndex: item.z_index,
        opacity,
        transform: itemTransform(item),
        transformOrigin: "center center",
        pointerEvents: "none",
        boxSizing: "border-box",
        ...style,
      }}
    >
      <WidgetScaleFrame item={item}>{children}</WidgetScaleFrame>
    </div>
  );
}

/**
 * Renders an overlay scene. Core widgets (text, timer, clock) are built-in.
 * Pass additional widget registrations via `widgets` for app-specific types
 * (e.g. clips widget with its data-fetching container).
 */
export function OverlaySceneCanvas({
  scene,
  items,
  widgets = [],
  layerStyle,
}: {
  scene: OverlayScene;
  items: OverlayItem[];
  /** App-specific widget registrations appended on top of the core registry. */
  widgets?: OverlayWidgetRegistration[];
  /** Extra style for an item's layer: how a live overlay fades one in or out. */
  layerStyle?(item: OverlayItem): CSSProperties | undefined;
}) {
  const registry = useMemo(() => {
    const map = new Map(CORE_WIDGETS.map((w) => [w.id, w]));
    for (const w of widgets) map.set(w.id, w);
    return map;
  }, [widgets]);

  const fonts = useMemo(() => collectFonts(items, registry), [items, registry]);
  useGoogleFonts(fonts);

  return (
    <div
      style={{
        position: "relative",
        width: scene.width,
        height: scene.height,
        overflow: "hidden",
        background: "transparent",
      }}
    >
      {items.map((item) => {
        const reg = registry.get(item.type);
        if (!reg) return null;
        const Widget = reg.Component;
        return (
          <OverlayLayerWrapper key={item.id} item={item} scene={scene} style={layerStyle?.(item)}>
            <Widget item={item} scene={scene} />
          </OverlayLayerWrapper>
        );
      })}
    </div>
  );
}
