import { STREAMWIZARD_BOT_USER_ID } from "@repo/twitch-api";
import { type AudienceLookups, checkAudience } from "@repo/workflows/audience/check";
import type { Cooldown } from "@repo/workflows/audience/schema";
import { getStep, missingProduct } from "@repo/workflows/catalog/registry";
import { nextNodeId } from "@repo/workflows/definition/graph";
import type { RunCounts, SkippedRunReason } from "@/modules/counts/counts";
import type { CheckedDefinition } from "@/modules/definitions/checked";
import { type EventJob, eventJobId, MAX_CHAIN_DEPTH, type StepJob, stepJobId } from "@repo/workflows/queues";
import { POLL_LOOK_BACK_MS } from "@repo/workflows/events/discord";
import { eventActor, eventChatMessage } from "@repo/workflows/events/person";
import type { NeutralEvent } from "@repo/workflows/events/types";
import type { WorkflowRunMessage } from "@repo/workflows/messages";
import { storedEvent } from "@repo/workflows/run-detail";
import type { ActiveWorkflowTrigger } from "@repo/supabase/queries/workflows/triggers";
import type { Json } from "@repo/supabase";
import { type RunBudget, runBudget } from "@/modules/limits/rate";
import { commandCooldown, onlyWhileLive, triggerMatches, usageRules } from "./match";

/**
 * Turns one neutral event into runs: finds the streamer's switched-on
 * workflows that listen to it (or the one workflow a "Try it" names, on or
 * off), applies "who can use this", cooldowns, the loop guard and the
 * per-minute cap, writes each run's summary row and queues its first step.
 * Dependencies are injected so this is tested without Redis or Supabase.
 */

/** Older than this (the engine was down), an event is news to nobody. Longer than an event job's retries take. */
const MAX_EVENT_AGE_MS = 10 * 60_000;

/** The result of a poll is still news later: the bot hands in the ones that ended while it was away. */
const maxAgeOf = (event: NeutralEvent): number => MAX_EVENT_AGE_MS + (event.type === "discord.poll_ended" ? POLL_LOOK_BACK_MS : 0);

type RunRow = {
  id: string;
  workflowId: string;
  userId: string;
  version: number;
  triggerEvent: Json;
  isTest: boolean;
  chainDepth: number;
  finished?: { status: "skipped" | "succeeded" | "failed"; error: string | null };
};

type IntakeDeps = {
  isOwnMessage(messageId: string): Promise<boolean>;
  /** Chain depth of a chat message arriving now, given the depth it came with. */
  chainDepthFor(broadcasterId: string, chatterId: string, depth: number): Promise<number>;
  /** Moves on runs waiting for this event ("Wait for something"). Real events only. */
  resumeWaits(job: EventJob): Promise<number>;
  /** True for the first history line per workflow and reason each minute (runs that never start). */
  claimSkipLine(workflowId: string, reason: string): Promise<boolean>;
  triggers(userId: string, eventType: string): Promise<ActiveWorkflowTrigger[]>;
  /** One workflow's trigger for a test run, switched on or not. Null when it isn't this user's or has none. */
  testTrigger(userId: string, workflowId: string): Promise<ActiveWorkflowTrigger | null>;
  /** The revision, validated against the owner's plan (definitions/checked), or null when it's gone. */
  definition(workflowId: string, version: number, userId: string): Promise<CheckedDefinition | null>;
  audienceLookups(broadcasterId: string): AudienceLookups;
  /** False while the cooldown runs, except for the event that started it (a retry). `ofWhat` is what the cooldown belongs to: a workflow, or one command of it. */
  passCooldown(ofWhat: string, chatterId: string | null, cooldown: Cooldown, eventId: string): Promise<boolean>;
  /** Whether the user has a paid product now ("cloud_obs"). */
  hasProduct(userId: string, product: string): Promise<boolean>;
  /** Whether a Twitch channel is live now. */
  isLive(broadcasterId: string): Promise<boolean>;
  maxRunsPerMinute(userId: string): Promise<number>;
  /** Counts the run toward the per-minute cap of its budget, once per run. */
  allowRun(userId: string, budget: RunBudget, maxPerMinute: number, runId: string): Promise<boolean>;
  /** Writes the run row; false when it already exists (a duplicate event). */
  startRun(run: RunRow): Promise<boolean>;
  /** Whether a run is still running with no step in its history yet. */
  hasNoSteps(runId: string): Promise<boolean>;
  enqueue(job: StepJob, opts: { jobId: string; delayMs: number }): Promise<void>;
  /** Tells the builder about a run ("Try it"). Best effort: must not throw. */
  notify(userId: string, message: WorkflowRunMessage): void;
  /** Product analytics: runs that didn't start, and ones without a step. */
  counts: Pick<RunCounts, "ran" | "skipped">;
  now?(): number;
  /** Deterministic run id: uuidv5 of the workflow and the event's job id. */
  runId(workflowId: string, eventJobId: string): string;
};

export type IntakeResult = {
  started: string[];
  skipped: { workflowId: string; reason: string }[];
  /** Set when the whole event was dropped before matching. */
  ignored?: "own_message";
};

const AUDIENCE_MESSAGE = "Skipped: we couldn't check whether this person may use it.";
const GONE_MESSAGE = "This version of the workflow is gone. Reload the page and try again.";
const CHECK_MESSAGE = "Skipped: we couldn't check whether this may run now.";
const lateMessage = (event: NeutralEvent): string => {
  const minutes = maxAgeOf(event) / 60_000;
  return `Skipped: this happened more than ${minutes < 60 ? `${minutes} minutes` : `${Math.floor(minutes / 60)} hours`} before we could handle it.`;
};
const LOOP_MESSAGE = "Skipped: this looked like a loop between chat bots.";

/** Who started too many runs in one minute, per budget. */
const TOO_MANY: Record<RunBudget, (max: number) => string> = {
  chat: (max) => `Skipped: chat started more than ${max} runs in one minute.`,
  discord: (max) => `Skipped: your Discord server started more than ${max} runs in one minute.`,
  buttons: (max) => `Skipped: you pressed buttons more than ${max} times in one minute.`,
  events: (max) => `Skipped: more than ${max} runs started in one minute.`,
};

/** A message our bot sent: said in chat, or held by AutoMod before it got there. */
function isBotMessage(event: NeutralEvent): boolean {
  const chatterId = event.type === "stream.automod_hold" ? event.data.user.id : eventChatMessage(event)?.chatterId;
  return chatterId === STREAMWIZARD_BOT_USER_ID;
}

export function createIntake(deps: IntakeDeps) {
  const now = deps.now ?? Date.now;

  /**
   * A run that doesn't start: one history line a minute per workflow and
   * reason. The builder waits for a "Try it", so it always hears why.
   */
  async function refuse(run: RunRow, reason: string, error: string, status: "skipped" | "failed" = "skipped"): Promise<void> {
    if (await deps.claimSkipLine(run.workflowId, reason)) await deps.startRun({ ...run, finished: { status, error } });
    if (run.isTest) deps.notify(run.userId, { kind: "finished", runId: run.id, workflowId: run.workflowId, test: true, status: "failed", error });
  }

  async function candidates(job: EventJob): Promise<ActiveWorkflowTrigger[]> {
    if (job.test) {
      if (!job.workflowId) return [];
      const trigger = await deps.testTrigger(job.userId, job.workflowId);
      return trigger ? [trigger] : [];
    }
    const all = await deps.triggers(job.userId, job.event.type);
    return job.workflowId ? all.filter((t) => t.workflow_id === job.workflowId) : all;
  }

  /** "Who can use this?" in chat, and the cooldown of chat, a command or a button. */
  async function mayUse({ event }: EventJob, trigger: ActiveWorkflowTrigger): Promise<boolean> {
    const actorId = eventActor(event)?.id ?? null;
    const used = commandCooldown(event, now());
    // Two commands can start one workflow, each with its own cooldown.
    if (used) return deps.passCooldown(`${trigger.workflow_id}:${used.commandId}`, actorId, used.cooldown, eventJobId(event));
    const rules = usageRules(trigger, event);
    if (!rules) return true;
    if (rules.who && event.type === "stream.chat_message") {
      const decision = await checkAudience(rules.who, event, deps.audienceLookups(event.broadcasterId));
      if (!decision.allowed) return false;
    }
    return deps.passCooldown(trigger.workflow_id, actorId, rules.cooldown, eventJobId(event));
  }

  /** What the trigger needs besides the event itself: its paid product, being live, and who may use it how often. Not checked for a test run. */
  async function allowedNow(job: EventJob, trigger: ActiveWorkflowTrigger): Promise<boolean> {
    if (job.test) return true;
    const step = getStep(trigger.trigger_type);
    const product = step && missingProduct(step, []);
    if (product && !(await deps.hasProduct(job.userId, product))) return false;
    if (onlyWhileLive(trigger, job.event) && !(await deps.isLive(job.event.broadcasterId))) return false;
    return mayUse(job, trigger);
  }

  /**
   * Throws when "who can use this" couldn't be checked, so the event is tried
   * again. The other workflows still start; on a retry their run already
   * exists. On the last attempt the history says why nothing ran. `retry`: this
   * event was handled before, so a run of it may be there without its first step.
   */
  async function handle(job: EventJob, lastAttempt = false, retry = false): Promise<IntakeResult> {
    const result: IntakeResult = { started: [], skipped: [] };
    const { event } = job;

    // Our own chat message must not start a workflow (that's how loops begin).
    // The bot's are known by who sent them: its message can get here before
    // the step that sent it has stored the id. The broadcaster also types, so
    // only the messages a step sent as them count as ours.
    const message = eventChatMessage(event);
    if (isBotMessage(event) || (message && (await deps.isOwnMessage(message.id)))) {
      return { ...result, ignored: "own_message" };
    }

    // Runs waiting for this event go on first; they don't need a trigger to listen to it.
    await deps.resumeWaits(job);

    // A test run ("Try it", replay) runs the workflow it names on a sample or
    // stored event, whatever the trigger's own filters say about that event.
    const found = await candidates(job);
    const triggers = job.test ? found : found.filter((t) => triggerMatches(t, event));
    if (triggers.length === 0) return result;

    const depth =
      message && !job.test
        ? Math.min(10, await deps.chainDepthFor(event.broadcasterId, message.chatterId, job.chainDepth))
        : job.chainDepth;
    const maxPerMinute = await deps.maxRunsPerMinute(job.userId);
    const budget = runBudget(event);
    const eventId = eventJobId(event);

    const late = now() - Date.parse(event.occurredAt) > maxAgeOf(event);

    let checkFailure: { error: unknown } | null = null;
    const missed: { trigger: ActiveWorkflowTrigger; reason: SkippedRunReason }[] = [];
    const counted = (trigger: ActiveWorkflowTrigger) => ({ userId: job.userId, workflowId: trigger.workflow_id, trigger: trigger.trigger_type, test: job.test });

    for (const trigger of triggers) {
      const run: RunRow = {
        id: deps.runId(trigger.workflow_id, eventId),
        workflowId: trigger.workflow_id,
        userId: job.userId,
        version: trigger.version,
        triggerEvent: storedEvent(event) as unknown as Json,
        isTest: job.test,
        chainDepth: depth,
      };
      if (late) {
        await refuse(run, "too_late", lateMessage(event));
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "too_late" });
        missed.push({ trigger, reason: "too_late" });
        continue;
      }
      let allowed: boolean;
      try {
        // A run that was written may start: it was allowed then, and refusing it now would leave it on "running".
        allowed = (retry && (await deps.hasNoSteps(run.id))) || (await allowedNow(job, trigger));
      } catch (error) {
        checkFailure ??= { error };
        missed.push({ trigger, reason: "check_failed" });
        if (lastAttempt) await refuse(run, "audience_unknown", event.type === "stream.chat_message" ? AUDIENCE_MESSAGE : CHECK_MESSAGE);
        continue;
      }
      if (!allowed) {
        // A viewer who may not use a command, a command on cooldown or a
        // camera test before the stream is normal: no history line for it.
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "not_allowed" });
        continue;
      }
      const checked = await deps.definition(trigger.workflow_id, trigger.version, job.userId);
      const definition = checked?.ok ? checked.definition : null;
      const triggerNode = definition?.nodes.find((n) => getStep(n.type)?.kind === "trigger");

      if (!checked || (checked.ok && !triggerNode)) {
        if (run.isTest) await refuse(run, "definition_missing", GONE_MESSAGE, "failed");
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "definition_missing" });
        continue;
      }

      if (depth > MAX_CHAIN_DEPTH) {
        await refuse(run, "chain_too_deep", LOOP_MESSAGE);
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "chain_too_deep" });
        missed.push({ trigger, reason: "chain_too_deep" });
        continue;
      }
      if (!(await deps.allowRun(job.userId, budget, maxPerMinute, run.id))) {
        await refuse(run, "rate_limited", TOO_MANY[budget](maxPerMinute));
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "rate_limited" });
        missed.push({ trigger, reason: "rate_limited" });
        continue;
      }

      // A revision the validator refuses never runs; the history says why (one line a minute).
      if (!checked.ok || !definition || !triggerNode) {
        const problem = checked.ok ? "This workflow has no trigger." : checked.problem;
        await refuse(run, "definition_invalid", problem, "failed");
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "definition_invalid" });
        missed.push({ trigger, reason: "definition_invalid" });
        continue;
      }
      const first = nextNodeId(definition, triggerNode.id, "next");
      const created = await deps.startRun(first === null ? { ...run, finished: { status: "succeeded", error: null } } : run);
      // The row exists already: a duplicate event, or a retry after queueing the
      // first step failed. A run that has done nothing yet gets its first step
      // queued (again); if that job is still there, waiting or busy, its fixed
      // id makes BullMQ drop this one. A run that moved on is left alone.
      if (!created && (first === null || !(await deps.hasNoSteps(run.id)))) {
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "duplicate" });
        continue;
      }
      if (first === null) {
        deps.counts.ran(counted(trigger), "succeeded");
      } else {
        await deps.enqueue(
          {
            runId: run.id,
            workflowId: run.workflowId,
            userId: run.userId,
            version: run.version,
            trigger: trigger.trigger_type,
            nodeId: first,
            seq: 1,
            stepsTaken: 0,
            tries: 0,
            chainDepth: depth,
            test: job.test,
            event,
            outputs: {},
          },
          { jobId: stepJobId(run.id, 1), delayMs: 0 },
        );
      }
      result.started.push(run.id);
    }
    // An event that is tried again comes past here again, and counts then.
    if (!checkFailure || lastAttempt) for (const { trigger, reason } of missed) deps.counts.skipped(counted(trigger), reason);
    if (checkFailure) throw checkFailure.error;
    return result;
  }

  return { handle };
}

export type Intake = ReturnType<typeof createIntake>;
