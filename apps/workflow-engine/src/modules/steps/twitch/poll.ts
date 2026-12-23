import { POLL_LIMITS, twitchPoll } from "@repo/workflows/catalog/twitch-channel";
import { defineHandler, StepError } from "../types";
import { helixStatus, twitchFailure } from "./errors";
import { isTheOneSent, sendOnce } from "./once";
import { stepText } from "./text";

export const pollHandler = defineHandler(twitchPoll, async ({ config, scope, ctx, services }) => {
  const title = stepText(config.title, scope, false, POLL_LIMITS.title);
  if (!title) return { skip: "The poll question was empty." };
  const polls = services.twitch(ctx.broadcasterId).polls;
  let poll: Awaited<ReturnType<typeof polls.createPoll>>;
  try {
    poll = await sendOnce(
      { ctx, services },
      {
        find: async (sentAt) => {
          const latest = await polls.getLatestPoll();
          return latest && isTheOneSent(latest, latest.started_at, title, sentAt) ? latest : null;
        },
        send: () => polls.createPoll({ title, choices: config.choices, durationSeconds: config.seconds }),
      },
    );
  } catch (error) {
    if (helixStatus(error) === 403) throw new StepError("Twitch didn't allow the poll.", false, { cause: error, note: "twitch_affiliate" });
    if (helixStatus(error) === 400) return { skip: "Twitch didn't start the poll: another one is probably still running." };
    return twitchFailure(error, "Poll");
  }
  return { ok: true, message: `Started the poll "${title}"`, outputs: { pollId: poll.id } };
});
