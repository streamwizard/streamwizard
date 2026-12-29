/**
 * Single registry object for every root widget (library, canvas, inspector, nested
 * `childFields`): the data of `overlay-widget-data.ts` plus the icon and the
 * components. The panels here use the editor's store, so the store and its
 * helpers import the data file, never this one.
 *
 * To add a root widget:
 * 1. Extend `OverlayItemType` (`base.ts`) and its config (`item.ts`) in `packages/ui/src/components/overlay/types/`
 * 2. Add Zod in `src/schemas/overlay.ts` (and DB enum if applicable)
 * 3. Add a key to `OVERLAY_WIDGET_DATA` and to `OVERLAY_WIDGET_REGISTRY`, and any helpers under `widgets/<name>/`
 */

"use client";

import {
  Bell,
  Clapperboard,
  Clock,
  Code2,
  Compass,
  Crosshair,
  Flame,
  Scale,
  TrainFront,
  Workflow,
  Gauge,
  Gem,
  Image as ImageIcon,
  Images,
  ListOrdered,
  Megaphone,
  MessagesSquare,
  Mountain,
  MoveHorizontal,
  MoveVertical,
  Radio,
  ScrollText,
  Shapes,
  Sparkles,
  Star,
  Tag,
  Timer,
  Type,
  UserPlus,
  Users,
  Video,
  Vote,
} from "lucide-react";
import type {
  ChildOverlayItemType,
  OverlayItemType,
  RootOverlayItemType,
} from "@repo/ui/components/overlay/types/base";
import { isRootOverlayItemType } from "@repo/ui/components/overlay/types/base";
import { ClipDisplayFieldSettings } from "../widgets/clips/clip-display-field-settings";
import { ClipsWidgetCanvas } from "../widgets/clips/clips-widget-canvas";
import { ClipsWidgetSettings } from "../widgets/clips/clips-widget-settings";
import { TextWidgetSettings } from "../widgets/text/text-widget-settings";
import { MediaWidgetSettings } from "../widgets/media/media-widget-settings";
import { ShapeWidgetSettings } from "../widgets/shape/shape-widget-settings";
import { SlideshowWidgetSettings } from "../widgets/slideshow/slideshow-widget-settings";
import { TimerWidgetSettings } from "../widgets/timer/timer-widget-settings";
import { ClockWidgetSettings } from "../widgets/clock/clock-widget-settings";
import { IrlFieldWidgetSettings } from "../widgets/irl/irl-field-widget-settings";
import { CustomWidgetSettings } from "../widgets/custom/custom-widget-settings";
import { CustomWidgetCanvas } from "../widgets/custom/custom-widget-canvas";
import { AlertWidgetSettings } from "../widgets/alert/alert-widget-settings";
import { ChatWidgetSettings } from "../widgets/chat/chat-widget-settings";
import { GoalWidgetSettings } from "../widgets/goal/goal-widget-settings";
import { PollWidgetSettings } from "../widgets/poll/poll-widget-settings";
import { PredictionWidgetSettings } from "../widgets/prediction/prediction-widget-settings";
import { QueueWidgetSettings } from "../widgets/queue/queue-widget-settings";
import { AdWidgetSettings } from "../widgets/ads/ad-widget-settings";
import { UptimeWidgetSettings } from "../widgets/uptime/uptime-widget-settings";
import { WorkflowPlayerWidgetSettings } from "../widgets/workflow-player/workflow-player-widget-settings";
import { CreditsWidgetSettings } from "../widgets/credits/credits-widget-settings";
import { LabelWidgetSettings } from "../widgets/label/label-widget-settings";
import { EmoteWidgetSettings } from "../widgets/emote/emote-widget-settings";
import { ComboWidgetSettings } from "../widgets/combo/combo-widget-settings";
import { HypeTrainWidgetSettings } from "../widgets/hype-train/hype-train-widget-settings";
import {
  AlertWidgetRenderer,
  ChatWidgetRenderer,
  GoalWidgetRenderer,
  PollWidgetRenderer,
  PredictionWidgetRenderer,
  QueueWidgetRenderer,
  AdWidgetRenderer,
  UptimeWidgetRenderer,
  WorkflowPlayerWidgetRenderer,
  CreditsWidgetRenderer,
  LabelWidgetRenderer,
  EmoteWidgetRenderer,
  ComboWidgetRenderer,
  HypeTrainWidgetRenderer,
  ImageWidgetRenderer,
  VideoWidgetRenderer,
  ShapeWidgetRenderer,
  SlideshowWidgetRenderer,
  TextWidgetRenderer,
  TimerWidgetRenderer,
  ClockWidgetRenderer,
  IrlFieldWidgetRenderer,
} from "@repo/ui/overlay";
import { EVENT_LIST_PRESET, OVERLAY_WIDGET_DATA } from "./overlay-widget-data";
import type {
  OverlayCanvasProps,
  OverlayChildResolvedDefinition,
  OverlayLibraryEntry,
  OverlayRenderMode,
  OverlayRootWidgetDefinition,
  ResolvedOverlayWidgetDefinition,
  WidgetCategory,
} from "./overlay-widget-registry.types";

/**
 * On the canvas the alert box has no live socket to listen to, so it renders a
 * placeholder instead of subscribing and sitting empty.
 */
function AlertWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <AlertWidgetRenderer item={item} scene={scene} isEditor />;
}

/** The chat box shows a how-to-preview hint on the canvas until chat arrives. */
function ChatWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <ChatWidgetRenderer item={item} scene={scene} isEditor />;
}

/** Goal widgets read the channel's goals through the dashboard session on the canvas. */
function GoalWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <GoalWidgetRenderer item={item} scene={scene} isEditor />;
}

/** The poll widget reads the channel's poll through the dashboard session on the canvas. */
function PollWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <PollWidgetRenderer item={item} scene={scene} isEditor />;
}

/** The queue widget reads the viewer queue through the dashboard session on the canvas. */
function QueueWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <QueueWidgetRenderer item={item} scene={scene} isEditor />;
}

/** The prediction widget reads the channel's prediction through the dashboard session on the canvas. */
function PredictionWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <PredictionWidgetRenderer item={item} scene={scene} isEditor />;
}

/** The ad widget reads the channel's ad schedule through the dashboard session on the canvas. */
function AdWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <AdWidgetRenderer item={item} scene={scene} isEditor />;
}

/** Labels read through the dashboard session and fill empty values with sample data. */
function LabelWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <LabelWidgetRenderer item={item} scene={scene} isEditor />;
}

/** The emote wall loads the channel's emotes through the dashboard session and drifts a few while idle. */
function EmoteWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <EmoteWidgetRenderer item={item} scene={scene} isEditor />;
}

/** The combo counter reads emote sets through the dashboard session and shows a sample while chat is quiet. */
function ComboWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <ComboWidgetRenderer item={item} scene={scene} isEditor />;
}

/** The hype train parks a sample train on the canvas until one rides. */
function HypeTrainWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <HypeTrainWidgetRenderer item={item} scene={scene} isEditor />;
}

/** The uptime widget reads the stream through the dashboard session and previews a time while offline. */
function UptimeWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <UptimeWidgetRenderer item={item} scene={scene} isEditor />;
}

/** The editor shows where the player sits, and plays Try it runs live. */
function WorkflowPlayerWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <WorkflowPlayerWidgetRenderer item={item} scene={scene} isEditor />;
}

/** Mock GPS values are a layout aid, so they only ever resolve on the canvas. */
function IrlFieldWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <IrlFieldWidgetRenderer item={item} scene={scene} isEditor />;
}

/** An empty image slot shows a placeholder on the canvas, so there is something to select. */
function ImageWidgetCanvas({ item }: OverlayCanvasProps) {
  return <ImageWidgetRenderer item={item} isEditor />;
}

/** Videos play muted on the canvas; an empty slot shows a placeholder. */
function VideoWidgetCanvas({ item }: OverlayCanvasProps) {
  return <VideoWidgetRenderer item={item} isEditor />;
}

/** The slideshow plays on the canvas too; an empty one shows a placeholder. */
function SlideshowWidgetCanvas({ item }: OverlayCanvasProps) {
  return <SlideshowWidgetRenderer item={item} isEditor />;
}

/** The credits widget reads the last stream through the dashboard session and rolls only when the settings say so. */
function CreditsWidgetCanvas({ item, scene }: OverlayCanvasProps) {
  return <CreditsWidgetRenderer item={item} scene={scene} isEditor />;
}

export const OVERLAY_WIDGET_REGISTRY: Record<
  RootOverlayItemType,
  OverlayRootWidgetDefinition
> = {
  clips_widget: {
    ...OVERLAY_WIDGET_DATA.clips_widget,
    icon: Clapperboard,
    CanvasContent: ClipsWidgetCanvas,
    SettingsPanel: ClipsWidgetSettings,
    childFields: [
      {
        type: "clip_display_field",
        defaultSize: OVERLAY_WIDGET_DATA.clips_widget.defaultSize,
        SettingsPanel: ClipDisplayFieldSettings,
      },
    ],
  },
  alert_widget: {
    ...OVERLAY_WIDGET_DATA.alert_widget,
    icon: Bell,
    CanvasContent: AlertWidgetCanvas,
    SettingsPanel: AlertWidgetSettings,
  },
  chat_widget: {
    ...OVERLAY_WIDGET_DATA.chat_widget,
    icon: MessagesSquare,
    CanvasContent: ChatWidgetCanvas,
    SettingsPanel: ChatWidgetSettings,
  },
  emote_widget: {
    ...OVERLAY_WIDGET_DATA.emote_widget,
    icon: Sparkles,
    CanvasContent: EmoteWidgetCanvas,
    SettingsPanel: EmoteWidgetSettings,
  },
  combo_widget: {
    ...OVERLAY_WIDGET_DATA.combo_widget,
    icon: Flame,
    CanvasContent: ComboWidgetCanvas,
    SettingsPanel: ComboWidgetSettings,
  },
  hype_train_widget: {
    ...OVERLAY_WIDGET_DATA.hype_train_widget,
    icon: TrainFront,
    CanvasContent: HypeTrainWidgetCanvas,
    SettingsPanel: HypeTrainWidgetSettings,
  },
  follower_goal_widget: {
    ...OVERLAY_WIDGET_DATA.follower_goal_widget,
    icon: UserPlus,
    CanvasContent: GoalWidgetCanvas,
    SettingsPanel: GoalWidgetSettings,
  },
  sub_goal_widget: {
    ...OVERLAY_WIDGET_DATA.sub_goal_widget,
    icon: Star,
    CanvasContent: GoalWidgetCanvas,
    SettingsPanel: GoalWidgetSettings,
  },
  bits_goal_widget: {
    ...OVERLAY_WIDGET_DATA.bits_goal_widget,
    icon: Gem,
    CanvasContent: GoalWidgetCanvas,
    SettingsPanel: GoalWidgetSettings,
  },
  poll_widget: {
    ...OVERLAY_WIDGET_DATA.poll_widget,
    icon: Vote,
    CanvasContent: PollWidgetCanvas,
    SettingsPanel: PollWidgetSettings,
  },
  prediction_widget: {
    ...OVERLAY_WIDGET_DATA.prediction_widget,
    icon: Scale,
    CanvasContent: PredictionWidgetCanvas,
    SettingsPanel: PredictionWidgetSettings,
  },
  queue_widget: {
    ...OVERLAY_WIDGET_DATA.queue_widget,
    icon: Users,
    CanvasContent: QueueWidgetCanvas,
    SettingsPanel: QueueWidgetSettings,
  },
  ad_widget: {
    ...OVERLAY_WIDGET_DATA.ad_widget,
    icon: Megaphone,
    CanvasContent: AdWidgetCanvas,
    SettingsPanel: AdWidgetSettings,
  },
  uptime_widget: {
    ...OVERLAY_WIDGET_DATA.uptime_widget,
    icon: Radio,
    CanvasContent: UptimeWidgetCanvas,
    SettingsPanel: UptimeWidgetSettings,
  },
  workflow_player_widget: {
    ...OVERLAY_WIDGET_DATA.workflow_player_widget,
    icon: Workflow,
    CanvasContent: WorkflowPlayerWidgetCanvas,
    SettingsPanel: WorkflowPlayerWidgetSettings,
  },
  credits_widget: {
    ...OVERLAY_WIDGET_DATA.credits_widget,
    icon: ScrollText,
    CanvasContent: CreditsWidgetCanvas,
    SettingsPanel: CreditsWidgetSettings,
  },
  label_widget: {
    ...OVERLAY_WIDGET_DATA.label_widget,
    icon: Tag,
    libraryPresets: [{ ...EVENT_LIST_PRESET, icon: ListOrdered }],
    CanvasContent: LabelWidgetCanvas,
    SettingsPanel: LabelWidgetSettings,
  },
  text_widget: {
    ...OVERLAY_WIDGET_DATA.text_widget,
    icon: Type,
    CanvasContent: TextWidgetRenderer,
    SettingsPanel: TextWidgetSettings,
  },
  image_widget: {
    ...OVERLAY_WIDGET_DATA.image_widget,
    icon: ImageIcon,
    CanvasContent: ImageWidgetCanvas,
    SettingsPanel: MediaWidgetSettings,
  },
  video_widget: {
    ...OVERLAY_WIDGET_DATA.video_widget,
    icon: Video,
    CanvasContent: VideoWidgetCanvas,
    SettingsPanel: MediaWidgetSettings,
  },
  slideshow_widget: {
    ...OVERLAY_WIDGET_DATA.slideshow_widget,
    icon: Images,
    CanvasContent: SlideshowWidgetCanvas,
    SettingsPanel: SlideshowWidgetSettings,
  },
  shape_widget: {
    ...OVERLAY_WIDGET_DATA.shape_widget,
    icon: Shapes,
    CanvasContent: ShapeWidgetRenderer,
    SettingsPanel: ShapeWidgetSettings,
  },
  timer_widget: {
    ...OVERLAY_WIDGET_DATA.timer_widget,
    icon: Timer,
    CanvasContent: TimerWidgetRenderer,
    SettingsPanel: TimerWidgetSettings,
  },
  clock_widget: {
    ...OVERLAY_WIDGET_DATA.clock_widget,
    icon: Clock,
    CanvasContent: ClockWidgetRenderer,
    SettingsPanel: ClockWidgetSettings,
  },
  irl_speed_widget: {
    ...OVERLAY_WIDGET_DATA.irl_speed_widget,
    icon: Gauge,
    CanvasContent: IrlFieldWidgetCanvas,
    SettingsPanel: IrlFieldWidgetSettings,
  },
  irl_heading_widget: {
    ...OVERLAY_WIDGET_DATA.irl_heading_widget,
    icon: Compass,
    CanvasContent: IrlFieldWidgetCanvas,
    SettingsPanel: IrlFieldWidgetSettings,
  },
  irl_altitude_widget: {
    ...OVERLAY_WIDGET_DATA.irl_altitude_widget,
    icon: Mountain,
    CanvasContent: IrlFieldWidgetCanvas,
    SettingsPanel: IrlFieldWidgetSettings,
  },
  irl_latitude_widget: {
    ...OVERLAY_WIDGET_DATA.irl_latitude_widget,
    icon: MoveVertical,
    CanvasContent: IrlFieldWidgetCanvas,
    SettingsPanel: IrlFieldWidgetSettings,
  },
  irl_longitude_widget: {
    ...OVERLAY_WIDGET_DATA.irl_longitude_widget,
    icon: MoveHorizontal,
    CanvasContent: IrlFieldWidgetCanvas,
    SettingsPanel: IrlFieldWidgetSettings,
  },
  irl_accuracy_widget: {
    ...OVERLAY_WIDGET_DATA.irl_accuracy_widget,
    icon: Crosshair,
    CanvasContent: IrlFieldWidgetCanvas,
    SettingsPanel: IrlFieldWidgetSettings,
  },
  custom_widget: {
    ...OVERLAY_WIDGET_DATA.custom_widget,
    icon: Code2,
    CanvasContent: CustomWidgetCanvas,
    SettingsPanel: CustomWidgetSettings,
  },
};

const childDefinitionByType: Map<
  ChildOverlayItemType,
  OverlayChildResolvedDefinition
> = new Map();

for (const root of Object.values(OVERLAY_WIDGET_REGISTRY)) {
  if (!root.childFields) continue;
  for (const field of root.childFields) {
    if (childDefinitionByType.has(field.type)) {
      throw new Error(
        `Duplicate child overlay definition for type: ${field.type}`
      );
    }
    childDefinitionByType.set(field.type, {
      type: field.type,
      layerScope: "child",
      showInLibrary: false,
      defaultSize: field.defaultSize,
      SettingsPanel: field.SettingsPanel,
      CanvasContent: field.CanvasContent,
    });
  }
}

export function getOverlayWidgetDefinition(
  type: OverlayItemType
): ResolvedOverlayWidgetDefinition {
  if (isRootOverlayItemType(type)) {
    return OVERLAY_WIDGET_REGISTRY[type];
  }
  const resolved = childDefinitionByType.get(type as ChildOverlayItemType);
  if (resolved) return resolved;
  throw new Error(`Unknown overlay item type: ${type}`);
}

export function getRootOverlayWidgetDefinition(
  type: RootOverlayItemType
): OverlayRootWidgetDefinition {
  return OVERLAY_WIDGET_REGISTRY[type];
}

export function getLibraryWidgetDefinitions(): OverlayRootWidgetDefinition[] {
  return Object.values(OVERLAY_WIDGET_REGISTRY).filter((d) => d.showInLibrary);
}

/**
 * Every card the widget library shows: each widget, followed by its presets.
 * Pure, so the list can be checked without a registry full of components.
 */
export function buildLibraryEntries(
  definitions: readonly Pick<
    OverlayRootWidgetDefinition,
    "type" | "icon" | "category" | "library" | "libraryPresets"
  >[]
): OverlayLibraryEntry[] {
  return definitions.flatMap((def): OverlayLibraryEntry[] => {
    const type = def.type as RootOverlayItemType;
    const category: WidgetCategory = def.category ?? "other";
    return [
      {
        key: type,
        type,
        icon: def.icon,
        category,
        library: { title: def.library?.title ?? type, description: def.library?.description },
      },
      ...(def.libraryPresets ?? []).map(
        (preset): OverlayLibraryEntry => ({
          key: preset.id,
          type,
          presetId: preset.id,
          icon: preset.icon,
          category: preset.category ?? category,
          library: { title: preset.title, description: preset.description },
        })
      ),
    ];
  });
}

/**
 * The cards an overlay of this type offers. The IRL widgets read the phone's
 * GPS, which only a GPS overlay publishes, so they are listed there and
 * nowhere else. Ones already placed on an OBS overlay keep working.
 */
export function entriesForRenderMode(
  entries: OverlayLibraryEntry[],
  renderMode: OverlayRenderMode
): OverlayLibraryEntry[] {
  return renderMode === "gps" ? entries : entries.filter((entry) => entry.category !== "irl");
}

export function getLibraryEntries(renderMode: OverlayRenderMode): OverlayLibraryEntry[] {
  return entriesForRenderMode(buildLibraryEntries(getLibraryWidgetDefinitions()), renderMode);
}

export function groupLibraryEntriesByCategory(
  renderMode: OverlayRenderMode
): Record<WidgetCategory, OverlayLibraryEntry[]> {
  const grouped: Record<WidgetCategory, OverlayLibraryEntry[]> = {
    media: [],
    alerts: [],
    goals: [],
    polls: [],
    ads: [],
    credits: [],
    labels: [],
    layout: [],
    irl: [],
    other: [],
  };
  for (const entry of getLibraryEntries(renderMode)) grouped[entry.category].push(entry);
  return grouped;
}

export type {
  OverlayCanvasProps,
  OverlayChildFieldDeclaration,
  OverlayChildResolvedDefinition,
  OverlayInspectorAppendProps,
  OverlayLibraryEntry,
  OverlayLibraryPreset,
  OverlayRenderMode,
  OverlayRootWidgetDefinition,
  ResolvedOverlayWidgetDefinition,
} from "./overlay-widget-registry.types";
export { isRootOverlayDefinition } from "./overlay-widget-registry.types";
