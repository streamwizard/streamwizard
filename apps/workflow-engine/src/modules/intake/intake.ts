import { STREAMWIZARD_BOT_USER_ID } from "@repo/twitch-api";
import { type AudienceLookups, checkAudience } from "@repo/workflows/audience/check";
import type { Cooldown } from "@repo/workflows/audience/schema";
import { getStep, missingProduct } from "@repo/workflows/catalog/registry";
import { nextNodeId } from "@repo/workflows/definition/graph";
import type { CheckedDefinition } from "@/modules/definitions/checked";
import { type EventJob, eventJobId, MAX_CHAIN_DEPTH, type StepJob, stepJobId } from "@repo/workflows/queues";
import type { ActiveWorkflowTrigger } from "@repo/supabase/queries/workflows/triggers";
import type { Json } from "@repo/supabase";
import { chatRules, onlyWhileLive, triggerMatches } from "./match";

/**
 * Turns one neutral event into runs: finds the streamer's switched-on
 * workflows that listen to it (or the one workflow a "Try it" names, on or
 * off), applies "who can use this", cooldowns, the loop guard and the
 * per-minute cap, writes each run's summary row and queues its first step.
 * Dependencies are injected so this is tested without Redis or Supabase.
 */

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
  /** False while the cooldown runs, except for the event that started it (a retry). */
  passCooldown(workflowId: string, chatterId: string | null, cooldown: Cooldown, eventId: string): Promise<boolean>;
  /** Whether the user has a paid product now ("cloud_obs"). */
  hasProduct(userId: string, product: string): Promise<boolean>;
  /** Whether a Twitch channel is live now. */
  isLive(broadcasterId: string): Promise<boolean>;
  maxRunsPerMinute(userId: string): Promise<number>;
  /** Counts the run toward the per-minute cap, once per run. */
  allowRun(userId: string, maxPerMinute: number, runId: string): Promise<boolean>;
  /** Writes the run row; false when it already exists (a duplicate event). */
  startRun(run: RunRow): Promise<boolean>;
  /** Whether a run is still running with no step in its history yet. */
  hasNoSteps(runId: string): Promise<boolean>;
  enqueue(job: StepJob, opts: { jobId: string; delayMs: number }): Promise<void>;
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
const CHECK_MESSAGE = "Skipped: we couldn't check whether this may run now.";
const LOOP_MESSAGE = "Skipped: this looked like a loop between chat bots.";

export function createIntake(deps: IntakeDeps) {
  async function candidates(job: EventJob): Promise<ActiveWorkflowTrigger[]> {
    if (job.test) {
      if (!job.workflowId) return [];
      const trigger = await deps.testTrigger(job.userId, job.workflowId);
      return trigger ? [trigger] : [];
    }
    const all = await deps.triggers(job.userId, job.event.type);
    return job.workflowId ? all.filter((t) => t.workflow_id === job.workflowId) : all;
  }

  /** "Who can use this?" and the cooldown. */
  async function chatAllowed(job: EventJob, trigger: ActiveWorkflowTrigger): Promise<boolean> {
    const { event } = job;
    if (event.type !== "stream.chat_message") return true;
    const rules = chatRules(trigger, event);
    if (!rules) return true;
    const decision = await checkAudience(rules.who, event, deps.audienceLookups(event.broadcasterId));
    if (!decision.allowed) return false;
    return deps.passCooldown(trigger.workflow_id, event.data.user.id, rules.cooldown, eventJobId(event));
  }

  /** What the trigger needs besides the event itself: its paid product, being live, and the chat rules. Not checked for a test run. */
  async function allowedNow(job: EventJob, trigger: ActiveWorkflowTrigger): Promise<boolean> {
    if (job.test) return true;
    const step = getStep(trigger.trigger_type);
    const product = step && missingProduct(step, []);
    if (product && !(await deps.hasProduct(job.userId, product))) return false;
    if (onlyWhileLive(trigger, job.event) && !(await deps.isLive(job.event.broadcasterId))) return false;
    return chatAllowed(job, trigger);
  }

  /**
   * Throws when "who can use this" couldn't be checked, so the event is tried
   * again. The other workflows still start; on a retry their run already
   * exists. On the last attempt the history says why nothing ran.
   */
  async function handle(job: EventJob, lastAttempt = false): Promise<IntakeResult> {
    const result: IntakeResult = { started: [], skipped: [] };
    const { event } = job;

    // Our own chat message must not start a workflow (that's how loops begin).
    // The bot's are known by who sent them: its message can get here before
    // the step that sent it has stored the id. The broadcaster also types, so
    // only the messages a step sent as them count as ours.
    if (event.type === "stream.chat_message" && (event.data.user.id === STREAMWIZARD_BOT_USER_ID || (await deps.isOwnMessage(event.data.messageId)))) {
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
      event.type === "stream.chat_message" && !job.test
        ? Math.min(10, await deps.chainDepthFor(event.broadcasterId, event.data.user.id, job.chainDepth))
        : job.chainDepth;
    const maxPerMinute = await deps.maxRunsPerMinute(job.userId);
    const eventId = eventJobId(event);

    let checkFailure: { error: unknown } | null = null;

    for (const trigger of triggers) {
      const run: RunRow = {
        id: deps.runId(trigger.workflow_id, eventId),
        workflowId: trigger.workflow_id,
        userId: job.userId,
        version: trigger.version,
        triggerEvent: event as unknown as Json,
        isTest: job.test,
        chainDepth: depth,
      };
      let allowed: boolean;
      try {
        allowed = await allowedNow(job, trigger);
      } catch (error) {
        checkFailure ??= { error };
        if (lastAttempt && (await deps.claimSkipLine(trigger.workflow_id, "audience_unknown"))) {
          await deps.startRun({ ...run, finished: { status: "skipped", error: event.type === "stream.chat_message" ? AUDIENCE_MESSAGE : CHECK_MESSAGE } });
        }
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
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "definition_missing" });
        continue;
      }

      if (depth > MAX_CHAIN_DEPTH) {
        if (await deps.claimSkipLine(trigger.workflow_id, "chain_too_deep")) {
          await deps.startRun({ ...run, finished: { status: "skipped", error: LOOP_MESSAGE } });
        }
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "chain_too_deep" });
        continue;
      }
      if (!(await deps.allowRun(job.userId, maxPerMinute, run.id))) {
        if (await deps.claimSkipLine(trigger.workflow_id, "rate_limited")) {
          await deps.startRun({
            ...run,
            finished: { status: "skipped", error: `Skipped: more than ${maxPerMinute} runs started in one minute.` },
          });
        }
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "rate_limited" });
        continue;
      }

      // A revision the validator refuses never runs; the history says why (one line a minute).
      if (!checked.ok || !definition || !triggerNode) {
        const problem = checked.ok ? "This workflow has no trigger." : checked.problem;
        if (await deps.claimSkipLine(trigger.workflow_id, "definition_invalid")) {
          await deps.startRun({ ...run, finished: { status: "failed", error: problem } });
        }
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "definition_invalid" });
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
      if (first !== null) {
        await deps.enqueue(
          {
            runId: run.id,
            workflowId: run.workflowId,
            userId: run.userId,
            version: run.version,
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
    if (checkFailure) throw checkFailure.error;
    return result;
  }

  return { handle };
}

export type Intake = ReturnType<typeof createIntake>;
