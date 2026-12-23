import { twitchTimeout } from "@repo/workflows/catalog/twitch-channel";
import { defineHandler } from "../types";
import { helixStatus, twitchFailure } from "./errors";
import { botLeftAlone, stepText } from "./text";

export const timeoutHandler = defineHandler(twitchTimeout, async ({ config, scope, ctx, services }) => {
  const userId = stepText(config.userId, scope, false, 50);
  if (!/^\d{1,20}$/.test(userId)) return { skip: "There was nobody to time out." };
  if (userId === ctx.broadcasterId) return { skip: "You can't time yourself out." };
  const bot = botLeftAlone(userId);
  if (bot) return bot;
  const reason = config.reason ? stepText(config.reason, scope, false) : undefined;
  try {
    await services.twitch(ctx.broadcasterId).moderation.timeoutUser({ userId, durationSeconds: config.seconds, reason });
  } catch (error) {
    // 400: a mod, or already banned.
    if (helixStatus(error) === 400) return { skip: "Twitch didn't time them out: they may be a mod or already banned." };
    return twitchFailure(error, "Timeout");
  }
  return { ok: true, message: `Timed them out for ${config.seconds} seconds` };
});
