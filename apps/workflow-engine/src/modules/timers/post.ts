import type { claimTimerPost, noteOnTimer } from "@repo/supabase/queries/commands/chat-timers";
import { missingScopesForStep } from "@repo/workflows/catalog/scopes";
import { twitchAnnouncement, twitchSendChat } from "@repo/workflows/catalog/twitch";
import { cutText } from "@repo/workflows/lib/text";
import { templatePaths, type TemplateScope } from "@repo/workflows/variables/resolve";
import { stateKeysUsed } from "@repo/workflows/variables/state-paths";
import { readStateValues } from "@repo/workflows/variables/state-values";
import { z } from "zod";
import { timeSince } from "@/lib/duration";
import type { PostOutcome } from "@/lib/post-worker";
import { contextOutsideRun } from "@/modules/steps/outside-run";
import { announce } from "@/modules/steps/twitch/announcement";
import { twitchFailure } from "@/modules/steps/twitch/errors";
import { sayInChat } from "@/modules/steps/twitch/send-chat";
import { type StepContext, StepError, type StepResult, type StepServices } from "@/modules/steps/types";

/**
 * Says a timer's message. The turn is taken in the database before anything
 * goes out, and every try of a job is the same turn, so a message can get lost
 * but never comes twice.
 */

export const TimerTurnSchema = z.object({
  timerId: z.guid(),
  userId: z.guid(),
  broadcasterId: z.string().min(1).max(40),
  /** How many messages it said before this one. */
  posts: z.number().int().min(0),
  /** The minute it got its turn. */
  at: z.iso.datetime(),
});
export type TimerTurn = z.infer<typeof TimerTurnSchema>;

/** One job per turn: a tick that gives the same turn again adds nothing. */
export const timerJobId = ({ timerId, posts }: TimerTurn): string => `timer_${timerId}_${posts}`;

/** Later than this (the engine was away) the next tick decides again. */
const TOO_LATE_MS = 10 * 60_000;

const RECONNECT = "Twitch needs your OK. Reconnect Twitch, and it goes on by itself.";

export type PostDeps = {
  live(userId: string): Promise<{ startedAt: Date | null } | null>;
  claim(turn: { id: string; posts: number; at: string }): ReturnType<typeof claimTimerPost>;
  note(timerId: string, note: Parameters<typeof noteOnTimer>[2]): Promise<void>;
  grantedScopes(userId: string, fresh?: boolean): Promise<readonly string[] | null>;
  services: StepServices;
  now?: () => number;
};

type TimerOutcome = PostOutcome | { kind: "refused"; problem: string; unexpected?: unknown };

/** Twitch is only asked for the title and the game when the message says them. */
async function valuesFor(message: string, turn: TimerTurn, startedAt: Date | null, { services, now = Date.now }: PostDeps): Promise<TemplateScope> {
  const paths = templatePaths(message);
  const usesChannel = paths.includes("event.game") || paths.includes("event.title");
  const channel = usesChannel ? await services.twitch(turn.broadcasterId).channels.getChannelInformation(turn.broadcasterId) : undefined;
  return {
    event: { uptime: startedAt ? timeSince(startedAt, now()) : "", game: channel?.game_name ?? "", title: channel?.title ?? "" },
    ...(await readStateValues(services.state, turn.userId, null, stateKeysUsed(paths))),
  };
}

const contextOf = ({ timerId, userId, broadcasterId, posts }: TimerTurn): StepContext =>
  contextOutsideRun({ userId, broadcasterId, id: timerId, what: "timer", seq: posts, chainDepth: 0 });

export async function postTimer(deps: PostDeps, turn: TimerTurn, lastAttempt: boolean): Promise<TimerOutcome> {
  const now = deps.now ?? Date.now;
  if (now() - Date.parse(turn.at) > TOO_LATE_MS) return { kind: "not_now" };
  const stream = await deps.live(turn.userId);
  const timer = stream && (await deps.claim({ id: turn.timerId, posts: turn.posts, at: turn.at }));
  const message = timer?.messages[turn.posts % timer.messages.length];
  if (!stream || !timer || message === undefined) return { kind: "not_now" };

  const refused = async (problem: string, unexpected?: unknown): Promise<TimerOutcome> => {
    await deps.note(turn.timerId, { problem: cutText(problem, 500) });
    return { kind: "refused", problem, unexpected };
  };

  // They may have reconnected just now, so a missing one is looked up again.
  const { type } = timer.highlight ? twitchAnnouncement : twitchSendChat;
  const lacksScopes = async (fresh: boolean) => missingScopesForStep(type, await deps.grantedScopes(turn.userId, fresh)).length > 0;
  if ((await lacksScopes(false)) && (await lacksScopes(true))) return refused(RECONNECT);

  let result: StepResult;
  try {
    const input = { ctx: contextOf(turn), services: deps.services };
    const scope = await valuesFor(message, turn, stream.startedAt, deps).catch((error: unknown) => {
      throw new StepError("We couldn't look up the values in the message.", true, { cause: error });
    });
    result = await (timer.highlight ? announce({ ...input, scope }, { message, color: "primary" }) : sayInChat({ ...input, scope }, { message, sendAs: "bot" }));
    if ("retryAt" in result) throw new StepError("Twitch was too busy to take the message.", true);
  } catch (error) {
    const known = error instanceof StepError ? error : null;
    if ((known?.retryable ?? true) && !lastAttempt) throw error;
    if (known?.note === "reconnect_twitch") return refused(RECONNECT);
    return refused(known?.userMessage ?? "The message couldn't be sent.", known && !known.retryable ? undefined : error);
  }
  if ("skip" in result) return refused(result.skip);
  if (timer.problem !== null) await deps.note(turn.timerId, { problem: null });
  return { kind: "posted" };
}
