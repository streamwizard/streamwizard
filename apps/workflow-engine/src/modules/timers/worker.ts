import type { ConnectionOptions } from "bullmq";
import { QUEUES } from "@repo/workflows/queues";
import { createPostWorker } from "@/lib/post-worker";
import { type PostDeps, postTimer, TimerTurnSchema } from "./post";

/**
 * Twitch counts chat messages per account, and all channels hear the same
 * bot: 20 in 30 seconds where it isn't a mod. Timers can wait, so together
 * they take half of that, and an answer to a viewer never waits for them.
 */
const PACE = { max: 10, duration: 30_000 };

export const createTimersWorker = (deps: PostDeps, connection: ConnectionOptions) =>
  createPostWorker(
    {
      queue: QUEUES.timers,
      name: "timers",
      schema: TimerTurnSchema,
      post: (turn, lastAttempt) => postTimer(deps, turn, lastAttempt),
      about: ({ timerId, userId }) => ({ timerId, userId }),
      limiter: PACE,
    },
    connection,
  );
