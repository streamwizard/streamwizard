import type { z } from "zod";
import type { TwitchApi } from "@repo/twitch-api";
import type { ActionDef } from "@repo/workflows/catalog/types";
import type { TemplateScope } from "@repo/workflows/variables/resolve";

/** What a handler may produce for later steps (see StepOutputsSchema). */
export type StepOutputValues = Record<string, string | number | boolean | null>;

export type StepResult =
  | { ok: true; message?: string; outputs?: StepOutputValues }
  /** Rate limit or cooldown: the step runs again at this time. */
  | { retryAt: Date; reason: string }
  /** Not done, and that's fine: the run continues. The reason is shown in the history. */
  | { skip: string };

export type StepContext = {
  userId: string;
  broadcasterId: string;
  runId: string;
  seq: number;
  /** `${runId}:${seq}`: the same on every retry of this step. */
  idempotencyKey: string;
  /** "Try it": chat output is tagged [test]. */
  test: boolean;
};

export type StepServices = {
  twitch(broadcasterId: string): TwitchApi;
  rememberSentMessage(messageId: string): Promise<void>;
};

export type StepInput<C> = {
  config: C;
  scope: TemplateScope;
  ctx: StepContext;
  services: StepServices;
};

export type StepHandler<C = unknown> = (input: StepInput<C>) => Promise<StepResult>;

/** A handler bound to its catalog entry, so its config type comes from the catalog's schema. */
export type BoundHandler = { type: string; run: StepHandler<unknown> };

export function defineHandler<C extends z.ZodType>(def: ActionDef<C>, run: StepHandler<z.infer<C>>): BoundHandler {
  return { type: def.type, run: run as StepHandler<unknown> };
}

/**
 * A failure with a message the streamer can read. `retryable` failures are
 * retried by BullMQ with backoff; the last attempt (and any non-retryable one)
 * fails the run with this message.
 */
export class StepError extends Error {
  constructor(
    readonly userMessage: string,
    readonly retryable: boolean,
    options?: { cause?: unknown },
  ) {
    super(userMessage, options);
    this.name = "StepError";
  }
}
