/**
 * What every root widget is: its place in the library, its size and the items
 * it adds. Plain values and functions, no React and no panels, so the editor's
 * store, its helpers and tests can use the list without loading the editor.
 *
 * What a widget looks like in the editor (icon, canvas, settings panel) is
 * added in `overlay-widget-registry.tsx`.
 */

import type { OverlayItemType, RootOverlayItemType } from "@repo/ui/components/overlay/types/base";
import { isRootOverlayItemType } from "@repo/ui/components/overlay/types/base";
import { getClipDisplayChildren } from "@repo/ui/components/overlay/types/clips";
import {
  CLIPS_WIDGET_DEFAULT_SIZE,
  createClipsWidgetRootItems,
} from "../widgets/clips/clips-widget-definition";
import {
  createTextWidgetRootItems,
  TEXT_WIDGET_DEFAULT_SIZE,
} from "../widgets/text/text-widget-definition";
import {
  IMAGE_WIDGET_DEFAULT_SIZE,
  VIDEO_WIDGET_DEFAULT_SIZE,
  createMediaWidgetRootItems,
} from "../widgets/media/media-widget-definition";
import {
  SHAPE_WIDGET_DEFAULT_SIZE,
  createShapeWidgetRootItems,
} from "../widgets/shape/shape-widget-definition";
import {
  SLIDESHOW_WIDGET_DEFAULT_SIZE,
  createSlideshowWidgetRootItems,
} from "../widgets/slideshow/slideshow-widget-definition";
import {
  createTimerWidgetRootItems,
  TIMER_WIDGET_DEFAULT_SIZE,
} from "../widgets/timer/timer-widget-definition";
import {
  CLOCK_WIDGET_DEFAULT_SIZE,
  createClockWidgetRootItems,
} from "../widgets/clock/clock-widget-definition";
import {
  IRL_FIELD_WIDGET_DEFAULT_SIZE,
  createIrlSpeedWidgetRootItems,
  createIrlHeadingWidgetRootItems,
  createIrlAltitudeWidgetRootItems,
  createIrlLatitudeWidgetRootItems,
  createIrlLongitudeWidgetRootItems,
  createIrlAccuracyWidgetRootItems,
} from "../widgets/irl/irl-field-widget-definition";
import {
  CUSTOM_WIDGET_DEFAULT_SIZE,
  createCustomWidgetRootItems,
} from "../widgets/custom/custom-widget-definition";
import {
  ALERT_WIDGET_DEFAULT_SIZE,
  createAlertWidgetRootItems,
} from "../widgets/alert/alert-widget-definition";
import {
  CHAT_WIDGET_DEFAULT_SIZE,
  createChatWidgetRootItems,
} from "../widgets/chat/chat-widget-definition";
import {
  GOAL_WIDGET_DEFAULT_SIZE,
  createGoalWidgetRootItems,
} from "../widgets/goal/goal-widget-definition";
import {
  POLL_WIDGET_DEFAULT_SIZE,
  createPollWidgetRootItems,
} from "../widgets/poll/poll-widget-definition";
import {
  PREDICTION_WIDGET_DEFAULT_SIZE,
  createPredictionWidgetRootItems,
} from "../widgets/prediction/prediction-widget-definition";
import {
  QUEUE_WIDGET_DEFAULT_SIZE,
  createQueueWidgetRootItems,
} from "../widgets/queue/queue-widget-definition";
import {
  AD_WIDGET_DEFAULT_SIZE,
  createAdWidgetRootItems,
} from "../widgets/ads/ad-widget-definition";
import {
  UPTIME_WIDGET_DEFAULT_SIZE,
  createUptimeWidgetRootItems,
} from "../widgets/uptime/uptime-widget-definition";
import {
  WORKFLOW_PLAYER_WIDGET_DEFAULT_SIZE,
  createWorkflowPlayerWidgetRootItems,
} from "../widgets/workflow-player/workflow-player-widget-definition";
import {
  CREDITS_WIDGET_DEFAULT_SIZE,
  createCreditsWidgetRootItems,
} from "../widgets/credits/credits-widget-definition";
import {
  LABEL_WIDGET_DEFAULT_SIZE,
  createEventListRootItems,
  createLabelWidgetRootItems,
} from "../widgets/label/label-widget-definition";
import { EMOTE_WIDGET_DEFAULT_SIZE, createEmoteWidgetRootItems } from "../widgets/emote/emote-widget-definition";
import { COMBO_WIDGET_DEFAULT_SIZE, createComboWidgetRootItems } from "../widgets/combo/combo-widget-definition";
import {
  HYPE_TRAIN_WIDGET_DEFAULT_SIZE,
  createHypeTrainWidgetRootItems,
} from "../widgets/hype-train/hype-train-widget-definition";
import type { OverlayLibraryPresetData, OverlayRootWidgetData } from "./overlay-widget-registry.types";

export const EVENT_LIST_PRESET: OverlayLibraryPresetData = {
  id: "label_widget:event_list",
  title: "Event list",
  description:
    "A running feed of your latest follows, subs, cheers, raids and rewards. Pick which ones show.",
  createRootItems: createEventListRootItems,
};

export const OVERLAY_WIDGET_DATA = {
  clips_widget: {
    type: "clips_widget",
    layerScope: "root",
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
  },
  alert_widget: {
    type: "alert_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "alerts",
    library: {
      title: "Alert box",
      description:
        "Follow, sub, cheer, and raid alerts with your own images, videos, and sounds. No code needed.",
    },
    defaultSize: { ...ALERT_WIDGET_DEFAULT_SIZE },
    createRootItems: createAlertWidgetRootItems,
  },
  chat_widget: {
    type: "chat_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "alerts",
    library: {
      title: "Chat box",
      description:
        "Your Twitch chat on stream, with badges and 7TV, BTTV and FFZ emotes. Deleted messages disappear.",
    },
    defaultSize: { ...CHAT_WIDGET_DEFAULT_SIZE },
    createRootItems: createChatWidgetRootItems,
  },
  emote_widget: {
    type: "emote_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "alerts",
    library: {
      title: "Emote wall",
      description:
        "Chat emotes fly across your stream, and follows, subs, cheers and raids set off a big burst. Works with 7TV, BTTV and FFZ.",
    },
    defaultSize: { ...EMOTE_WIDGET_DEFAULT_SIZE },
    createRootItems: createEmoteWidgetRootItems,
  },
  combo_widget: {
    type: "combo_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "alerts",
    library: {
      title: "Emote combo",
      description:
        "When chat spams the same emote, a counter shows it on stream and punches up with every hit. Works with 7TV, BTTV and FFZ.",
    },
    defaultSize: { ...COMBO_WIDGET_DEFAULT_SIZE },
    createRootItems: createComboWidgetRootItems,
  },
  hype_train_widget: {
    type: "hype_train_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "alerts",
    library: {
      title: "Hype train",
      description:
        "During a hype train, a train bounces around your stream with a wagon for everyone who cheered, subbed or gifted. Picture and name on every one.",
    },
    defaultSize: { ...HYPE_TRAIN_WIDGET_DEFAULT_SIZE },
    createRootItems: createHypeTrainWidgetRootItems,
  },
  follower_goal_widget: {
    type: "follower_goal_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "goals",
    library: {
      title: "Follower goal",
      description:
        "Your Twitch follower goal as a live progress bar. Make the goal on Twitch, watch it fill here.",
    },
    defaultSize: { ...GOAL_WIDGET_DEFAULT_SIZE },
    createRootItems: createGoalWidgetRootItems("follower_goal_widget"),
  },
  sub_goal_widget: {
    type: "sub_goal_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "goals",
    library: {
      title: "Sub goal",
      description:
        "Your Twitch sub goal, whichever kind you run: total or new, subs or sub points.",
    },
    defaultSize: { ...GOAL_WIDGET_DEFAULT_SIZE },
    createRootItems: createGoalWidgetRootItems("sub_goal_widget"),
  },
  bits_goal_widget: {
    type: "bits_goal_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "goals",
    library: {
      title: "Bits goal",
      description:
        "Your Twitch Bits goal, counting Bits or cheerers. Fills with every cheer.",
    },
    defaultSize: { ...GOAL_WIDGET_DEFAULT_SIZE },
    createRootItems: createGoalWidgetRootItems("bits_goal_widget"),
  },
  poll_widget: {
    type: "poll_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "polls",
    library: {
      title: "Poll",
      description:
        "Your Twitch poll with live votes, a countdown and the winner when it closes. Start the poll on Twitch.",
    },
    defaultSize: { ...POLL_WIDGET_DEFAULT_SIZE },
    createRootItems: createPollWidgetRootItems,
  },
  prediction_widget: {
    type: "prediction_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "polls",
    library: {
      title: "Prediction",
      description:
        "Your Twitch prediction with live channel points, a countdown until it locks and the winner when you call it. Start the prediction on Twitch.",
    },
    defaultSize: { ...PREDICTION_WIDGET_DEFAULT_SIZE },
    createRootItems: createPredictionWidgetRootItems,
  },
  queue_widget: {
    type: "queue_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "alerts",
    library: {
      title: "Queue",
      description: "Who plays with you now, who is next and how many wait. Hides itself while your queue is closed and empty.",
    },
    defaultSize: { ...QUEUE_WIDGET_DEFAULT_SIZE },
    createRootItems: createQueueWidgetRootItems,
  },
  ad_widget: {
    type: "ad_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "ads",
    library: {
      title: "Ads",
      description:
        "A heads-up before your ad break and a countdown while it runs, so viewers know when you're back.",
    },
    defaultSize: { ...AD_WIDGET_DEFAULT_SIZE },
    createRootItems: createAdWidgetRootItems,
  },
  uptime_widget: {
    type: "uptime_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "layout",
    library: {
      title: "Uptime",
      description: "How long you have been live, straight from Twitch. Hides itself when you are offline.",
    },
    defaultSize: { ...UPTIME_WIDGET_DEFAULT_SIZE },
    createRootItems: createUptimeWidgetRootItems,
  },
  workflow_player_widget: {
    type: "workflow_player_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "media",
    library: {
      title: "Workflow player",
      description: "Plays the clips and messages your workflows send, like a raider's clip or a thank-you for a big cheer.",
    },
    defaultSize: { ...WORKFLOW_PLAYER_WIDGET_DEFAULT_SIZE },
    createRootItems: createWorkflowPlayerWidgetRootItems,
  },
  credits_widget: {
    type: "credits_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "credits",
    library: {
      title: "End credits",
      description:
        "Rolls the names from your stream when your ending scene comes up: followers, subs, gifts, Bits, raids and more.",
    },
    defaultSize: { ...CREDITS_WIDGET_DEFAULT_SIZE },
    createRootItems: createCreditsWidgetRootItems,
  },
  label_widget: {
    type: "label_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "labels",
    library: {
      title: "Label",
      description:
        "Latest follower, top cheerer, sub count, recent raids and more. Pick one and it updates the second it happens.",
    },
    defaultSize: { ...LABEL_WIDGET_DEFAULT_SIZE },
    createRootItems: createLabelWidgetRootItems,
    libraryPresets: [EVENT_LIST_PRESET],
  },
  text_widget: {
    type: "text_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "layout",
    library: {
      title: "Text",
      description: "Static text with font size, color, and alignment.",
    },
    defaultSize: { ...TEXT_WIDGET_DEFAULT_SIZE },
    createRootItems: createTextWidgetRootItems,
  },
  image_widget: {
    type: "image_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "media",
    library: {
      title: "Image",
      description: "A picture from your media library: logo, webcam frame, sponsor, anything. GIFs move.",
    },
    defaultSize: { ...IMAGE_WIDGET_DEFAULT_SIZE },
    createRootItems: createMediaWidgetRootItems("image_widget"),
  },
  video_widget: {
    type: "video_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "media",
    library: {
      title: "Video",
      description: "A video from your media library, looping or played once. Animated backgrounds, stingers, transparent WebM.",
    },
    defaultSize: { ...VIDEO_WIDGET_DEFAULT_SIZE },
    createRootItems: createMediaWidgetRootItems("video_widget"),
  },
  slideshow_widget: {
    type: "slideshow_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "media",
    library: {
      title: "Slideshow",
      description: "Several pictures taking turns in one spot. Sponsors, socials, your schedule, fan art.",
    },
    defaultSize: { ...SLIDESHOW_WIDGET_DEFAULT_SIZE },
    createRootItems: createSlideshowWidgetRootItems,
  },
  shape_widget: {
    type: "shape_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "layout",
    library: {
      title: "Shape",
      description:
        "Rectangle, circle, triangle, diamond, star or line. Pick a color and an outline to build frames, backdrops and dividers.",
    },
    defaultSize: { ...SHAPE_WIDGET_DEFAULT_SIZE },
    createRootItems: createShapeWidgetRootItems,
  },
  timer_widget: {
    type: "timer_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "layout",
    library: {
      title: "Countdown",
      description:
        "Count down to a date and time—starting soon, breaks, or anything you schedule.",
    },
    defaultSize: { ...TIMER_WIDGET_DEFAULT_SIZE },
    createRootItems: createTimerWidgetRootItems,
  },
  clock_widget: {
    type: "clock_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "layout",
    library: {
      title: "Time",
      description:
        "Live date and time—local or a fixed time zone, with typography you control.",
    },
    defaultSize: { ...CLOCK_WIDGET_DEFAULT_SIZE },
    createRootItems: createClockWidgetRootItems,
  },
  irl_speed_widget: {
    type: "irl_speed_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "irl",
    library: { title: "IRL · Speed", description: "Live GPS speed from an IRL stream." },
    defaultSize: { ...IRL_FIELD_WIDGET_DEFAULT_SIZE },
    createRootItems: createIrlSpeedWidgetRootItems,
  },
  irl_heading_widget: {
    type: "irl_heading_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "irl",
    library: { title: "IRL · Heading", description: "Live GPS heading direction from an IRL stream." },
    defaultSize: { ...IRL_FIELD_WIDGET_DEFAULT_SIZE },
    createRootItems: createIrlHeadingWidgetRootItems,
  },
  irl_altitude_widget: {
    type: "irl_altitude_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "irl",
    library: { title: "IRL · Altitude", description: "Live GPS altitude from an IRL stream." },
    defaultSize: { ...IRL_FIELD_WIDGET_DEFAULT_SIZE },
    createRootItems: createIrlAltitudeWidgetRootItems,
  },
  irl_latitude_widget: {
    type: "irl_latitude_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "irl",
    library: { title: "IRL · Latitude", description: "Live GPS latitude from an IRL stream." },
    defaultSize: { ...IRL_FIELD_WIDGET_DEFAULT_SIZE },
    createRootItems: createIrlLatitudeWidgetRootItems,
  },
  irl_longitude_widget: {
    type: "irl_longitude_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "irl",
    library: { title: "IRL · Longitude", description: "Live GPS longitude from an IRL stream." },
    defaultSize: { ...IRL_FIELD_WIDGET_DEFAULT_SIZE },
    createRootItems: createIrlLongitudeWidgetRootItems,
  },
  irl_accuracy_widget: {
    type: "irl_accuracy_widget",
    layerScope: "root",
    showInLibrary: true,
    category: "irl",
    library: { title: "IRL · Accuracy", description: "Live GPS accuracy from an IRL stream." },
    defaultSize: { ...IRL_FIELD_WIDGET_DEFAULT_SIZE },
    createRootItems: createIrlAccuracyWidgetRootItems,
  },
  custom_widget: {
    type: "custom_widget",
    layerScope: "root",
    showInLibrary: false,
    category: "other",
    library: {
      title: "Custom Widget",
      description: "Build your own widget with HTML, JavaScript, and Tailwind CSS.",
    },
    defaultSize: { ...CUSTOM_WIDGET_DEFAULT_SIZE },
    createRootItems: createCustomWidgetRootItems,
  },
} satisfies Record<RootOverlayItemType, OverlayRootWidgetData>;

export function isRootLayerType(type: OverlayItemType): boolean {
  return isRootOverlayItemType(type);
}

/** Null for a row that belongs to a widget, like a clip's display field. */
export function getRootWidgetData(type: OverlayItemType): OverlayRootWidgetData | null {
  return isRootOverlayItemType(type) ? OVERLAY_WIDGET_DATA[type] : null;
}

/** The `createRootItems` behind a library card: the preset's, or the widget's own. */
export function getLibraryRootItemFactory(type: RootOverlayItemType, presetId?: string) {
  const data: OverlayRootWidgetData = OVERLAY_WIDGET_DATA[type];
  if (!presetId) return data.createRootItems;
  return data.libraryPresets?.find((preset) => preset.id === presetId)?.createRootItems;
}
