import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import type { DiscordAnswerTo } from "@repo/workflows/command-answer";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { workflowIntake } from "./intake";
import type { WorkflowServer } from "./server";

/** Events a slow Redis hasn't taken yet. What comes on top is dropped. */
const MAX_WAITING = 500;

const waiting = new Set<Promise<boolean>>();
/** Work that may still hand something in: it is looking something up, or answering. */
const busy = new Set<Promise<void>>();

// Everything here goes wrong for every event at once.
const mayReport = createReportThrottle({ intervalMs: 60 * 60_000 });

export function reportWorkflowError(error: unknown, what: string, guildId?: string): void {
  if (mayReport(`${what} ${errorFingerprint(error)}`)) reportError(error, `discord-bot workflows: ${what}`, guildId ? { guildId } : undefined);
}

/** Puts an event in the engine's queue. False when it didn't get there, which is reported: then nothing starts. `answerTo`: for a workflow that can answer the command. */
export async function handIn(server: Pick<WorkflowServer, "userId">, event: NeutralEvent, answerTo?: DiscordAnswerTo): Promise<boolean> {
  if (!workflowIntake) return false;
  if (waiting.size >= MAX_WAITING) {
    reportWorkflowError(new Error(`The workflow engine's Redis is slow: ${MAX_WAITING} events are waiting for it`), "queue");
    return false;
  }
  const taken = workflowIntake.handIn(server.userId, event, answerTo);
  waiting.add(taken);
  try {
    return await taken;
  } finally {
    waiting.delete(taken);
  }
}

/** Whether a workflow still has to answer a command. After a yes the bot says something itself, and the workflow's answer comes under it. */
export const takeFirstAnswer = async (server: Pick<WorkflowServer, "userId">, eventId: string): Promise<boolean> =>
  (await workflowIntake?.takeFirstAnswer(server.userId, eventId)) ?? false;

/** Keeps the queue open until this is done, when the bot stops. */
export function keepOpenFor(work: Promise<void>): Promise<void> {
  busy.add(work);
  const done = () => void busy.delete(work);
  work.then(done, done);
  return work;
}

/** Something that happened, handled on its own: nobody waits for it, and an error in it stops nothing else. */
export function inBackground(what: string, guildId: string, work: () => Promise<void>): void {
  keepOpenFor(work()).catch((error: unknown) => reportWorkflowError(error, what, guildId));
}

/** Closes the queue once the last events are in it. With Redis away that can take for ever. */
export async function closeQueue(): Promise<void> {
  await Promise.allSettled([...busy, ...waiting]);
  // Closing a queue that has lost Redis fails, and there is nothing left to do about it.
  await workflowIntake?.close().catch(() => undefined);
}
