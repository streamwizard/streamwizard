import { twitchTimeout } from "@repo/workflows/catalog/twitch-channel";
import { defineHandler } from "../types";
import { twitchFailure } from "./errors";
import { stepText } from "./text";

export const timeoutHandler = defineHandler(twitchTimeout, async ({ config, scope, ctx, services }) => {
  const userId = stepText(config.userId, scope, false, 50);
  if (!/^\d{1,20}$/.test(userId)) return { skip: "There was nobody to time out." };
  if (userId === ctx.broadcasterId) return { skip: "You can't time yourself out." };
  const reason = config.reason ? stepText(config.reason, scope, false) : undefined;
  try {
    await services.twitch(ctx.broadcasterId).moderation.timeoutUser({ userId, durationSeconds: config.seconds, reason });
  } catch (error) {
    return twitchFailure(error, "Timeout");
  }
  return { ok: true, message: `Timed them out for ${config.seconds} seconds` };
});
