import { BIO_MAX, CHAT_COLORS, twitchBio, twitchBlockUser, twitchChatColor, twitchWhisper, WHISPER_MAX } from "@repo/workflows/catalog/twitch-account";
import { STREAMWIZARD_BOT_USER_ID } from "@repo/twitch-api";
import { defineHandler, StepError } from "../types";
import { helixStatus, isCooldown, isLoginRefused, isNotAllowed, twitchFailure } from "./errors";
import { answerLost, MAYBE_DONE } from "./once";
import { stepPersonId, stepText } from "./text";

export const whisperHandler = defineHandler(twitchWhisper, async ({ config, scope, ctx, services }) => {
  const userId = stepPersonId(config.userId, scope);
  if (!userId) return { skip: "There was nobody to whisper." };
  if (userId === ctx.broadcasterId) return { skip: "You can't whisper yourself." };
  const message = stepText(config.message, scope, ctx.test, WHISPER_MAX);
  if (!message.trim()) return { skip: "The whisper was empty." };
  try {
    await services.twitch(ctx.broadcasterId).chat.sendWhisper(userId, message);
  } catch (error) {
    const status = helixStatus(error);
    // 401: no verified phone on the account, unless Twitch says it's the login itself.
    if (status === 401 && !isLoginRefused(error)) throw new StepError("Twitch needs a verified phone number on your account to whisper, or reconnect Twitch.", false, { cause: error });
    // 400: they don't take whispers from strangers, or are suspended. 404: no such user.
    if (status === 400 || status === 404) return { skip: "Twitch wouldn't deliver it: they may not take whispers from you." };
    if (isNotAllowed(error)) return { skip: "Twitch doesn't let your account send whispers right now." };
    // Mostly the 40-new-people-a-day cap, which a retry in a minute won't lift.
    if (isCooldown(error)) return { skip: "Twitch's whisper limit is reached (40 new people a day). Try again tomorrow." };
    if (answerLost(error)) return MAYBE_DONE;
    return twitchFailure(error, "Whisper");
  }
  return { ok: true, message: "Sent the whisper" };
});

/** Picks the color to set; "random" draws one of the named colors. */
export function pickChatColor(color: string, random: () => number = Math.random): string {
  if (color !== "random") return color;
  const named = CHAT_COLORS.filter((c) => c.value !== "random");
  return named[Math.floor(random() * named.length)]?.value ?? "blue";
}

export const chatColorHandler = defineHandler(twitchChatColor, async ({ config, ctx, services }) => {
  const color = pickChatColor(config.color);
  try {
    await services.twitch(ctx.broadcasterId).chat.setChatColor(color);
  } catch (error) {
    return twitchFailure(error, "Name color change");
  }
  return { ok: true, message: `Changed your name color to ${CHAT_COLORS.find((c) => c.value === color)?.label ?? color}` };
});

export const blockUserHandler = defineHandler(twitchBlockUser, async ({ config, scope, ctx, services }) => {
  const userId = stepPersonId(config.userId, scope);
  if (!userId) return { skip: "There was nobody to block." };
  if (userId === ctx.broadcasterId || userId === STREAMWIZARD_BOT_USER_ID) return { skip: "That account can't be blocked from here." };
  const users = services.twitch(ctx.broadcasterId).users;
  try {
    if (config.state === "block") await users.blockUser(userId, config.reason === "none" ? undefined : config.reason);
    else await users.unblockUser(userId);
  } catch (error) {
    return twitchFailure(error, config.state === "block" ? "Block" : "Unblock");
  }
  return { ok: true, message: config.state === "block" ? "Blocked them" : "Unblocked them" };
});

export const bioHandler = defineHandler(twitchBio, async ({ config, scope, ctx, services }) => {
  const bio = config.bio ? stepText(config.bio, scope, false, BIO_MAX).replace(/\s*\n\s*/g, " ") : "";
  // Only a bio the streamer left empty clears it, not a value that turned out empty.
  if (config.bio && !bio) return { skip: "The new bio was empty." };
  try {
    await services.twitch(ctx.broadcasterId).users.updateDescription(bio);
  } catch (error) {
    // 400: too long, or it failed Twitch's moderation.
    if (helixStatus(error) === 400) return { skip: "Twitch refused that bio." };
    return twitchFailure(error, "Bio change");
  }
  return { ok: true, message: bio ? "Changed your bio" : "Cleared your bio" };
});
