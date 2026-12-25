import { twitchChatMode, twitchClearChat, twitchDeleteMessage, twitchShieldMode, twitchVip, twitchWarn } from "@repo/workflows/catalog/twitch-moderation";
import type { ChatSettingsUpdate } from "@repo/twitch-api";
import { defineHandler, StepError } from "../types";
import { helixStatus, isNotAllowed, twitchFailure } from "./errors";
import { sendAgain, sendAtMostOnce } from "./once";
import { botLeftAlone, stepPersonId, stepText } from "./text";

/** The chat settings one mode change sends. */
export function chatModeSettings(config: { mode: string; state: "on" | "off"; slowSeconds: number; followMinutes: number; delaySeconds: "2" | "4" | "6" }): ChatSettingsUpdate {
  const on = config.state === "on";
  switch (config.mode) {
    case "slow":
      return { slow_mode: on, ...(on ? { slow_mode_wait_time: config.slowSeconds } : {}) };
    case "followers":
      return { follower_mode: on, ...(on ? { follower_mode_duration: config.followMinutes } : {}) };
    case "subscribers":
      return { subscriber_mode: on };
    case "emotes":
      return { emote_mode: on };
    case "delay":
      return { non_moderator_chat_delay: on, ...(on ? { non_moderator_chat_delay_duration: Number(config.delaySeconds) as 2 | 4 | 6 } : {}) };
    default:
      return { unique_chat_mode: on };
  }
}

export const chatModeHandler = defineHandler(twitchChatMode, async ({ config, ctx, services }) => {
  try {
    await services.twitch(ctx.broadcasterId).moderation.updateChatSettings(chatModeSettings(config));
  } catch (error) {
    return twitchFailure(error, "Chat mode change");
  }
  return { ok: true, message: "Changed the chat mode" };
});

export const shieldModeHandler = defineHandler(twitchShieldMode, async ({ config, ctx, services }) => {
  try {
    await services.twitch(ctx.broadcasterId).moderation.setShieldMode(config.state === "on");
  } catch (error) {
    return twitchFailure(error, "Shield mode");
  }
  return { ok: true, message: `Shield mode ${config.state}` };
});

export const deleteMessageHandler = defineHandler(twitchDeleteMessage, async ({ scope, ctx, services }) => {
  const event = scope.event as { messageId?: unknown; user?: { id?: unknown } } | null;
  const messageId = typeof event?.messageId === "string" ? event.messageId : "";
  if (!messageId) return { skip: "There was no chat message to delete: this only works with a chat trigger." };
  if (event?.user?.id === ctx.broadcasterId) return { skip: "Your own messages aren't deleted." };
  try {
    const { moderation } = services.twitch(ctx.broadcasterId);
    await sendAgain({ ctx, services }, () => moderation.deleteChatMessage(messageId), 404);
  } catch (error) {
    // 400: a mod's message, or one too old to delete. 404: already gone.
    const status = helixStatus(error);
    if (status === 400 || status === 404) return { skip: "Twitch couldn't delete that message (a mod's, too old or already gone)." };
    return twitchFailure(error, "Message delete");
  }
  return { ok: true, message: "Deleted the chat message" };
});

export const clearChatHandler = defineHandler(twitchClearChat, async ({ ctx, services }) => {
  try {
    await services.twitch(ctx.broadcasterId).moderation.clearChat();
  } catch (error) {
    return twitchFailure(error, "Chat clear");
  }
  return { ok: true, message: "Cleared chat" };
});

export const warnHandler = defineHandler(twitchWarn, async ({ config, scope, ctx, services }) => {
  const userId = stepPersonId(config.userId, scope);
  if (!userId) return { skip: "There was nobody to warn." };
  if (userId === ctx.broadcasterId) return { skip: "You can't warn yourself." };
  const bot = botLeftAlone(userId);
  if (bot) return bot;
  const reason = stepText(config.reason, scope, false, 500);
  try {
    await sendAtMostOnce({ ctx, services }, () => services.twitch(ctx.broadcasterId).moderation.warnUser({ userId, reason: reason || "Please follow the chat rules." }));
  } catch (error) {
    if (helixStatus(error) === 400) return { skip: "Twitch didn't warn them: they may be a mod, or can't be warned." };
    return twitchFailure(error, "Warning");
  }
  return { ok: true, message: "Warned them" };
});

export const vipHandler = defineHandler(twitchVip, async ({ config, scope, ctx, services }) => {
  const userId = stepPersonId(config.userId, scope);
  if (!userId) return { skip: "There was nobody to change." };
  if (userId === ctx.broadcasterId) return { skip: "You're the broadcaster, not a VIP." };
  const add = config.state === "add";
  try {
    const { moderation } = services.twitch(ctx.broadcasterId);
    await sendAgain({ ctx, services }, () => moderation.setVip(userId, add), 422);
  } catch (error) {
    const status = helixStatus(error);
    // 422: already a VIP or a mod (add), or not a VIP (remove). 409: the channel has no VIP spots left.
    if (status === 422) return { skip: add ? "They're already a VIP, or a mod (take mod away first)." : "They weren't a VIP." };
    if (status === 409) return { skip: "Your channel has no VIP spots left." };
    if (status === 400) return { skip: add ? "Twitch won't make them a VIP: they may be blocked or banned." : "Twitch didn't take VIP away from them." };
    if (status === 404) return { skip: "That Twitch account doesn't exist anymore." };
    if (status === 425) return { skip: "Your channel doesn't have VIPs yet. Twitch unlocks them later." };
    if (isNotAllowed(error) && !add) throw new StepError("Twitch doesn't let you take VIP away from them.", false, { cause: error });
    return twitchFailure(error, "VIP change");
  }
  return { ok: true, message: add ? "Made them a VIP" : "Took VIP away" };
});
