import { commandAnswerHandler } from "./command/answer";
import { commandAddHandler, commandEditHandler, commandRemoveHandler } from "./command/edit";
import { noopHandler } from "./flow/noop";
import { playClipHandler } from "./overlay/play-clip";
import { controlTimerHandler, setTextHandler, setVisibilityHandler } from "./overlay/change-element";
import { playSoundHandler, playVideoHandler } from "./overlay/play-media";
import { showMessageHandler } from "./overlay/show-message";
import { announcementHandler } from "./twitch/announcement";
import { setSourceHandler, switchSceneHandler } from "./obs/cloud-obs";
import { markerHandler } from "./twitch/marker";
import { sendChatHandler } from "./twitch/send-chat";
import { shoutoutHandler } from "./twitch/shoutout";
import { createEventHandler } from "./discord/events";
import { createForumPostHandler } from "./discord/forum";
import { lookupMemberHandler, lookupTwitchHandler } from "./discord/lookups";
import { createPollHandler, endPollHandler as endDiscordPollHandler } from "./discord/polls";
import { deleteDiscordMessageHandler, editMessageHandler, pinMessageHandler, sendMessageHandler } from "./discord/messages";
import { giveRoleHandler, removeRoleHandler } from "./discord/roles";
import { createThreadHandler } from "./discord/threads";
import { webhookPostHandler } from "./discord/webhook-post";
import { channelInfoHandler } from "./twitch/channel-info";
import { runAdHandler, snoozeAdHandler } from "./twitch/ads";
import { clipFromVodHandler, createClipHandler } from "./twitch/clip";
import { endPollHandler, endPredictionHandler } from "./twitch/end-poll";
import { lookupViewerByNameHandler, lookupViewerHandler } from "./twitch/lookup-viewer";
import { banHandler, moderatorHandler, resolveUnbanRequestHandler, suspiciousHandler } from "./twitch/bans";
import { autoModLevelHandler, autoModMessageHandler, blockedTermHandler } from "./twitch/automod";
import { bioHandler, blockUserHandler, chatColorHandler, whisperHandler } from "./twitch/account";
import { cancelScheduledHandler, scheduleStreamHandler, vacationHandler } from "./twitch/schedule";
import { charityNowHandler, goalNowHandler, hypeTrainNowHandler, latestFollowerHandler, randomChatterHandler, streamNowHandler, topCheererHandler } from "./twitch/lookups";
import { redemptionStatusHandler, rewardCreateHandler, rewardDeleteHandler, rewardStateHandler, rewardUpdateHandler } from "./twitch/rewards";
import { chatModeHandler, clearChatHandler, deleteMessageHandler, shieldModeHandler, vipHandler, warnHandler } from "./twitch/moderation-actions";
import { cancelRaidHandler, startRaidHandler } from "./twitch/raid";
import { pollHandler } from "./twitch/poll";
import { predictionHandler } from "./twitch/prediction";
import { timeoutHandler } from "./twitch/timeout";
import { channelGetHandler, channelRemoveHandler, channelUpdateHandler } from "./state/channel";
import { viewerGetHandler, viewerRemoveHandler, viewerTopHandler, viewerUpdateHandler } from "./state/viewer";
import { timerSwitchHandler } from "./timer/timer";
import { queueEmptyHandler, queueNextHandler, queueOpenHandler } from "./queue/queue";
import { quoteGetHandler, quoteRemoveHandler, quoteSaveHandler } from "./quote/quote";
import {
  phoneAlertHandler,
  phoneCameraHandler,
  phoneCoverHandler,
  phoneFlashlightHandler,
  phoneMicrophoneHandler,
  phoneSayHandler,
  phoneSecondCameraHandler,
  phoneShowMessageHandler,
  phoneZoomHandler,
} from "./phone/phone";
import type { BoundHandler } from "./types";

/**
 * Action handlers by step type. flow.condition, flow.wait and flow.end are
 * not here: the executor handles them itself (they decide where the run goes,
 * they don't do anything outside).
 */
const HANDLERS: readonly BoundHandler[] = [
  noopHandler,
  channelUpdateHandler,
  channelRemoveHandler,
  channelGetHandler,
  viewerUpdateHandler,
  viewerRemoveHandler,
  viewerGetHandler,
  viewerTopHandler,
  sendChatHandler,
  announcementHandler,
  shoutoutHandler,
  markerHandler,
  pollHandler,
  predictionHandler,
  timeoutHandler,
  channelInfoHandler,
  createClipHandler,
  startRaidHandler,
  cancelRaidHandler,
  lookupViewerHandler,
  commandAnswerHandler,
  commandAddHandler,
  commandEditHandler,
  commandRemoveHandler,
  quoteGetHandler,
  quoteSaveHandler,
  quoteRemoveHandler,
  timerSwitchHandler,
  queueOpenHandler,
  queueNextHandler,
  queueEmptyHandler,
  chatModeHandler,
  shieldModeHandler,
  deleteMessageHandler,
  warnHandler,
  vipHandler,
  runAdHandler,
  snoozeAdHandler,
  endPollHandler,
  endPredictionHandler,
  rewardStateHandler,
  rewardUpdateHandler,
  redemptionStatusHandler,
  rewardCreateHandler,
  rewardDeleteHandler,
  clearChatHandler,
  clipFromVodHandler,
  lookupViewerByNameHandler,
  banHandler,
  moderatorHandler,
  suspiciousHandler,
  resolveUnbanRequestHandler,
  autoModLevelHandler,
  autoModMessageHandler,
  blockedTermHandler,
  whisperHandler,
  chatColorHandler,
  blockUserHandler,
  bioHandler,
  scheduleStreamHandler,
  cancelScheduledHandler,
  vacationHandler,
  randomChatterHandler,
  streamNowHandler,
  hypeTrainNowHandler,
  goalNowHandler,
  topCheererHandler,
  latestFollowerHandler,
  charityNowHandler,
  webhookPostHandler,
  sendMessageHandler,
  editMessageHandler,
  deleteDiscordMessageHandler,
  pinMessageHandler,
  createThreadHandler,
  createForumPostHandler,
  createEventHandler,
  createPollHandler,
  endDiscordPollHandler,
  giveRoleHandler,
  removeRoleHandler,
  lookupMemberHandler,
  lookupTwitchHandler,
  playClipHandler,
  showMessageHandler,
  playSoundHandler,
  playVideoHandler,
  setVisibilityHandler,
  setTextHandler,
  controlTimerHandler,
  switchSceneHandler,
  setSourceHandler,
  phoneShowMessageHandler,
  phoneSayHandler,
  phoneAlertHandler,
  phoneFlashlightHandler,
  phoneCameraHandler,
  phoneZoomHandler,
  phoneMicrophoneHandler,
  phoneCoverHandler,
  phoneSecondCameraHandler,
];

const BY_TYPE = new Map(HANDLERS.map((h) => [h.type, h]));

/** Step types the executor runs without a handler. */
export const BUILT_IN_STEPS = ["flow.condition", "flow.wait", "flow.wait_for", "flow.end", "phone.snapshot"] as const;

export function getHandler(type: string): BoundHandler | undefined {
  return BY_TYPE.get(type);
}

export function handlerTypes(): string[] {
  return [...BY_TYPE.keys()];
}
