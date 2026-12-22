import { twitchShoutout } from "@repo/workflows/catalog/twitch";
import { defineHandler, StepError } from "../types";
import { isCooldown, isNotAllowed, twitchFailure } from "./errors";
import { stepText } from "./text";

/** Twitch takes one shoutout every 2 minutes, and one an hour for the same channel. */
const COOLDOWN_MS = 2 * 60_000;
/** Enough for a few raids in a row; past that it's most likely the same channel within the hour. */
const MAX_TRIES = 3;

export const shoutoutHandler = defineHandler(twitchShoutout, async ({ config, scope, ctx, services }) => {
  const userId = stepText(config.userId, scope, false, 50);
  if (!/^\d{1,20}$/.test(userId)) return { skip: "There was no channel to shout out." };
  if (userId === ctx.broadcasterId) return { skip: "You can't shout out your own channel." };
  // A test run doesn't spend the real shoutout cooldown.
  if (ctx.test) return { skip: "Shoutouts are skipped in a test run." };
  try {
    await services.twitch(ctx.broadcasterId).chat.sendShoutout(userId);
  } catch (error) {
    if (isCooldown(error)) {
      if (ctx.tries >= MAX_TRIES) return { skip: "Twitch wouldn't take the shoutout yet: it allows one every 2 minutes, and the same channel once an hour." };
      return { retryAt: new Date(Date.now() + COOLDOWN_MS), reason: "Too soon for another shoutout. Trying again in 2 minutes." };
    }
    if (isNotAllowed(error)) throw new StepError("Twitch doesn't let you give that channel a shoutout.", false, { cause: error });
    return twitchFailure(error, "Shoutout");
  }
  return { ok: true, message: "Gave a shoutout" };
});
