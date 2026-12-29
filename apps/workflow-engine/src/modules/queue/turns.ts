import type { listPlayers, QueueTurn, ViewerQueue } from "@repo/supabase/queries/commands/viewer-queue";
import { queueTurnEvent, turnTexts } from "@repo/workflows/events/queue";
import { type EventJob, eventJobId } from "@repo/workflows/queues";
import { z } from "zod";
import type { PostOutcome } from "@/lib/post-worker";
import { contextOutsideRun } from "@/modules/steps/outside-run";
import { sayInChat } from "@/modules/steps/twitch/send-chat";
import { StepError, type StepServices } from "@/modules/steps/types";

/**
 * Tells chat whose turn it is in a viewer queue, and starts the workflows that
 * wait for that. The next ones are taken by a step (`!next`) or by the button
 * on the Queue tab. Both only count the round up in the database; this finds
 * the rounds chat didn't hear about. One job per round, so it is said once.
 */

export const TurnJobSchema = z.object({
  userId: z.guid(),
  round: z.number().int().min(1),
  /** Of the workflow that took them: one that takes the next ones when it's somebody's turn would go on until nobody waits. */
  chainDepth: z.number().int().min(0).max(10),
});
export type TurnJob = z.infer<typeof TurnJobSchema>;

/** One that chat still didn't hear about by then is over. */
const TOO_LATE_MS = 5 * 60_000;

type TurnQueue = {
  /** Without a user: of everybody. */
  toTell(since: Date, userId?: string): Promise<QueueTurn[]>;
  add(job: TurnJob, jobId: string): Promise<void>;
};

/** Hands in the rounds chat didn't hear about yet: of one streamer right after it was taken, and of all every minute, for when that got lost. */
export async function queueTurns({ toTell, add }: TurnQueue, userId?: string, chainDepth = 0): Promise<void> {
  for (const turn of await toTell(new Date(Date.now() - TOO_LATE_MS), userId)) await add({ ...turn, chainDepth }, `queue_${turn.userId}_${turn.round}`);
}

export type TellDeps = {
  queue(userId: string): Promise<Pick<ViewerQueue, "round" | "turn_text">>;
  players(userId: string, round: number): ReturnType<typeof listPlayers>;
  waiting(userId: string): Promise<number>;
  /** The streamer's own Twitch channel. */
  channelId(userId: string): Promise<string | null>;
  queueEvent(job: EventJob, jobId: string): Promise<void>;
  told(turn: QueueTurn): Promise<void>;
  services: StepServices;
};

/** Names of twenty people fit in it, and the text around them. */
const NAMES_MAX = 400;

export async function tellTurn(deps: TellDeps, { userId, round, chainDepth }: TurnJob, lastAttempt: boolean): Promise<PostOutcome> {
  const [queue, found, waiting, broadcasterId] = await Promise.all([deps.queue(userId), deps.players(userId, round), deps.waiting(userId), deps.channelId(userId)]);
  // The next ones were taken already, or all of these left.
  if (queue.round !== round || found.length === 0 || broadcasterId === null) return { kind: "not_now" };
  const players = found.map(({ name, game_name }) => ({ name, gameName: game_name }));

  const event = queueTurnEvent({ userId, broadcasterId, round, at: new Date(), players, waiting });
  await deps.queueEvent({ event, userId, chainDepth, test: false }, eventJobId(event));
  if (queue.turn_text === "") {
    await deps.told({ userId, round });
    return { kind: "not_now" };
  }

  const { mentions, gameNames } = turnTexts(players, NAMES_MAX);
  const ctx = contextOutsideRun({ userId, broadcasterId, id: userId, what: "queue", seq: round, chainDepth });
  try {
    const result = await sayInChat(
      { ctx, services: deps.services, scope: { event: { names: mentions, gameNames, waiting } } },
      { message: queue.turn_text, sendAs: "bot", maxValueLength: NAMES_MAX },
    );
    if ("retryAt" in result) throw new StepError("Twitch was too busy to take the message.", true);
    await deps.told({ userId, round });
    return { kind: "skip" in result ? "refused" : "posted" };
  } catch (error) {
    const canRetry = !(error instanceof StepError) || error.retryable;
    if (canRetry && !lastAttempt) throw error;
    await deps.told({ userId, round });
    return { kind: "refused", unexpected: canRetry ? error : undefined };
  }
}
