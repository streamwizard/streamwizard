import type { ValueSettings } from "@repo/workflows/definition/value-update";
import type { z } from "zod";
import type { OverlayLiveOp, OverlayLiveOpResult } from "@repo/schemas/overlay-live";
import type { WorkflowOverlayCommand } from "@repo/schemas/workflow-overlay";
import type { WorkflowPhoneCommand } from "@repo/schemas/workflow-phone";
import type { EditCommands } from "@repo/commands/edit";
import type { ObsCommand, ObsCommandResult } from "@repo/obs-command";
import type { Quote, QuoteValues } from "@repo/supabase/queries/quotes/quotes";
import type { Player } from "@repo/supabase/queries/commands/viewer-queue";
import type { TwitchApi } from "@repo/twitch-api";
import type { DiscordAnswerTo } from "@repo/workflows/command-answer";
import type { ActionDef } from "@repo/workflows/catalog/types";
import type { EdgeKind } from "@repo/workflows/definition/schema";
import type { eventAnswerTo } from "@repo/workflows/events/person";
import type { OutcomeNote } from "@repo/workflows/outcome-notes";
import type { StepOutputValue } from "@repo/workflows/step-outputs";
import type { TemplateScope } from "@repo/workflows/variables/resolve";
import type { DiscordServices } from "./discord/services";

/** What a handler may produce for later steps (see StepOutputsSchema). */
export type StepOutputValues = Record<string, StepOutputValue>;

export type StepResult =
  /** `way`: the way out it takes, for a step with its own ones (`branches` in the catalog). */
  | { ok: true; message?: string; outputs?: StepOutputValues; way?: EdgeKind }
  /** Rate limit or cooldown: the step runs again at this time. */
  | { retryAt: Date; reason: string }
  /** Not done, and that's fine: the run continues. The reason is shown in the history. */
  | { skip: string; note?: OutcomeNote };

export type StepContext = {
  userId: string;
  broadcasterId: string;
  workflowId: string;
  runId: string;
  /** The step itself: where its own values go in a scope (`FieldDef.ownValues`). */
  nodeId: string;
  seq: number;
  /** Times this step already ran in this run and was put off (`retryAt`): lets a handler give up after a few. */
  tries: number;
  /** The same on every try of this step, also after it was put off (`retryAt`). */
  idempotencyKey: string;
  /** "Try it": chat output is tagged [test]. */
  test: boolean;
  /** How deep in a chain of bots answering each other this run is (loop guard). */
  chainDepth: number;
  /** Who started the run in chat, when a chat message did (loop guard, per chatter). */
  chatterId: string | null;
  /** The viewer behind the event that started the run (`eventPerson`); null when there is none or they're anonymous. */
  person: { id: string; name: string } | null;
  /** The Discord server the event that started the run came from. It says where the step is about, never that it's the streamer's: discord/servers.ts decides that. */
  eventServerId: string | null;
  /** Where "Answer the command" says it, when a command started the run (`eventAnswerTo`). */
  answerTo: ReturnType<typeof eventAnswerTo>;
};

/** What happened to a command for an overlay or a phone. */
export type OverlayDelivery = "delivered" | "not_open" | "unavailable";

export type StepServices = {
  twitch(broadcasterId: string): TwitchApi;
  /** Loop guard: our own message can't trigger a workflow, and replies to it count one chain level deeper. `step` is the idempotency key of the step that sent it. */
  rememberSentMessage(messageId: string, broadcasterId: string, chainDepth: number, chatterId: string | null, step: string): Promise<void>;
  /** The id of a message with this text in the channel, from this account, that no other step sent, or null: it isn't there. */
  findSentChat(broadcasterId: string, senderId: string, text: string, step: string): Promise<string | null>;
  /** When a step first sent something that must not happen twice, by its idempotency key (steps/twitch/once, steps/discord/once). */
  lostAnswers: { get(key: string): Promise<number | null>; save(key: string, sentAt: number): Promise<void>; forget(key: string): Promise<void> };
  /** Posts through a Discord webhook (@repo/discord-api); throws its rate-limit and gone errors. */
  discordWebhook(webhook: { id: string; token: string }, message: { content: string; username?: string }): Promise<{ id: string }>;
  /** Answers a slash command. "first" takes the place of what the bot said at once, "more" comes under it. */
  discordAnswer: {
    /** Null when it is too late to answer, or the bot didn't say where to. */
    find(eventId: string): Promise<DiscordAnswerTo | null>;
    /** Whether this step (by its idempotency key) gives the first answer: true on each try of the step that was first. */
    isFirst(eventId: string, step: string): Promise<boolean>;
    send(to: DiscordAnswerTo, content: string, which: "first" | "more"): Promise<void>;
  };
  /** Our bot in the streamer's own Discord servers. Null when this engine has no bot token. */
  discord: DiscordServices | null;
  /** Runs requests on the streamer's own running Cloud OBS (@repo/obs-command); throws ObsNotRunningError when it isn't running. */
  obs(userId: string, commands: ObsCommand[]): Promise<ObsCommandResult[]>;
  overlay: {
    /** The overlay a visible Workflow player is in, or null when this user has no such player. */
    playerScene(userId: string, itemId: string): Promise<string | null>;
    /** "delivered" only when that overlay itself is open: another one, or the editor, doesn't play it. */
    send(userId: string, sceneId: string, command: WorkflowOverlayCommand): Promise<OverlayDelivery>;
    /** Changes an element that is on stream, for good: it also counts for an overlay that opens later. */
    change(userId: string, itemId: string, change: OverlayLiveOp, changeId: string): Promise<OverlayLiveOpResult["outcome"]>;
  };
  /** Every phone of the user that has the live view open or streams. "delivered": at least one got it; what it did with it isn't known here. */
  phone(userId: string, command: WorkflowPhoneCommand): Promise<OverlayDelivery>;
  state: StateServices;
  /** What somebody typed after `!cmd`, done to the streamer's own commands (@repo/commands). */
  editCommands: EditCommands;
  /** The streamer's quotes. `key` makes a quote land once when the step is retried. */
  quotes: {
    get(userId: string, number: number): Promise<Quote | null>;
    /** With `search` in its text, or any of them when it's empty. */
    random(userId: string, search: string): Promise<Quote | null>;
    add(userId: string, values: QuoteValues, key: string): Promise<Quote | "full">;
    remove(userId: string, number: number): Promise<boolean>;
  };
  /** Switches the streamer's timer with this name on or off. Its name as they wrote it, or null when there is none. */
  switchTimer(userId: string, name: string, on: boolean): Promise<string | null>;
  /** The streamer's viewer queue. */
  queue: {
    /** False when it was like that already. */
    setOpen(userId: string, open: boolean): Promise<boolean>;
    /** Takes the next ones and tells chat. `count`: without it, how many the streamer set. The same `key` gives the same people. */
    next(userId: string, count: number | undefined, key: string, chainDepth: number): Promise<Player[]>;
    /** How many there were. */
    empty(userId: string): Promise<number>;
    waiting(userId: string): Promise<number>;
  };
};

/** Why the database refused a state write: shown to the streamer, never retried. */
export type StateRefusal = "key_limit" | "viewer_limit" | "not_a_number" | "not_yes_no" | "no_definition" | "too_big";

export class StateRefusedError extends Error {
  constructor(readonly refusal: StateRefusal) {
    super(`State write refused: ${refusal}`);
    this.name = "StateRefusedError";
  }
}

/** A viewer value: `exists` is false when the viewer has none and reads the key's default. */
export type ViewerValue = { value: unknown; exists: boolean };

/**
 * Channel values (user_states) and viewer values (viewer_states), through
 * @repo/user-state so every write is pushed to open widgets. `opId` makes a
 * write land once when the step is retried. Throws StateRefusedError for a
 * write the database refuses.
 */
export type StateServices = {
  channel: {
    get(userId: string, key: string): Promise<unknown>;
    set(userId: string, key: string, value: unknown, opId: string): Promise<unknown>;
    increment(userId: string, key: string, delta: number, opId: string): Promise<unknown>;
    /** Yes becomes No and back. */
    toggle(userId: string, key: string, opId: string): Promise<unknown>;
    clear(userId: string, key: string, opId: string): Promise<void>;
    /** If it can go below 0, and the kind it keeps: a viewer typing 42 must not turn a text into a number, nor "hello" a number into text. */
    settings(userId: string, key: string): Promise<ValueSettings>;
  };
  viewer: {
    /** The key's type, default and if it can go below 0, or null when the streamer has no such viewer value. */
    definition(userId: string, key: string): Promise<{ valueType: "number" | "text" | "boolean"; defaultValue: unknown; allowNegative: boolean } | null>;
    get(userId: string, key: string, viewerId: string): Promise<ViewerValue>;
    set(userId: string, key: string, viewer: { id: string; name: string | null }, value: unknown, opId: string): Promise<ViewerValue>;
    increment(userId: string, key: string, viewer: { id: string; name: string | null }, delta: number, opId: string): Promise<ViewerValue>;
    toggle(userId: string, key: string, viewer: { id: string; name: string | null }, opId: string): Promise<ViewerValue>;
    clear(userId: string, key: string, viewerId: string, opId: string): Promise<void>;
    top(userId: string, key: string, limit: number): Promise<{ viewerId: string; viewerName: string | null; value: number }[]>;
  };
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
  /** A longer explanation the builder can open. */
  readonly note: OutcomeNote | undefined;

  constructor(
    readonly userMessage: string,
    readonly retryable: boolean,
    options?: { cause?: unknown; note?: OutcomeNote },
  ) {
    super(userMessage, options);
    this.note = options?.note;
    this.name = "StepError";
  }
}
