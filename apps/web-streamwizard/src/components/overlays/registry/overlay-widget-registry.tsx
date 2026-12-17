/**
 * Single registry object for every root widget (library, canvas, inspector, nested
 * `childFields`). Add new roots here; keep heavy logic in `widgets/<name>/`.
 *
 * To add a root widget:
 * 1. Extend `OverlayItemType` (`base.ts`) and its config (`item.ts`) in `packages/ui/src/components/overlay/types/`
 * 2. Add Zod in `src/schemas/overlay.ts` (and DB enum if applicable)
 * 3. Add a key to `OVERLAY_WIDGET_REGISTRY` and any helpers under `widgets/<name>/`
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
  Video,
  Vote,
} from "lucide-react";
import type {
  ChildOverlayItemType,
  OverlayItemType,
  RootOverlayItemType,
} from "@repo/ui/components/overlay/types/base";
import { isRootOverlayItemType } from "@repo/ui/components/overlay/types/base";
import { getClipDisplayChildren } from "@repo/ui/components/overlay/types/clips";
import {
  CLIPS_WIDGET_DEFAULT_SIZE,
  createClipsWidgetRootItems,
} from "../widgets/clips/clips-widget-definition";
import { ClipDisplayFieldSettings } from "../widgets/clips/clip-display-field-settings";
import { ClipsWidgetCanvas } from "../widgets/clips/clips-widget-canvas";
import { ClipsWidgetSettings } from "../widgets/clips/clips-widget-settings";
import {
  createTextWidgetRootItems,
  TEXT_WIDGET_DEFAULT_SIZE,
} from "../widgets/text/text-widget-definition";
import { TextWidgetSettings } from "../widgets/text/text-widget-settings";
import {
  IMAGE_WIDGET_DEFAULT_SIZE,
  VIDEO_WIDGET_DEFAULT_SIZE,
  createMediaWidgetRootItems,
} from "../widgets/media/media-widget-definition";
import { MediaWidgetSettings } from "../widgets/media/media-widget-settings";
import {
  SHAPE_WIDGET_DEFAULT_SIZE,
  createShapeWidgetRootItems,
} from "../widgets/shape/shape-widget-definition";
import { ShapeWidgetSettings } from "../widgets/shape/shape-widget-settings";
import {
  SLIDESHOW_WIDGET_DEFAULT_SIZE,
  createSlideshowWidgetRootItems,
} from "../widgets/slideshow/slideshow-widget-definition";
import { SlideshowWidgetSettings } from "../widgets/slideshow/slideshow-widget-settings";
import {
  createTimerWidgetRootItems,
  TIMER_WIDGET_DEFAULT_SIZE,
} from "../widgets/timer/timer-widget-definition";
import { TimerWidgetSettings } from "../widgets/timer/timer-widget-settings";
import {
  CLOCK_WIDGET_DEFAULT_SIZE,
  createClockWidgetRootItems,
} from "../widgets/clock/clock-widget-definition";
import { ClockWidgetSettings } from "../widgets/clock/clock-widget-settings";
import {
  IRL_FIELD_WIDGET_DEFAULT_SIZE,
  createIrlSpeedWidgetRootItems,
  createIrlHeadingWidgetRootItems,
  createIrlAltitudeWidgetRootItems,
  createIrlLatitudeWidgetRootItems,
  createIrlLongitudeWidgetRootItems,
  createIrlAccuracyWidgetRootItems,
} from "../widgets/irl/irl-field-widget-definition";
import { IrlFieldWidgetSettings } from "../widgets/irl/irl-field-widget-settings";
import {
  CUSTOM_WIDGET_DEFAULT_SIZE,
  createCustomWidgetRootItems,
} from "../widgets/custom/custom-widget-definition";
import { CustomWidgetSettings } from "../widgets/custom/custom-widget-settings";
import { CustomWidgetCanvas } from "../widgets/custom/custom-widget-canvas";
import {
  ALERT_WIDGET_DEFAULT_SIZE,
  createAlertWidgetRootItems,
} from "../widgets/alert/alert-widget-definition";
import { AlertWidgetSettings } from "../widgets/alert/alert-widget-settings";
import {
  CHAT_WIDGET_DEFAULT_SIZE,
  createChatWidgetRootItems,
} from "../widgets/chat/chat-widget-definition";
import { ChatWidgetSettings } from "../widgets/chat/chat-widget-settings";
import {
  GOAL_WIDGET_DEFAULT_SIZE,
  createGoalWidgetRootItems,
} from "../widgets/goal/goal-widget-definition";
import { GoalWidgetSettings } from "../widgets/goal/goal-widget-settings";
import {
  POLL_WIDGET_DEFAULT_SIZE,
  createPollWidgetRootItems,
} from "../widgets/poll/poll-widget-definition";
import { PollWidgetSettings } from "../widgets/poll/poll-widget-settings";
import {
  PREDICTION_WIDGET_DEFAULT_SIZE,
  createPredictionWidgetRootItems,
} from "../widgets/prediction/prediction-widget-definition";
import { PredictionWidgetSettings } from "../widgets/prediction/prediction-widget-settings";
import {
  AD_WIDGET_DEFAULT_SIZE,
  createAdWidgetRootItems,
} from "../widgets/ads/ad-widget-definition";
import { AdWidgetSettings } from "../widgets/ads/ad-widget-settings";
import {
  UPTIME_WIDGET_DEFAULT_SIZE,
  createUptimeWidgetRootItems,
} from "../widgets/uptime/uptime-widget-definition";
import { UptimeWidgetSettings } from "../widgets/uptime/uptime-widget-settings";
import {
  WORKFLOW_PLAYER_WIDGET_DEFAULT_SIZE,
  createWorkflowPlayerWidgetRootItems,
} from "../widgets/workflow-player/workflow-player-widget-definition";
import { WorkflowPlayerWidgetSettings } from "../widgets/workflow-player/workflow-player-widget-settings";
import {
  CREDITS_WIDGET_DEFAULT_SIZE,
  createCreditsWidgetRootItems,
} from "../widgets/credits/credits-widget-definition";
import { CreditsWidgetSettings } from "../widgets/credits/credits-widget-settings";
import {
  LABEL_WIDGET_DEFAULT_SIZE,
  createEventListRootItems,
  createLabelWidgetRootItems,
} from "../widgets/label/label-widget-definition";
import { LabelWidgetSettings } from "../widgets/label/label-widget-settings";
import { EMOTE_WIDGET_DEFAULT_SIZE, createEmoteWidgetRootItems } from "../widgets/emote/emote-widget-definition";
import { EmoteWidgetSettings } from "../widgets/emote/emote-widget-settings";
import { COMBO_WIDGET_DEFAULT_SIZE, createComboWidgetRootItems } from "../widgets/combo/combo-widget-definition";
import { ComboWidgetSettings } from "../widgets/combo/combo-widget-settings";
import {
  HYPE_TRAIN_WIDGET_DEFAULT_SIZE,
  createHypeTrainWidgetRootItems,
} from "../widgets/hype-train/hype-train-widget-definition";
import { HypeTrainWidgetSettings } from "../widgets/hype-train/hype-train-widget-settings";
import {
  AlertWidgetRenderer,
  ChatWidgetRenderer,
  GoalWidgetRenderer,
  PollWidgetRenderer,
  PredictionWidgetRenderer,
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
    type: "clips_widget",
    layerScope: "root",
    icon: Clapperboard,
    showInLibrary: true,
    category: "media",
    library: {
      title: "Clips",
      description: "Rotating Twitch clips with customizable display fields.",
    },
    defaultSize: { ...CLIPS_WIDGET_DEFAULT_SIZE },
    createRootItems: createClipsWidgetRootItems,
    getChildItems: getClipDisplayChildren,
    syncChildGeometryFromParent: true,
    CanvasContent: ClipsWidgetCanvas,
    SettingsPanel: ClipsWidgetSettings,
    childFields: [
      {
        type: "clip_display_field",
        defaultSize: { ...CLIPS_WIDGET_DEFAULT_SIZE },
        SettingsPanel: ClipDisplayFieldSettings,
      },
    ],
  },
  alert_widget: {
    type: "alert_widget",
    layerScope: "root",
    icon: Bell,
    showInLibrary: true,
    category: "alerts",
    library: {
      title: "Alert box",
      description:
        "Follow, sub, cheer, and raid alerts with your own images, videos, and sounds. No code needed.",
    },
    defaultSize: { ...ALERT_WIDGET_DEFAULT_SIZE },
    createRootItems: createAlertWidgetRootItems,
    CanvasContent: AlertWidgetCanvas,
    SettingsPanel: AlertWidgetSettings,
  },
  chat_widget: {
    type: "chat_widget",
    layerScope: "root",
    icon: MessagesSquare,
    showInLibrary: true,
    category: "alerts",
    library: {
      title: "Chat box",
      description:
        "Your Twitch chat on stream, with badges and 7TV, BTTV and FFZ emotes. Deleted messages disappear.",
    },
    defaultSize: { ...CHAT_WIDGET_DEFAULT_SIZE },
    createRootItems: createChatWidgetRootItems,
    CanvasContent: ChatWidgetCanvas,
    SettingsPanel: ChatWidgetSettings,
  },
  emote_widget: {
    type: "emote_widget",
    layerScope: "root",
    icon: Sparkles,
    showInLibrary: true,
    category: "alerts",
    library: {
      title: "Emote wall",
      description:
        "Chat emotes fly across your stream, and follows, subs, cheers and raids set off a big burst. Works with 7TV, BTTV and FFZ.",
    },
    defaultSize: { ...EMOTE_WIDGET_DEFAULT_SIZE },
    createRootItems: createEmoteWidgetRootItems,
    CanvasContent: EmoteWidgetCanvas,
    SettingsPanel: EmoteWidgetSettings,
  },
  combo_widget: {
    type: "combo_widget",
    layerScope: "root",
    icon: Flame,
    showInLibrary: true,
    category: "alerts",
    library: {
      title: "Emote combo",
      description:
        "When chat spams the same emote, a counter shows it on stream and punches up with every hit. Works with 7TV, BTTV and FFZ.",
    },
    defaultSize: { ...COMBO_WIDGET_DEFAULT_SIZE },
    createRootItems: createComboWidgetRootItems,
    CanvasContent: ComboWidgetCanvas,
    SettingsPanel: ComboWidgetSettings,
  },
  hype_train_widget: {
    type: "hype_train_widget",
    layerScope: "root",
    icon: TrainFront,
    showInLibrary: true,
    category: "alerts",
    library: {
      title: "Hype train",
      description:
        "During a hype train, a train bounces around your stream with a wagon for everyone who cheered, subbed or gifted. Picture and name on every one.",
    },
    defaultSize: { ...HYPE_TRAIN_WIDGET_DEFAULT_SIZE },
    createRootItems: createHypeTrainWidgetRootItems,
    CanvasContent: HypeTrainWidgetCanvas,
    SettingsPanel: HypeTrainWidgetSettings,
  },
  follower_goal_widget: {
    type: "follower_goal_widget",
    layerScope: "root",
    icon: UserPlus,
    showInLibrary: true,
    category: "goals",
    library: {
      title: "Follower goal",
      description:
        "Your Twitch follower goal as a live progress bar. Make the goal on Twitch, watch it fill here.",
    },
    defaultSize: { ...GOAL_WIDGET_DEFAULT_SIZE },
    createRootItems: createGoalWidgetRootItems("follower_goal_widget"),
    CanvasContent: GoalWidgetCanvas,
    SettingsPanel: GoalWidgetSettings,
  },
  sub_goal_widget: {
    type: "sub_goal_widget",
    layerScope: "root",
    icon: Star,
    showInLibrary: true,
    category: "goals",
    library: {
      title: "Sub goal",
      description:
        "Your Twitch sub goal, whichever kind you run: total or new, subs or sub points.",
    },
    defaultSize: { ...GOAL_WIDGET_DEFAULT_SIZE },
    createRootItems: createGoalWidgetRootItems("sub_goal_widget"),
    CanvasContent: GoalWidgetCanvas,
    SettingsPanel: GoalWidgetSettings,
  },
  bits_goal_widget: {
    type: "bits_goal_widget",
    layerScope: "root",
    icon: Gem,
    showInLibrary: true,
    category: "goals",
    library: {
      title: "Bits goal",
      description:
        "Your Twitch Bits goal, counting Bits or cheerers. Fills with every cheer.",
    },
    defaultSize: { ...GOAL_WIDGET_DEFAULT_SIZE },
    createRootItems: createGoalWidgetRootItems("bits_goal_widget"),
    CanvasContent: GoalWidgetCanvas,
    SettingsPanel: GoalWidgetSettings,
  },
  poll_widget: {
    type: "poll_widget",
    layerScope: "root",
    icon: Vote,
    showInLibrary: true,
    category: "polls",
    library: {
      title: "Poll",
      description:
        "Your Twitch poll with live votes, a countdown and the winner when it closes. Start the poll on Twitch.",
    },
    defaultSize: { ...POLL_WIDGET_DEFAULT_SIZE },
    createRootItems: createPollWidgetRootItems,
    CanvasContent: PollWidgetCanvas,
    SettingsPanel: PollWidgetSettings,
  },
  prediction_widget: {
    type: "prediction_widget",
    layerScope: "root",
    icon: Scale,
    showInLibrary: true,
    category: "polls",
    library: {
      title: "Prediction",
      description:
        "Your Twitch prediction with live channel points, a countdown until it locks and the winner when you call it. Start the prediction on Twitch.",
    },
    defaultSize: { ...PREDICTION_WIDGET_DEFAULT_SIZE },
    createRootItems: createPredictionWidgetRootItems,
    CanvasContent: PredictionWidgetCanvas,
    SettingsPanel: PredictionWidgetSettings,
  },
  ad_widget: {
    type: "ad_widget",
    layerScope: "root",
    icon: Megaphone,
    showInLibrary: true,
    category: "ads",
    library: {
      title: "Ads",
      description:
        "A heads-up before your ad break and a countdown while it runs, so viewers know when you're back.",
    },
    defaultSize: { ...AD_WIDGET_DEFAULT_SIZE },
    createRootItems: createAdWidgetRootItems,
    CanvasContent: AdWidgetCanvas,
    SettingsPanel: AdWidgetSettings,
  },
  uptime_widget: {
    type: "uptime_widget",
    layerScope: "root",
    icon: Radio,
    showInLibrary: true,
    category: "layout",
    library: {
      title: "Uptime",
      description: "How long you have been live, straight from Twitch. Hides itself when you are offline.",
    },
    defaultSize: { ...UPTIME_WIDGET_DEFAULT_SIZE },
    createRootItems: createUptimeWidgetRootItems,
    CanvasContent: UptimeWidgetCanvas,
    SettingsPanel: UptimeWidgetSettings,
  },  workflow_player_widget: {
    type: "workflow_player_widget",
    layerScope: "root",
    icon: Workflow,
    showInLibrary: true,
    category: "media",
    library: {
      title: "Workflow player",
      description: "Plays the clips and messages your workflows send, like a raider's clip or a thank-you for a big cheer.",
    },
    defaultSize: { ...WORKFLOW_PLAYER_WIDGET_DEFAULT_SIZE },
    createRootItems: createWorkflowPlayerWidgetRootItems,
    CanvasContent: WorkflowPlayerWidgetCanvas,
    SettingsPanel: WorkflowPlayerWidgetSettings,
  },

  credits_widget: {
    type: "credits_widget",
    layerScope: "root",
    icon: ScrollText,
    showInLibrary: true,
    category: "credits",
    library: {
      title: "End credits",
      description:
        "Rolls the names from your stream when your ending scene comes up: followers, subs, gifts, Bits, raids and more.",
    },
    defaultSize: { ...CREDITS_WIDGET_DEFAULT_SIZE },
    createRootItems: createCreditsWidgetRootItems,
    CanvasContent: CreditsWidgetCanvas,
    SettingsPanel: CreditsWidgetSettings,
  },
  label_widget: {
    type: "label_widget",
    layerScope: "root",
    icon: Tag,
    showInLibrary: true,
    category: "labels",
    library: {
      title: "Label",
      description:
        "Latest follower, top cheerer, sub count, recent raids and more. Pick one and it updates the second it happens.",
    },
    defaultSize: { ...LABEL_WIDGET_DEFAULT_SIZE },
    createRootItems: createLabelWidgetRootItems,
    libraryPresets: [
      {
        id: "label_widget:event_list",
        icon: ListOrdered,
        title: "Event list",
        description:
          "A running feed of your latest follows, subs, cheers, raids and rewards. Pick which ones show.",
        createRootItems: createEventListRootItems,
      },
    ],
    CanvasContent: LabelWidgetCanvas,
    SettingsPanel: LabelWidgetSettings,
  },
  text_widget: {
    type: "text_widget",
    layerScope: "root",
    icon: Type,
    showInLibrary: true,
    category: "layout",
    library: {
      title: "Text",
      description: "Static text with font size, color, and alignment.",
    },
    defaultSize: { ...TEXT_WIDGET_DEFAULT_SIZE },
    createRootItems: createTextWidgetRootItems,
    CanvasContent: TextWidgetRenderer,
    SettingsPanel: TextWidgetSettings,
  },
  image_widget: {
    type: "image_widget",
    layerScope: "root",
    icon: ImageIcon,
    showInLibrary: true,
    category: "media",
    library: {
      title: "Image",
      description: "A picture from your media library: logo, webcam frame, sponsor, anything. GIFs move.",
    },
    defaultSize: { ...IMAGE_WIDGET_DEFAULT_SIZE },
    createRootItems: createMediaWidgetRootItems("image_widget"),
    CanvasContent: ImageWidgetCanvas,
    SettingsPanel: MediaWidgetSettings,
  },
  video_widget: {
    type: "video_widget",
    layerScope: "root",
    icon: Video,
    showInLibrary: true,
    category: "media",
    library: {
      title: "Video",
      description: "A video from your media library, looping or played once. Animated backgrounds, stingers, transparent WebM.",
    },
    defaultSize: { ...VIDEO_WIDGET_DEFAULT_SIZE },
    createRootItems: createMediaWidgetRootItems("video_widget"),
    CanvasContent: VideoWidgetCanvas,
    SettingsPanel: MediaWidgetSettings,
  },
  slideshow_widget: {
    type: "slideshow_widget",
    layerScope: "root",
    icon: Images,
    showInLibrary: true,
    category: "media",
    library: {
      title: "Slideshow",
      description: "Several pictures taking turns in one spot. Sponsors, socials, your schedule, fan art.",
    },
    defaultSize: { ...SLIDESHOW_WIDGET_DEFAULT_SIZE },
    createRootItems: createSlideshowWidgetRootItems,
    CanvasContent: SlideshowWidgetCanvas,
    SettingsPanel: SlideshowWidgetSettings,
  },
  shape_widget: {
    type: "shape_widget",
    layerScope: "root",
    icon: Shapes,
    showInLibrary: true,
    category: "layout",
    library: {
      title: "Shape",
      description:
        "Rectangle, circle, triangle, diamond, star or line. Pick a color and an outline to build frames, backdrops and dividers.",
    },
    defaultSize: { ...SHAPE_WIDGET_DEFAULT_SIZE },
    createRootItems: createShapeWidgetRootItems,
    CanvasContent: ShapeWidgetRenderer,
    SettingsPanel: ShapeWidgetSettings,
  },
  timer_widget: {
    type: "timer_widget",
    layerScope: "root",
    icon: Timer,
    showInLibrary: true,
    category: "layout",
    library: {
      title: "Countdown",
      description:
        "Count down to a date and time—starting soon, breaks, or anything you schedule.",
    },
    defaultSize: { ...TIMER_WIDGET_DEFAULT_SIZE },
    createRootItems: createTimerWidgetRootItems,
    CanvasContent: TimerWidgetRenderer,
    SettingsPanel: TimerWidgetSettings,
  },
  clock_widget: {
    type: "clock_widget",
    layerScope: "root",
    icon: Clock,
    showInLibrary: true,
    category: "layout",
    library: {
      title: "Time",
      description:
        "Live date and time—local or a fixed time zone, with typography you control.",
    },
    defaultSize: { ...CLOCK_WIDGET_DEFAULT_SIZE },
    createRootItems: createClockWidgetRootItems,
    CanvasContent: ClockWidgetRenderer,
    SettingsPanel: ClockWidgetSettings,
  },
  irl_speed_widget: {
    type: "irl_speed_widget",
    layerScope: "root",
    icon: Gauge,
    showInLibrary: true,
    category: "irl",
    library: { title: "IRL · Speed", description: "Live GPS speed from an IRL stream." },
    defaultSize: { ...IRL_FIELD_WIDGET_DEFAULT_SIZE },
    createRootItems: createIrlSpeedWidgetRootItems,
    CanvasContent: IrlFieldWidgetCanvas,
    SettingsPanel: IrlFieldWidgetSettings,
  },
  irl_heading_widget: {
    type: "irl_heading_widget",
    layerScope: "root",
    icon: Compass,
    showInLibrary: true,
    category: "irl",
    library: { title: "IRL · Heading", description: "Live GPS heading direction from an IRL stream." },
    defaultSize: { ...IRL_FIELD_WIDGET_DEFAULT_SIZE },
    createRootItems: createIrlHeadingWidgetRootItems,
    CanvasContent: IrlFieldWidgetCanvas,
    SettingsPanel: IrlFieldWidgetSettings,
  },
  irl_altitude_widget: {
    type: "irl_altitude_widget",
    layerScope: "root",
    icon: Mountain,
    showInLibrary: true,
    category: "irl",
    library: { title: "IRL · Altitude", description: "Live GPS altitude from an IRL stream." },
    defaultSize: { ...IRL_FIELD_WIDGET_DEFAULT_SIZE },
    createRootItems: createIrlAltitudeWidgetRootItems,
    CanvasContent: IrlFieldWidgetCanvas,
    SettingsPanel: IrlFieldWidgetSettings,
  },
  irl_latitude_widget: {
    type: "irl_latitude_widget",
    layerScope: "root",
    icon: MoveVertical,
    showInLibrary: true,
    category: "irl",
    library: { title: "IRL · Latitude", description: "Live GPS latitude from an IRL stream." },
    defaultSize: { ...IRL_FIELD_WIDGET_DEFAULT_SIZE },
    createRootItems: createIrlLatitudeWidgetRootItems,
    CanvasContent: IrlFieldWidgetCanvas,
    SettingsPanel: IrlFieldWidgetSettings,
  },
  irl_longitude_widget: {
    type: "irl_longitude_widget",
    layerScope: "root",
    icon: MoveHorizontal,
    showInLibrary: true,
    category: "irl",
    library: { title: "IRL · Longitude", description: "Live GPS longitude from an IRL stream." },
    defaultSize: { ...IRL_FIELD_WIDGET_DEFAULT_SIZE },
    createRootItems: createIrlLongitudeWidgetRootItems,
    CanvasContent: IrlFieldWidgetCanvas,
    SettingsPanel: IrlFieldWidgetSettings,
  },
  irl_accuracy_widget: {
    type: "irl_accuracy_widget",
    layerScope: "root",
    icon: Crosshair,
    showInLibrary: true,
    category: "irl",
    library: { title: "IRL · Accuracy", description: "Live GPS accuracy from an IRL stream." },
    defaultSize: { ...IRL_FIELD_WIDGET_DEFAULT_SIZE },
    createRootItems: createIrlAccuracyWidgetRootItems,
    CanvasContent: IrlFieldWidgetCanvas,
    SettingsPanel: IrlFieldWidgetSettings,
  },
  custom_widget: {
    type: "custom_widget",
    layerScope: "root",
    icon: Code2,
    showInLibrary: false,
    category: "other",
    library: {
      title: "Custom Widget",
      description: "Build your own widget with HTML, JavaScript, and Tailwind CSS.",
    },
    defaultSize: { ...CUSTOM_WIDGET_DEFAULT_SIZE },
    createRootItems: createCustomWidgetRootItems,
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

export function isRootLayerType(type: OverlayItemType): boolean {
  return isRootOverlayItemType(type);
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

/** The `createRootItems` behind a library card: the preset's, or the widget's own. */
export function getLibraryRootItemFactory(type: RootOverlayItemType, presetId?: string) {
  const def = OVERLAY_WIDGET_REGISTRY[type];
  if (!presetId) return def?.createRootItems;
  return def?.libraryPresets?.find((preset) => preset.id === presetId)?.createRootItems;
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
