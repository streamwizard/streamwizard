import { POLL_LIMITS, twitchPoll } from "@repo/workflows/catalog/twitch-channel";
import { defineHandler, StepError } from "../types";
import { helixStatus, twitchFailure } from "./errors";
import { stepText } from "./text";

export const pollHandler = defineHandler(twitchPoll, async ({ config, scope, ctx, services }) => {
  const title = stepText(config.title, scope, false, POLL_LIMITS.title);
  if (!title) return { skip: "The poll question was empty." };
  let poll: Awaited<ReturnType<ReturnType<typeof services.twitch>["polls"]["createPoll"]>>;
  try {
    poll = await services.twitch(ctx.broadcasterId).polls.createPoll({ title, choices: config.choices, durationSeconds: config.seconds });
  } catch (error) {
    if (helixStatus(error) === 403) throw new StepError("Twitch didn't allow the poll.", false, { cause: error, note: "twitch_affiliate" });
    return twitchFailure(error, "Poll");
  }
  return { ok: true, message: `Started the poll "${title}"`, outputs: { pollId: poll.id } };
});
