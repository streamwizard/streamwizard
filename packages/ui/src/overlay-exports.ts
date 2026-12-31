export * from "./components/overlay/types/base";
export * from "./components/overlay/types/clips";
export * from "./components/overlay/types/widgets";
export * from "./components/overlay/types/item";
export type {
  OverlayEventType,
  OverlaySocketMessage,
  BotBroadcastMessage,
  StreamWizardEventType,
} from "@repo/types/overlay-ws";
export * from "./components/overlay/widget-definition";
export {
  MIN_ITEM_SCALE,
  MAX_ITEM_SCALE,
  MIN_SOURCE_SIZE,
  MIN_ITEM_SIZE,
  NO_CROP,
  getDesignSize,
  getCropInsets,
  getSourceSize,
  hasCrop,
  getItemScale,
  applyScale,
  clampScale,
  clampCrop,
  type Size,
  type CropInsets,
} from "./components/overlay/lib/item-scale";
export {
  ANCHOR_X_VALUES,
  ANCHOR_Y_VALUES,
  DEFAULT_ANCHOR_X,
  DEFAULT_ANCHOR_Y,
  getAnchor,
  isAnchored,
  isAnchorX,
  isAnchorY,
  resolveAnchoredPosition,
  toAnchoredOffset,
  withAbsolutePosition,
  type Anchor,
  type AnchorX,
  type AnchorY,
} from "./components/overlay/lib/item-anchor";
export {
  OVERLAY_ACTIVITY_EVENT,
  reportOverlayActivity,
  type OverlayActivityKind,
} from "./components/overlay/lib/overlay-activity";
export { itemFlipTransform, itemTransform } from "./components/overlay/lib/item-flip";
export {
  UPLOADED_FONT_PREFIX,
  isUploadedFontRef,
  uploadedFontFaceCss,
  uploadedFontName,
  uploadedFontRef,
  uploadedFontUrl,
} from "./components/overlay/lib/font-ref";
export { scopeCss } from "./components/overlay/lib/scope-css";
export { WidgetScaleFrame } from "./components/overlay/WidgetScaleFrame";
export { formatCountdownMs, formatElapsedMs } from "./components/overlay/lib/format-countdown";
export { formatClockWidgetDisplay } from "./components/overlay/lib/format-clock-widget";
export {
  formatClipDuration,
  formatClipDate,
  formatClipViewCount,
  formatClipField,
  type ClipFieldData,
} from "./components/overlay/lib/format-clip-fields";
export {
  useGoogleFont,
  useGoogleFonts,
} from "./components/overlay/hooks/use-google-font";
export { TextWidgetRenderer } from "./components/overlay/widgets/text/TextWidgetRenderer";
export { TimerWidgetRenderer } from "./components/overlay/widgets/timer/TimerWidgetRenderer";
export { ClockWidgetRenderer } from "./components/overlay/widgets/clock/ClockWidgetRenderer";
export { ClipsWidgetRenderer } from "./components/overlay/widgets/clips/ClipsWidgetRenderer";
export type { ClipsWidgetRendererProps } from "./components/overlay/widgets/clips/ClipsWidgetRenderer";
export type { NextClipResult } from "./components/overlay/widgets/clips/clip-rotation";
export { fetchOk, loadWithRetry, retryDelayMs } from "./lib/load-with-retry";
export type { WidgetRenderProps } from "./components/overlay/widgets/text/TextWidgetRenderer";
export {
  textWidgetBaseDefinition,
  TEXT_WIDGET_DEFAULT_SIZE,
} from "./components/overlay/widgets/text/text-widget-definition";
export {
  timerWidgetBaseDefinition,
  TIMER_WIDGET_DEFAULT_SIZE,
} from "./components/overlay/widgets/timer/timer-widget-definition";
export {
  clockWidgetBaseDefinition,
  CLOCK_WIDGET_DEFAULT_SIZE,
} from "./components/overlay/widgets/clock/clock-widget-definition";
export {
  clipsWidgetBaseDefinition,
  CLIPS_WIDGET_DEFAULT_SIZE,
} from "./components/overlay/widgets/clips/clips-widget-definition";
export {
  IrlFieldWidgetRenderer,
  IRL_FIELD_WIDGET_DEFAULT_SIZE,
  collectIrlFieldFontFamilies,
  DEFAULT_IRL_FIELD_WIDGET_ITEM_CONFIG,
} from "./components/overlay/widgets/irl/irl-field-widget-definition";
export type { IrlFieldWidgetRendererProps } from "./components/overlay/widgets/irl/IrlFieldWidgetRenderer";
export {
  useIrlGeoData,
  type IrlConnectionStatus,
} from "./components/overlay/widgets/irl/use-irl-geo-data";
export {
  joinOverlayRoomsWith,
  subscribeToWsRoom,
  subscribeToWsRoomWith,
  wsStatusFromMessage,
  type WsEventListener,
  type WsRoomOptions,
  type WsRoomStatus,
} from "./components/overlay/lib/ws-store";
export {
  ALERT_EVENT_TYPES,
  ALERT_EVENT_CATEGORIES,
  ALERT_EVENT_SUBSCRIPTION_TYPES,
  ALERT_EVENT_LABELS,
  ALERT_AMOUNT_LABELS,
  ALERT_NAME_LABELS,
  ALERT_DEFAULT_ON_EVENTS,
  ALERT_MESSAGE_EVENTS,
  ALERT_GIFTER_EVENTS,
  ALERT_DETAIL_TOKENS,
  ALERT_TEMPLATE_TOKENS,
  ALERT_MAX_NAME_LENGTH,
  ALERT_CSS_PARTS,
  truncateAlertName,
  ALERT_TIER_EVENTS,
  ALERT_GIFTED_EVENTS,
  ALERT_ANONYMOUS_EVENTS,
  ALERT_EVENT_TWITCH_FEATURES,
  ALERT_SESSION_TOP_EVENTS,
  ALERT_VARIATION_EVENTS,
  ALERT_VARIATION_OPERATORS,
  ALERT_VARIATION_LIMITS,
  ALERT_SUB_TIERS,
  alertTimeline,
  type AlertTimeline,
  ALERT_TEST_BROWSER_EVENT,
  ALERT_TEST_PAYLOAD_KEY,
  DEFAULT_ALERT_VARIANT_TITLES,
  createDefaultAlertWidgetConfig,
  createDefaultAlertVariantConfig,
  normalizeAlertWidgetConfig,
  alertInstanceFromSocketMessage,
  alertSkipReason,
  alertTokensForEvent,
  alertVariationParameters,
  alertVariationOperators,
  alertVariationSummary,
  alertConditionSummary,
  alertVariationMatches,
  createAlertCondition,
  ALERT_VARIATION_MATCH_MODES,
  alertConditionMatches,
  alertTierLabel,
  alertForcedVariationId,
  alertFontFamilies,
  createAlertVariation,
  normalizeAlertName,
  pickAlertVariation,
  applyAlertLookToAll,
  renderAlertTemplate,
  alertAmountText,
  buildTestAlertSocketMessage,
  type AlertEventType,
  type AlertEventCategoryId,
  type AlertTemplateToken,
  type AlertVariation,
  type AlertVariationCondition,
  type AlertVariationContext,
  type AlertVariationOperator,
  type AlertVariationParameter,
  type AlertVariationMatch,
  type AlertSubTier,
  type AlertForcedVariation,
  type AlertVariantConfig,
  type AlertWidgetItemConfig,
  type AlertInstance,
  type AlertSkipReason,
  type AlertTestBrowserEventDetail,
} from "./components/overlay/widgets/alert/alert-widget-config";
export {
  ALERT_LOOK_KEYS,
  ALERT_TYPOGRAPHY_LIMITS,
  ALERT_CUSTOM_CSS_MAX_LENGTH,
  ALERT_PRESENTATION_KEYS,
  ALERT_LAYOUTS,
  ALERT_DURATION_MODES,
  ALERT_ANIMATIONS_IN,
  ALERT_ANIMATIONS_OUT,
  ALERT_ANIMATION_MAX_SECONDS,
  migrateAlertAnimationIn,
  migrateAlertAnimationOut,
  alertPresentationOf,
  type AlertPresentation,
  type AlertMediaKind,
  type AlertLayout,
  type AlertAnimationIn,
  type AlertAnimationOut,
  type AlertDurationMode,
} from "./components/overlay/widgets/alert/alert-presentation";
export {
  ALERT_ENTER_ANIMATIONS,
  ALERT_EXIT_ANIMATIONS,
  ALERT_HIGHLIGHT_ANIMATIONS,
  alertEffectKeyframes,
  alertEffectStyle,
  type AlertEffect,
  type AlertEffectStyle,
  type AlertEnterAnimation,
  type AlertExitAnimation,
  type AlertHighlightAnimation,
} from "./components/overlay/widgets/alert/alert-animations";
export { AlertWidgetRenderer } from "./components/overlay/widgets/alert/AlertWidgetRenderer";
export type { AlertWidgetRendererProps } from "./components/overlay/widgets/alert/AlertWidgetRenderer";
export {
  alertWidgetBaseDefinition,
  ALERT_WIDGET_DEFAULT_SIZE,
} from "./components/overlay/widgets/alert/alert-widget-definition";
export {
  CHAT_WIDGET_PRESETS,
  CHAT_WIDGET_PRESET_LABELS,
  CHAT_WIDGET_DIRECTIONS,
  CHAT_WIDGET_LAYOUTS,
  CHAT_WIDGET_ANIMATIONS_IN,
  CHAT_WIDGET_ANIMATIONS_OUT,
  CHAT_WIDGET_ANIMATION_LABELS,
  CHAT_WIDGET_NAME_COLOR_MODES,
  CHAT_WIDGET_NOTICE_KINDS,
  CHAT_WIDGET_NOTICE_LABELS,
  CHAT_WIDGET_EMOTE_PROVIDERS,
  CHAT_WIDGET_EMOTE_PROVIDER_LABELS,
  CHAT_WIDGET_LIMITS,
  DEFAULT_CHAT_WIDGET_HIDDEN_USERS,
  chatNoticeKind,
  chatWidgetHorizontalHeight,
  CHAT_WIDGET_VERTICAL_SIZE,
  CHAT_WIDGET_HORIZONTAL_MIN_WIDTH,
  createDefaultChatWidgetConfig,
  normalizeChatWidgetConfig,
  normalizeChatWidgetHiddenUsers,
  type ChatWidgetPreset,
  type ChatWidgetDirection,
  type ChatWidgetLayout,
  type ChatWidgetAnimationIn,
  type ChatWidgetAnimationOut,
  type ChatWidgetNameColorMode,
  type ChatWidgetNoticeKind,
  type ChatWidgetItemConfig,
} from "./components/overlay/widgets/chat/chat-widget-config";
export { ChatWidgetRenderer } from "./components/overlay/widgets/chat/ChatWidgetRenderer";
export type { ChatWidgetRendererProps } from "./components/overlay/widgets/chat/ChatWidgetRenderer";
export {
  chatWidgetBaseDefinition,
  CHAT_WIDGET_DEFAULT_SIZE,
} from "./components/overlay/widgets/chat/chat-widget-definition";
export {
  GOAL_WIDGET_TYPES,
  GOAL_WIDGET_PRESETS,
  GOAL_WIDGET_PRESET_LABELS,
  GOAL_WIDGET_PRESET_SIZES,
  GOAL_WIDGET_ARCADE_FONT,
  GOAL_WIDGET_FILL_MODES,
  GOAL_WIDGET_CELEBRATIONS,
  GOAL_WIDGET_CELEBRATION_LABELS,
  GOAL_WIDGET_ANIMATIONS_IN,
  GOAL_WIDGET_ANIMATIONS_OUT,
  GOAL_WIDGET_ANIMATION_LABELS,
  GOAL_WIDGET_ON_END,
  GOAL_WIDGET_LABELS,
  GOAL_WIDGET_LIMITS,
  TWITCH_GOAL_TYPES,
  TWITCH_GOAL_TYPE_LABELS,
  isGoalWidgetType,
  twitchGoalTypesFor,
  createDefaultGoalWidgetConfig,
  goalPresetChange,
  normalizeGoalWidgetConfig,
  type GoalWidgetType,
  type GoalWidgetOnEnd,
  type GoalWidgetPreset,
  type GoalWidgetFillMode,
  type GoalWidgetCelebration,
  type GoalWidgetAnimationIn,
  type GoalWidgetAnimationOut,
  type GoalWidgetItemConfig,
  type TwitchGoalType,
} from "./components/overlay/widgets/goal/goal-widget-config";
export {
  GOAL_RESET_BROWSER_EVENT,
  applyGoalFrame,
  goalProgress,
  isDemoGoalFrame,
  pickGoal,
  seedGoals,
  type FetchedGoal,
  type GoalResetBrowserEventDetail,
  type GoalSnapshot,
  type GoalWidgetFrame,
  type GoalWidgetState,
} from "./components/overlay/widgets/goal/goal-widget-state";
export { GoalWidgetRenderer } from "./components/overlay/widgets/goal/GoalWidgetRenderer";
export type { GoalWidgetRendererProps } from "./components/overlay/widgets/goal/GoalWidgetRenderer";
export {
  followerGoalWidgetBaseDefinition,
  subGoalWidgetBaseDefinition,
  bitsGoalWidgetBaseDefinition,
  GOAL_WIDGET_DEFAULT_SIZE,
} from "./components/overlay/widgets/goal/goal-widget-definition";
export {
  POLL_WIDGET_TYPE,
  POLL_MAX_CHOICES,
  POLL_WIDGET_PRESETS,
  POLL_WIDGET_PRESET_LABELS,
  POLL_WIDGET_PRESET_SIZES,
  POLL_WIDGET_COLOR_MODES,
  POLL_WIDGET_CELEBRATIONS,
  POLL_WIDGET_ANIMATIONS_IN,
  POLL_WIDGET_ANIMATIONS_OUT,
  POLL_WIDGET_LIMITS,
  POLL_DEFAULT_CHOICE_COLORS,
  createDefaultPollWidgetConfig,
  normalizePollWidgetConfig,
  type PollWidgetType,
  type PollWidgetPreset,
  type PollWidgetColorMode,
  type PollWidgetCelebration,
  type PollWidgetAnimationIn,
  type PollWidgetAnimationOut,
  type PollWidgetItemConfig,
} from "./components/overlay/widgets/poll/poll-widget-config";
export {
  DEMO_POLL_ID,
  POLL_RESET_BROWSER_EVENT,
  applyPollFrame,
  isDemoPollFrame,
  seedPoll,
  type FetchedPoll,
  type PollResetBrowserEventDetail,
  type PollSnapshot,
  type PollWidgetFrame,
  type PollWidgetState,
} from "./components/overlay/widgets/poll/poll-widget-state";
export { buildPollView, type PollView, type PollChoiceView } from "./components/overlay/widgets/poll/poll-view";
export { PollWidgetRenderer } from "./components/overlay/widgets/poll/PollWidgetRenderer";
export type { PollWidgetRendererProps } from "./components/overlay/widgets/poll/PollWidgetRenderer";
export { pollWidgetBaseDefinition, POLL_WIDGET_DEFAULT_SIZE } from "./components/overlay/widgets/poll/poll-widget-definition";
export {
  QUEUE_WIDGET_TYPE,
  QUEUE_WIDGET_PRESETS,
  QUEUE_WIDGET_PRESET_LABELS,
  QUEUE_WIDGET_PRESET_SIZES,
  QUEUE_WIDGET_LIMITS,
  createDefaultQueueWidgetConfig,
  normalizeQueueWidgetConfig,
  type QueueWidgetPreset,
  type QueueWidgetItemConfig,
} from "./components/overlay/widgets/queue/queue-widget-config";
export { QUEUE_LIVE } from "./components/overlay/widgets/queue/queue-live";
export { buildQueueView } from "./components/overlay/widgets/queue/queue-view";
export { QueueWidgetRenderer } from "./components/overlay/widgets/queue/QueueWidgetRenderer";
export { QueueList } from "./components/overlay/widgets/queue/presets/QueueList";
export { queueWidgetBaseDefinition, QUEUE_WIDGET_DEFAULT_SIZE } from "./components/overlay/widgets/queue/queue-widget-definition";
export type { WidgetTextConfig } from "./components/overlay/widgets/goal/presets/shared";
export { useLiveWidgetState } from "./components/overlay/hooks/use-live-widget-state";
export {
  PREDICTION_WIDGET_TYPE,
  PREDICTION_MAX_OUTCOMES,
  PREDICTION_DEFAULT_OUTCOME_COLORS,
  createDefaultPredictionWidgetConfig,
  normalizePredictionWidgetConfig,
  type PredictionWidgetType,
  type PredictionWidgetItemConfig,
} from "./components/overlay/widgets/prediction/prediction-widget-config";
export {
  DEMO_PREDICTION_ID,
  PREDICTION_RESET_BROWSER_EVENT,
  PREDICTION_WIDGET_FRAME_TYPES,
  applyPredictionFrame,
  isDemoPredictionFrame,
  seedPrediction,
  type FetchedPrediction,
  type PredictionOutcomeSnapshot,
  type PredictionResetBrowserEventDetail,
  type PredictionSnapshot,
  type PredictionStatus,
  type PredictionWidgetFrame,
  type PredictionWidgetState,
} from "./components/overlay/widgets/prediction/prediction-widget-state";
export {
  buildPredictionView,
  PREDICTION_CANCELED_TEXT,
  PREDICTION_LOCKED_TEXT,
} from "./components/overlay/widgets/prediction/prediction-view";
export { PredictionWidgetRenderer } from "./components/overlay/widgets/prediction/PredictionWidgetRenderer";
export type { PredictionWidgetRendererProps } from "./components/overlay/widgets/prediction/PredictionWidgetRenderer";
export {
  predictionWidgetBaseDefinition,
  PREDICTION_WIDGET_DEFAULT_SIZE,
} from "./components/overlay/widgets/prediction/prediction-widget-definition";
export {
  AD_WIDGET_TYPE,
  AD_WIDGET_PRESETS,
  AD_WIDGET_PRESET_LABELS,
  AD_WIDGET_PRESET_SIZES,
  AD_WIDGET_ANIMATIONS_IN,
  AD_WIDGET_ANIMATIONS_OUT,
  AD_WIDGET_LIMITS,
  AD_TIME_TOKEN,
  createDefaultAdWidgetConfig,
  normalizeAdWidgetConfig,
  type AdWidgetType,
  type AdWidgetPreset,
  type AdWidgetAnimationIn,
  type AdWidgetAnimationOut,
  type AdWidgetItemConfig,
} from "./components/overlay/widgets/ads/ad-widget-config";
export {
  AD_BACK_MS,
  AD_RESET_BROWSER_EVENT,
  AD_SCHEDULE_TEST_BROWSER_EVENT,
  EMPTY_AD_STATE,
  adPhase,
  applyAdFrame,
  formatAdTime,
  isDemoAdFrame,
  scheduleFrom,
  type AdPhase,
  type AdPhaseView,
  type AdResetBrowserEventDetail,
  type AdScheduleSnapshot,
  type AdScheduleTestBrowserEventDetail,
  type AdWidgetFrame,
  type AdWidgetState,
  type FetchedAdSchedule,
} from "./components/overlay/widgets/ads/ad-widget-state";
export { AdWidgetRenderer } from "./components/overlay/widgets/ads/AdWidgetRenderer";
export type { AdWidgetRendererProps } from "./components/overlay/widgets/ads/AdWidgetRenderer";
export { adWidgetBaseDefinition, AD_WIDGET_DEFAULT_SIZE } from "./components/overlay/widgets/ads/ad-widget-definition";
export {
  UPTIME_WIDGET_TYPE,
  UPTIME_WIDGET_LAYOUTS,
  UPTIME_WIDGET_LIMITS,
  createDefaultUptimeWidgetConfig,
  normalizeUptimeWidgetConfig,
  formatUptime,
  type UptimeWidgetType,
  type UptimeWidgetLayout,
  type UptimeWidgetItemConfig,
} from "./components/overlay/widgets/uptime/uptime-widget-config";
export { UptimeWidgetRenderer } from "./components/overlay/widgets/uptime/UptimeWidgetRenderer";
export type { UptimeWidgetRendererProps } from "./components/overlay/widgets/uptime/UptimeWidgetRenderer";
export { uptimeWidgetBaseDefinition, UPTIME_WIDGET_DEFAULT_SIZE } from "./components/overlay/widgets/uptime/uptime-widget-definition";
export {
  WORKFLOW_PLAYER_WIDGET_TYPE,
  WORKFLOW_PLAYER_CAPTION_POSITIONS,
  WORKFLOW_PLAYER_LIMITS,
  createDefaultWorkflowPlayerWidgetConfig,
  normalizeWorkflowPlayerWidgetConfig,
  type WorkflowPlayerWidgetType,
  type WorkflowPlayerCaptionPosition,
  type WorkflowPlayerWidgetItemConfig,
} from "./components/overlay/widgets/workflow-player/workflow-player-config";
export { WorkflowPlayerWidgetRenderer } from "./components/overlay/widgets/workflow-player/WorkflowPlayerWidgetRenderer";
export type { WorkflowPlayerWidgetRendererProps } from "./components/overlay/widgets/workflow-player/WorkflowPlayerWidgetRenderer";
export {
  workflowPlayerWidgetBaseDefinition,
  WORKFLOW_PLAYER_WIDGET_DEFAULT_SIZE,
} from "./components/overlay/widgets/workflow-player/workflow-player-widget-definition";
export {
  IMAGE_WIDGET_TYPE,
  VIDEO_WIDGET_TYPE,
  MEDIA_WIDGET_FITS,
  MEDIA_WIDGET_LIMITS,
  createDefaultImageWidgetConfig,
  createDefaultVideoWidgetConfig,
  normalizeImageWidgetConfig,
  normalizeVideoWidgetConfig,
  roundingRadiusPx,
  type ImageWidgetType,
  type VideoWidgetType,
  type MediaWidgetType,
  type MediaWidgetFit,
  type ImageWidgetItemConfig,
  type VideoWidgetItemConfig,
} from "./components/overlay/widgets/media/media-widget-config";
export { ImageWidgetRenderer, VideoWidgetRenderer } from "./components/overlay/widgets/media/MediaWidgetRenderer";
export type { MediaWidgetRendererProps } from "./components/overlay/widgets/media/MediaWidgetRenderer";
export {
  imageWidgetBaseDefinition,
  videoWidgetBaseDefinition,
  IMAGE_WIDGET_DEFAULT_SIZE,
  VIDEO_WIDGET_DEFAULT_SIZE,
} from "./components/overlay/widgets/media/media-widget-definition";
export {
  SHAPE_WIDGET_TYPE,
  SHAPE_WIDGET_SHAPES,
  SHAPE_WIDGET_FILL_TYPES,
  SHAPE_WIDGET_STROKE_TYPES,
  SHAPE_WIDGET_FRAME_STROKE_WIDTH,
  SHAPE_WIDGET_LIMITS,
  createDefaultShapeWidgetConfig,
  normalizeShapeWidgetConfig,
  shapeGradientLine,
  shapePolygonPoints,
  type ShapeWidgetType,
  type ShapeWidgetShape,
  type ShapeWidgetFillType,
  type ShapeWidgetStrokeType,
  type ShapeWidgetItemConfig,
} from "./components/overlay/widgets/shape/shape-widget-config";
export { ShapeWidgetRenderer } from "./components/overlay/widgets/shape/ShapeWidgetRenderer";
export type { ShapeWidgetRendererProps } from "./components/overlay/widgets/shape/ShapeWidgetRenderer";
export { shapeWidgetBaseDefinition, SHAPE_WIDGET_DEFAULT_SIZE } from "./components/overlay/widgets/shape/shape-widget-definition";
export {
  SLIDESHOW_WIDGET_TYPE,
  SLIDESHOW_WIDGET_TRANSITIONS,
  SLIDESHOW_WIDGET_LIMITS,
  SLIDESHOW_TRANSITION_MS,
  createDefaultSlideshowWidgetConfig,
  normalizeSlideshowWidgetConfig,
  nextSlideIndex,
  type SlideshowWidgetType,
  type SlideshowWidgetTransition,
  type SlideshowWidgetItemConfig,
} from "./components/overlay/widgets/slideshow/slideshow-widget-config";
export { SlideshowWidgetRenderer } from "./components/overlay/widgets/slideshow/SlideshowWidgetRenderer";
export type { SlideshowWidgetRendererProps } from "./components/overlay/widgets/slideshow/SlideshowWidgetRenderer";
export {
  slideshowWidgetBaseDefinition,
  SLIDESHOW_WIDGET_DEFAULT_SIZE,
} from "./components/overlay/widgets/slideshow/slideshow-widget-definition";
export {
  LABEL_WIDGET_TYPE,
  LABEL_WIDGET_LAYOUTS,
  LABEL_WIDGET_DIRECTIONS,
  LABEL_WIDGET_LIMITS,
  LABEL_WIDGET_ANIMATIONS,
  LABEL_WIDGET_ANIMATION_LABELS,
  LABEL_ANIMATE_PREVIEW_EVENT,
  type LabelAnimatePreviewDetail,
  type LabelWidgetAnimation,
  createDefaultLabelWidgetConfig,
  normalizeLabelWidgetConfig,
  effectiveLabelTemplate,
  applyLabelEventKinds,
  EVENT_LIST_LABEL_ID,
  LABEL_ENTRY_KIND_LABELS,
  type LabelWidgetType,
  type LabelWidgetItemConfig,
  type LabelWidgetLayout,
  type LabelWidgetDirection,
} from "./components/overlay/widgets/label/label-widget-config";
export { LabelWidgetRenderer } from "./components/overlay/widgets/label/LabelWidgetRenderer";
export type { LabelWidgetRendererProps } from "./components/overlay/widgets/label/LabelWidgetRenderer";
export { labelWidgetBaseDefinition, LABEL_WIDGET_DEFAULT_SIZE } from "./components/overlay/widgets/label/label-widget-definition";
export { LABELS_RESET_BROWSER_EVENT, type LabelsResetBrowserEventDetail } from "./components/overlay/widgets/label/use-stream-labels";
export {
  EMOTE_WIDGET_TYPE,
  EMOTE_ANIMATIONS,
  EMOTE_ANIMATION_LABELS,
  EMOTE_WIDGET_EVENTS,
  EMOTE_WIDGET_EVENT_LABELS,
  EMOTE_WIDGET_EMOTE_PROVIDERS,
  EMOTE_WIDGET_LIMITS,
  EMOTE_PREVIEW_EVENT,
  type EmotePreviewDetail,
  type EmoteAnimation,
  type EmoteWidgetEvent,
  type EmoteWidgetBurst,
  type EmoteWidgetType,
  type EmoteWidgetItemConfig,
  createDefaultEmoteWidgetConfig,
  normalizeEmoteWidgetConfig,
  normalizeEmoteCodes,
  normalizeEmotePicks,
  normalizeEmoteWidgetHiddenUsers,
  type EmotePick,
} from "./components/overlay/widgets/emote/emote-widget-config";
export { EmoteWidgetRenderer } from "./components/overlay/widgets/emote/EmoteWidgetRenderer";
export type { EmoteWidgetRendererProps } from "./components/overlay/widgets/emote/EmoteWidgetRenderer";
export { emoteWidgetBaseDefinition, EMOTE_WIDGET_DEFAULT_SIZE } from "./components/overlay/widgets/emote/emote-widget-definition";
export {
  COMBO_WIDGET_TYPE,
  COMBO_WIDGET_MODES,
  COMBO_WIDGET_COUNT_MODES,
  COMBO_WIDGET_PRESETS,
  COMBO_WIDGET_PRESET_LABELS,
  COMBO_WIDGET_LAYOUTS,
  COMBO_WIDGET_LIMITS,
  COMBO_WIDGET_TEXT_TOKENS,
  COMBO_PREVIEW_EVENT,
  type ComboPreviewDetail,
  type ComboWidgetMode,
  type ComboWidgetCountMode,
  type ComboWidgetPreset,
  type ComboWidgetLayout,
  type ComboWidgetType,
  type ComboWidgetItemConfig,
  createDefaultComboWidgetConfig,
  normalizeComboWidgetConfig,
  normalizeComboMilestones,
} from "./components/overlay/widgets/combo/combo-widget-config";
export { ComboWidgetRenderer } from "./components/overlay/widgets/combo/ComboWidgetRenderer";
export type { ComboWidgetRendererProps } from "./components/overlay/widgets/combo/ComboWidgetRenderer";
export { comboWidgetBaseDefinition, COMBO_WIDGET_DEFAULT_SIZE } from "./components/overlay/widgets/combo/combo-widget-definition";
export {
  HYPE_TRAIN_WIDGET_TYPE,
  HYPE_TRAIN_WIDGET_PRESETS,
  HYPE_TRAIN_WIDGET_PRESET_LABELS,
  HYPE_TRAIN_WIDGET_DIRECTIONS,
  HYPE_TRAIN_WIDGET_MOVEMENTS,
  HYPE_TRAIN_WIDGET_JOIN_EFFECTS,
  HYPE_TRAIN_WIDGET_JOIN_EFFECT_LABELS,
  HYPE_TRAIN_WIDGET_LIMITS,
  HYPE_TRAIN_PREVIEW_EVENT,
  type HypeTrainPreviewDetail,
  type HypeTrainWidgetPreset,
  type HypeTrainWidgetDirection,
  type HypeTrainWidgetMovement,
  type HypeTrainWidgetJoinEffect,
  type HypeTrainWidgetType,
  type HypeTrainWidgetItemConfig,
  createDefaultHypeTrainWidgetConfig,
  normalizeHypeTrainWidgetConfig,
  hypeTrainSpeed,
} from "./components/overlay/widgets/hype-train/hype-train-widget-config";
export { HypeTrainWidgetRenderer } from "./components/overlay/widgets/hype-train/HypeTrainWidgetRenderer";
export type { HypeTrainWidgetRendererProps } from "./components/overlay/widgets/hype-train/HypeTrainWidgetRenderer";
export { hypeTrainWidgetBaseDefinition, HYPE_TRAIN_WIDGET_DEFAULT_SIZE } from "./components/overlay/widgets/hype-train/hype-train-widget-definition";
export {
  CREDITS_WIDGET_TYPE,
  CREDITS_WIDGET_PRESETS,
  CREDITS_WIDGET_PRESET_LABELS,
  CREDITS_WIDGET_PRESET_SIZES,
  CREDITS_WIDGET_ARCADE_FONT,
  CREDITS_SCROLL_PRESETS,
  CREDITS_SECTION_IDS,
  CREDITS_SECTION_DEFAULT_LABELS,
  CREDITS_SECTION_NAMES,
  CREDITS_DEFAULT_SECTIONS,
  CREDITS_WIDGET_LIMITS,
  CREDITS_HERO_CATEGORIES,
  CREDITS_HERO_LABELS,
  CREDITS_HERO_THRESHOLD_UNITS,
  CREDITS_DEFAULT_HERO_THRESHOLDS,
  isCreditsHeroCategory,
  CREDITS_SOCIAL_PLATFORMS,
  CREDITS_SOCIAL_PLATFORM_LABELS,
  CREDITS_SOCIAL_BRAND_COLORS,
  CREDITS_SOCIAL_PLACEHOLDERS,
  CREDITS_SOCIALS_LAYOUTS,
  isCreditsSocialPlatform,
  normalizeCreditsSocials,
  createDefaultCreditsWidgetConfig,
  normalizeCreditsWidgetConfig,
  normalizeCreditsSections,
  creditsPresetChange,
  creditsSectionHasLabel,
  isCreditsScrollPreset,
  isCreditsSectionId,
  type CreditsWidgetType,
  type CreditsWidgetPreset,
  type CreditsSectionId,
  type CreditsSection,
  type CreditsWidgetItemConfig,
  type CreditsHeroCategory,
  type CreditsHeroThresholds,
  type CreditsSocial,
  type CreditsSocialPlatform,
  type CreditsSocialsLayout,
} from "./components/overlay/widgets/credits/credits-widget-config";
export {
  CREDITS_ROLL_BROWSER_EVENT,
  CREDITS_RESET_BROWSER_EVENT,
  streamChangedFromFrame,
  type CreditsRollBrowserEventDetail,
  type CreditsResetBrowserEventDetail,
  type CreditsWidgetFrame,
} from "./components/overlay/widgets/credits/credits-widget-state";
export {
  buildCreditsView,
  buildCreditsHybridView,
  formatCreditsDuration,
  formatCreditsNumber,
  type CreditsViewSection,
  type CreditsViewName,
  type CreditsHybridView,
} from "./components/overlay/widgets/credits/credits-view";
export { CreditsWidgetRenderer } from "./components/overlay/widgets/credits/CreditsWidgetRenderer";
export type { CreditsWidgetRendererProps } from "./components/overlay/widgets/credits/CreditsWidgetRenderer";
export { creditsWidgetBaseDefinition, CREDITS_WIDGET_DEFAULT_SIZE } from "./components/overlay/widgets/credits/credits-widget-definition";
export {
  resolveWidgetTemplate,
  buildWidgetSrcdoc,
  mergeFieldValues,
  ASSET_FIELD_TYPES,
  isAssetFieldType,
  GROUP_FIELD_TYPE,
  isGroupFieldDef,
  flattenFieldSchema,
  type WidgetFieldDef,
  type WidgetFieldSchema,
} from "./components/overlay/lib/resolve-widget-template";
export {
  WIDGET_SIMULATORS,
  WIDGET_SIMULATOR_IDS,
  type SimulatorDef,
  type SimulatorEmit,
} from "./components/overlay/lib/widget-simulators";
export {
  scanWidgetListeners,
  type WidgetListenerScan,
} from "./components/overlay/lib/detect-widget-listeners";
export {
  OverlaySceneCanvas,
  type OverlayWidgetProps,
  type OverlayWidgetRegistration,
} from "./components/overlay/OverlaySceneCanvas";
export {
  CustomWidgetIframe,
  type CustomWidgetIframeHandle,
  type CustomWidgetIframeProps,
  type WidgetLogEntry,
  type EditorWidgetState,
  type EditorStateWrite,
} from "./components/overlay/CustomWidgetIframe";
export {
  EditorAudioProvider,
  useEditorAudioMuted,
} from "./components/overlay/hooks/use-editor-audio";
export { OverlayWsUrlProvider, useOverlayWsUrl } from "./components/overlay/hooks/use-overlay-ws-url";
export {
  EditorPreviewValuesProvider,
  useEditorPreviewValues,
  type EditorPreviewValues,
  type EditorLabelValue,
  type EditorGoalValue,
} from "./components/overlay/hooks/use-editor-preview-values";
export { editableLabelParts } from "./components/overlay/widgets/label/label-editor-values";
export { LiveStatesProvider } from "./components/overlay/live/live-timers";
export { useLiveOverlay, type LiveOverlayLoad } from "./components/overlay/live/use-live-overlay";
