import { twitchShoutout } from "@repo/workflows/catalog/twitch";
import { defineHandler } from "../types";
import { twitchFailure } from "./errors";
import { stepText } from "./text";

export const shoutoutHandler = defineHandler(twitchShoutout, async ({ config, scope, ctx, services }) => {
  const userId = stepText(config.userId, scope, false, 50);
  if (!/^\d{1,20}$/.test(userId)) return { skip: "There was no channel to shout out." };
  if (userId === ctx.broadcasterId) return { skip: "You can't shout out your own channel." };
  // A test run doesn't spend the real shoutout cooldown.
  if (ctx.test) return { skip: "Shoutouts are skipped in a test run." };
  try {
    await services.twitch(ctx.broadcasterId).chat.sendShoutout(userId);
  } catch (error) {
    return twitchFailure(error, "Shoutout");
  }
  return { ok: true, message: "Gave a shoutout" };
});
