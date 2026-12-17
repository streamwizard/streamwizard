import { noopHandler } from "./flow/noop";
import { playClipHandler } from "./overlay/play-clip";
import { showMessageHandler } from "./overlay/show-message";
import { announcementHandler } from "./twitch/announcement";
import { markerHandler } from "./twitch/marker";
import { sendChatHandler } from "./twitch/send-chat";
import { shoutoutHandler } from "./twitch/shoutout";
import { webhookPostHandler } from "./discord/webhook-post";
import { channelInfoHandler } from "./twitch/channel-info";
import { runAdHandler, snoozeAdHandler } from "./twitch/ads";
import { createClipHandler } from "./twitch/clip";
import { endPollHandler, endPredictionHandler } from "./twitch/end-poll";
import { lookupViewerHandler } from "./twitch/lookup-viewer";
import { redemptionStatusHandler, rewardStateHandler, rewardUpdateHandler } from "./twitch/rewards";
import { chatModeHandler, deleteMessageHandler, shieldModeHandler, vipHandler, warnHandler } from "./twitch/moderation-actions";
import { cancelRaidHandler, startRaidHandler } from "./twitch/raid";
import { pollHandler } from "./twitch/poll";
import { predictionHandler } from "./twitch/prediction";
import { timeoutHandler } from "./twitch/timeout";
import type { BoundHandler } from "./types";

/**
 * Action handlers by step type. flow.condition, flow.wait and flow.end are
 * not here: the executor handles them itself (they decide where the run goes,
 * they don't do anything outside).
 */
const HANDLERS: readonly BoundHandler[] = [
  noopHandler,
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
  webhookPostHandler,
  playClipHandler,
  showMessageHandler,
];

const BY_TYPE = new Map(HANDLERS.map((h) => [h.type, h]));

/** Step types the executor runs without a handler. */
export const BUILT_IN_STEPS = ["flow.condition", "flow.wait", "flow.wait_for", "flow.end"] as const;

export function getHandler(type: string): BoundHandler | undefined {
  return BY_TYPE.get(type);
}

export function handlerTypes(): string[] {
  return [...BY_TYPE.keys()];
}
