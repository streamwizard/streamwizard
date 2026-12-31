import { getStep, productsFor } from "@repo/workflows/catalog/registry";
import { outputsOf, STEP_PRODUCTS, type StepDef } from "@repo/workflows/catalog/types";
import { missingScopesForStep } from "@repo/workflows/catalog/scopes";
import { evaluateCondition, type Condition } from "@repo/workflows/conditions/evaluate";
import { choosePath, type WorkflowPath } from "@repo/workflows/conditions/paths";
import { pickRandomPath, type RandomPath, seededFraction } from "@repo/workflows/conditions/random-split";
import { globalScope, type TemplateScope } from "@repo/workflows/variables/resolve";
import { stateKeysUsed } from "@repo/workflows/variables/state-paths";
import { readStateValues } from "@repo/workflows/variables/state-values";
import { variablesUsed } from "@repo/workflows/definition/validate";
import { testChanges } from "@repo/workflows/definition/value-update";
import { eventValues } from "@repo/workflows/events/member-values";
import { eventAnswerTo, eventChatMessage, eventPerson } from "@repo/workflows/events/person";
import type { Json } from "@repo/supabase";
import { branchesOf, END_STEP, findNode, nextNodeId, workedWay } from "@repo/workflows/definition/graph";
import type { CheckedDefinition } from "@/modules/definitions/checked";
import { type EdgeKind, isEdgeKind, pathEdgeKind, type WorkflowNode } from "@repo/workflows/definition/schema";
import { workflowTimeZone } from "@repo/workflows/definition/time-zone";
import { neededFromFailed } from "@repo/workflows/definition/usage";
import { asTested } from "@/modules/state/tested";
import { cutText } from "@repo/workflows/lib/text";
import { RUN_TEXT_MAX, type WorkflowRunMessage } from "@repo/workflows/messages";
import { MAX_RUN_JOBS, stepJobId, type StepJob, type StepOutputs } from "@repo/workflows/queues";
import { PHOTO_EVENT, type WaitSettings } from "@repo/workflows/waits/waits";
import type { ViewerAccount } from "@repo/supabase/queries/discord/servers/viewers";
import type { WorkflowRunInfo } from "@repo/supabase/queries/workflows/workflows";
import type { WorkflowRunStatus, WorkflowStepOutcome } from "@repo/supabase/queries/workflows/runs";
import type { BoundHandler, StateServices, StepOutputValues, StepResult, StepServices } from "@/modules/steps/types";
import { StepError } from "@/modules/steps/types";
import { noPhotoText, notDelivered, photoCommand, photoWaitSeconds } from "@/modules/steps/phone/photo";
import type { RunCounts } from "@/modules/counts/counts";
import { type FindLinkedViewer, findWaitMatch } from "@/modules/waits/match";
import type { StepResults } from "./step-results";
import type { OutcomeNote } from "@repo/workflows/outcome-notes";
import { type StepRunDetail, stepRunDetail } from "@repo/workflows/run-detail";

/**
 * Runs one step of one run. Each step is its own queue job: the executor
 * loads the pinned revision, does the step, writes its log line, then either
 * queues the next step (with a delay for a wait or a reschedule) or ends the
 * run. Everything outside is injected, so the flow is tested without Redis,
 * Supabase or Twitch.
 */

/** How a run that started can end. Runs that never start are the intake's. */
type RunEnd = Exclude<WorkflowRunStatus, "running" | "skipped">;

export type ExecutorDeps = {
  workflow(workflowId: string): Promise<WorkflowRunInfo | null>;
  /** The revision, validated against the owner's plan (definitions/checked), or null when it's gone. */
  definition(workflowId: string, version: number, userId: string): Promise<CheckedDefinition | null>;
  handler(type: string): BoundHandler | undefined;
  /** The owner's plan step cap, also the cap on steps one run may take. */
  maxSteps(userId: string): Promise<number>;
  /** "Wait for something": keep the waiting job, save a wait, claim it on timeout (modules/waits). */
  waits: {
    idFor(runId: string, seq: number): string;
    create(wait: { id: string; runId: string; userId: string; nodeId: string; topic: string; match: Json; expiresAt: string }): Promise<void>;
    keepJob(waitId: string, job: StepJob, seconds: number): Promise<void>;
    /** True when the run goes down "Time ran out"; also on a retry of the timeout job that got it. */
    claimTimeout(waitId: string): Promise<boolean>;
    /** Who an account belongs to on the other platform, for "the same person". */
    linkedViewer(userId: string, account: ViewerAccount): ReturnType<FindLinkedViewer>;
  };
  /** What a step's handler did, kept so a retried job doesn't run it twice (runs/step-results). */
  stepResults: StepResults;
  logStep(line: {
    runId: string;
    seq: number;
    nodeId: string;
    stepType: string;
    outcome: WorkflowStepOutcome;
    message: string | null;
    /** The values it gave later steps and its explanation code (`@repo/workflows/run-detail`). */
    detail: StepRunDetail | null;
  }): Promise<void>;
  finishRun(runId: string, status: RunEnd, error: string | null): Promise<void>;
  enqueue(job: StepJob, opts: { jobId: string; delayMs: number }): Promise<void>;
  /** The scopes on the owner's Twitch token (null: recorded before scopes were tracked). */
  grantedScopes(userId: string, fresh?: boolean): Promise<readonly string[] | null>;
  /** Whether the owner's plan has a paid product a step needs ("cloud_obs"). */
  hasProduct(userId: string, product: string): Promise<boolean>;
  /** Live progress for the builder ("Try it") and history. Best effort: must not throw. */
  notify(userId: string, message: WorkflowRunMessage): void;
  /** Product analytics: how runs and steps ended. */
  counts: RunCounts;
  services: StepServices;
  /** The public address of a file in the media library, or null where this environment has none. */
  mediaUrl(key: string): string | null;
  now?: () => number;
};

/** `unexpected`: an error nobody expected (not a StepError the streamer can act on). The worker reports it. */
export type StepOutcome = { unexpected?: unknown } & (
  | { kind: "next"; nodeId: string; delayMs: number }
  /** A "Wait for" step parked the run, or found the wait already taken: nothing more for this job. */
  | { kind: "waiting" }
  | {
      kind: "finished";
      status: RunEnd;
      error: string | null;
    }
);

/**
 * What a step that gave nothing (skipped, or a wait that timed out) leaves for
 * later steps: every value it declares, empty. Their fallback applies then,
 * while a value no step declares still fails the step that uses it.
 */
function withEmptyOutputs(outputs: StepOutputs, node: WorkflowNode, step: StepDef): StepOutputs {
  const declared = step.kind === "action" ? outputsOf(step, node.config) : [];
  return declared.length === 0 ? outputs : { ...outputs, [node.id]: Object.fromEntries(declared.map((output) => [output.key, null])) };
}

/** In the history of a step that has a way out for when it doesn't work. */
const WENT_OTHER_WAY = "The workflow went the other way.";

function delayUntil(at: Date, now: number): number {
  return Math.max(0, at.getTime() - now);
}

/**
 * How often a step itself is tried (about half a minute). The queue keeps
 * trying for longer, for when our own database or Redis is away.
 */
const HANDLER_ATTEMPTS = 4;
/** How often a step may be put off (a rate limit, a cooldown) before it's skipped. */
const MAX_PUT_OFFS = 3;
/** Longer than this and what the step does comes too late to make sense. */
const MAX_PUT_OFF_MS = 5 * 60_000;

/** A step that keeps being put off is skipped, so it doesn't act long after its moment and the run goes on. */
function orGiveUp(result: StepResult, tries: number, now: number): StepResult {
  if (!("retryAt" in result)) return result;
  if (tries >= MAX_PUT_OFFS) return { skip: `${result.reason} We gave up after ${tries + 1} tries.` };
  if (delayUntil(result.retryAt, now) > MAX_PUT_OFF_MS) return { skip: `${result.reason} That takes too long, so we skipped it.` };
  return result;
}

/** A line as the history can store it: names and typed text can make it too long or hold half an emoji, and a refused line would stop the run. */
function historyText(text: string | null): string | null {
  return text === null ? text : cutText(text, RUN_TEXT_MAX).replace(/\p{Surrogate}/gu, "\ufffd");
}

/** The step's scope: the event, earlier outputs, and the channel and viewer values its settings use. */
async function withStateValues(
  node: { config: Record<string, unknown> },
  step: StepDef,
  job: StepJob,
  scope: TemplateScope,
  state: StateServices,
): Promise<TemplateScope> {
  const used = stateKeysUsed(variablesUsed(step, node.config).map(({ path }) => path));
  if (used.channel.length === 0 && used.viewer.length === 0) return scope;
  return { ...scope, ...(await readStateValues(state, job.userId, eventPerson(job.event)?.id ?? null, used)) };
}

export function createExecutor(deps: ExecutorDeps) {
  const now = deps.now ?? Date.now;

  async function closeRun(job: StepJob, status: RunEnd, fullError: string | null): Promise<void> {
    const error = historyText(fullError);
    await deps.finishRun(job.runId, status, error);
    deps.notify(job.userId, { kind: "finished", runId: job.runId, workflowId: job.workflowId, test: job.test, status, error });
  }

  async function finish(job: StepJob, status: RunEnd, error: string | null): Promise<StepOutcome> {
    await closeRun(job, status, error);
    return { kind: "finished", status, error };
  }

  async function advance(job: StepJob, nextId: string | null, outputs: StepOutputs, delayMs = 0): Promise<StepOutcome> {
    if (nextId === null) return finish(job, "succeeded", null);
    const seq = job.seq + 1;
    const { resume: _done, ...rest } = job;
    await deps.enqueue({ ...rest, nodeId: nextId, seq, stepsTaken: job.stepsTaken + 1, tries: 0, outputs }, { jobId: stepJobId(job.runId, seq), delayMs });
    return { kind: "next", nodeId: nextId, delayMs };
  }

  type Decision = { branch: EdgeKind; message: string };

  /** Decides once: a retry goes the same way, also when it went by a saved value, the random number or the time. */
  async function decide(job: StepJob, choose: () => Decision): Promise<Decision> {
    const kept = await deps.stepResults.get(job.runId, job.seq);
    if (kept && "ok" in kept && isEdgeKind(kept.outputs?.branch)) return { branch: kept.outputs.branch, message: kept.message ?? "" };
    const { branch, message } = choose();
    await deps.stepResults.save(job.runId, job.seq, { ok: true, message, outputs: { branch } });
    return { branch, message };
  }

  /**
   * Runs one job and counts it once that worked, so a retry doesn't count
   * twice. A step that is put off, or still waits, counts when it is done.
   */
  async function run(job: StepJob, lastAttempt: boolean, attempt = 1): Promise<StepOutcome> {
    const logged: { type: string; outcome: WorkflowStepOutcome }[] = [];
    const outcome = await runStep(job, lastAttempt, attempt, (type, result) => logged.push({ type, outcome: result }));
    if (outcome.kind === "waiting") return outcome;
    for (const step of logged) {
      if (step.type !== END_STEP && step.outcome !== "rescheduled") deps.counts.step(job, step.type, step.outcome);
    }
    if (outcome.kind === "finished") deps.counts.ran(job, outcome.status);
    return outcome;
  }

  /**
   * Runs the step in `job`. `lastAttempt` says whether BullMQ will retry if
   * this throws: on the last attempt the step counts as failed instead. A step's
   * own failure does that sooner (HANDLER_ATTEMPTS).
   */
  async function runStep(
    job: StepJob,
    lastAttempt: boolean,
    attempt: number,
    onLogged: (stepType: string, outcome: WorkflowStepOutcome) => void,
  ): Promise<StepOutcome> {
    const workflow = await deps.workflow(job.workflowId);
    if (!workflow) return finish(job, "cancelled", "This workflow was deleted.");
    if (!workflow.enabled && !job.test) return finish(job, "cancelled", "This workflow was switched off.");

    const checked = await deps.definition(job.workflowId, job.version, job.userId);
    if (checked && !checked.ok) return finish(job, "failed", checked.problem);
    const definition = checked?.definition;
    const node = definition ? findNode(definition, job.nodeId) : undefined;
    const step = node ? getStep(node.type) : undefined;
    if (!definition || !node || !step) return finish(job, "failed", "This workflow changed while it was running.");

    if (job.seq >= MAX_RUN_JOBS) {
      return finish(job, "failed", "This run took too many steps and was stopped.");
    }
    // End doesn't count toward the plan's step budget, and neither does running a step again.
    if (node.type !== END_STEP && job.stepsTaken >= (await deps.maxSteps(job.userId))) {
      return finish(job, "failed", "This run took more steps than your plan allows.");
    }

    const log = async (outcome: WorkflowStepOutcome, fullMessage: string | null, note?: OutcomeNote, outputs?: StepOutputValues) => {
      const message = historyText(fullMessage);
      const detail = stepRunDetail(outputs, note);
      await deps.logStep({ runId: job.runId, seq: job.seq, nodeId: node.id, stepType: node.type, outcome, message, detail });
      onLogged(node.type, outcome);
      deps.notify(job.userId, {
        kind: "step",
        runId: job.runId,
        workflowId: job.workflowId,
        test: job.test,
        seq: job.seq,
        nodeId: node.id,
        outcome,
        message,
        ...(note ? { note } : {}),
      });
    };
    const timeZone = workflowTimeZone(definition);
    const eventScope: TemplateScope = { event: eventValues(job.event), steps: job.outputs, timeZone };

    const otherWay = branchesOf(node).some((branch) => branch.kind === "failed");
    /** On without this one's values, the other way when it has one: the steps that need them are skipped. */
    const advanceWithout = () =>
      advance({ ...job, failed: [...(job.failed ?? []), node.id] }, nextNodeId(definition, node.id, otherWay ? "failed" : "next"), withEmptyOutputs(job.outputs, node, step));

    /** The step didn't do its work, and that's fine: the run goes on, the other way when it has one. */
    const skip = async (message: string, note?: OutcomeNote): Promise<StepOutcome> => {
      await log("skipped", otherWay ? `${message} ${WENT_OTHER_WAY}` : message, note);
      return otherWay ? advanceWithout() : advance(job, nextNodeId(definition, node.id, "next"), withEmptyOutputs(job.outputs, node, step));
    };

    /** The step failed: the run stops there, or goes on or another way when the streamer picked that. */
    const fail = async (message: string, { note, unexpected }: { note?: OutcomeNote; unexpected?: unknown } = {}): Promise<StepOutcome> => {
      const goesOn = otherWay || node.ifFails === "go_on";
      const what = otherWay ? ` ${WENT_OTHER_WAY}` : goesOn ? " The workflow went on." : "";
      await log("failed", `${message}${what}`, note);
      const outcome = goesOn
        ? await advanceWithout()
        : await finish(job, "failed", message);
      return unexpected === undefined ? outcome : { ...outcome, unexpected };
    };

    // A test writes nothing, so its steps read what the earlier ones would have saved.
    const services: StepServices = job.test
      ? { ...deps.services, state: asTested(deps.services.state, testChanges(definition, node.id, eventScope, eventPerson(job.event)?.id ?? null)) }
      : deps.services;
    // Channel and viewer values the step uses ({{ state.deaths }}), read now so every check and text sees the latest.
    let scope: TemplateScope;
    try {
      scope = await withStateValues(node, step, job, eventScope, services.state);
    } catch (error) {
      if (!lastAttempt) throw error;
      return fail("Your saved values couldn't be read.", { unexpected: error });
    }

    const config = step.config.safeParse(node.config);
    if (!config.success) return fail(`"${step.label}" has a setting that isn't valid anymore.`);

    if (node.type === "flow.end") {
      await log("ok", "Ended");
      return finish(job, "succeeded", null);
    }
    if (node.type === "flow.condition") {
      const { branch, message } = await decide(job, () => {
        const yes = evaluateCondition((config.data as { when: Condition }).when, { ...scope, ...globalScope({ timeZone }) });
        return yes ? { branch: "yes", message: "Condition met: Yes" } : { branch: "no", message: "Condition not met: No" };
      });
      await log("ok", message);
      return advance(job, nextNodeId(definition, node.id, branch), job.outputs);
    }
    if (node.type === "flow.choose_path") {
      const { branch, message } = await decide(job, () => {
        const path = choosePath((config.data as { paths: WorkflowPath[] }).paths, { ...scope, ...globalScope({ timeZone }) });
        return { branch: path.kind, message: `Took path: ${path.label}` };
      });
      await log("ok", message);
      return advance(job, nextNodeId(definition, node.id, branch), job.outputs);
    }
    if (node.type === "flow.random_split") {
      // Seeded by run and step, so a retry of this job takes the same path.
      const path = pickRandomPath((config.data as { paths: RandomPath[] }).paths, seededFraction(`${job.runId}:${job.seq}`));
      await log("ok", `Took path: ${path.label} (at random)`);
      return advance(job, nextNodeId(definition, node.id, path.kind), job.outputs);
    }
    // The plan is checked on save too, but it can end after that.
    const noProduct = async (): Promise<string | null> => {
      for (const product of productsFor(step, config.data as Record<string, unknown>)) {
        if (!(await deps.hasProduct(job.userId, product))) return `This step comes with ${STEP_PRODUCTS[product]}, which isn't ${product === "discord_bot" ? "on your account" : "in your plan"} right now.`;
      }
      return null;
    };
    if (node.type === "flow.wait_for") {
      const waitFor = config.data as WaitSettings & { seconds: number };
      if (job.resume?.outcome === "happened") {
        const values = job.resume.values ?? {};
        await log("ok", `It happened${values.name ? `: ${values.name}` : ""}`, undefined, values);
        return advance(job, nextNodeId(definition, node.id, "yes"), { ...job.outputs, [node.id]: values });
      }
      if (job.resume?.outcome === "timeout") {
        // The event got here first and already moved the run on.
        if (!(await deps.waits.claimTimeout(job.resume.waitId))) return { kind: "waiting" };
        await log("ok", "Time ran out");
        return advance(job, nextNodeId(definition, node.id, "no"), withEmptyOutputs(job.outputs, node, step));
      }
      // It can't happen to this run, so there's nothing to wait for.
      const goOnWithout = async (reason: string) => {
        await log("skipped", reason);
        return advance(job, nextNodeId(definition, node.id, "no"), withEmptyOutputs(job.outputs, node, step));
      };
      const lacking = await noProduct();
      if (lacking) return goOnWithout(lacking);
      const match = await findWaitMatch(waitFor, { startedBy: job.event, definition, outputs: job.outputs }, (account) => deps.waits.linkedViewer(job.userId, account));
      if ("never" in match) return goOnWithout(match.never);
      // Logged as the wait starts: the dashboard shows it as waiting until the next step logs.
      // Before the wait is saved, so a run that ends because this keeps failing has nothing that moves it on.
      await log("ok", `${waitFor.seconds} s`);
      // Start waiting. The wait id is the run and step, so a retried job saves the same wait.
      const waitId = deps.waits.idFor(job.runId, job.seq);
      // The job first: an event may end the wait as soon as its row is there.
      await deps.waits.keepJob(waitId, job, waitFor.seconds);
      await deps.waits.create({
        id: waitId,
        runId: job.runId,
        userId: job.userId,
        nodeId: node.id,
        topic: waitFor.event,
        match,
        expiresAt: new Date(now() + waitFor.seconds * 1000).toISOString(),
      });
      const seq = job.seq + 1;
      await deps.enqueue({ ...job, seq, resume: { waitId, outcome: "timeout" } }, { jobId: stepJobId(job.runId, seq), delayMs: waitFor.seconds * 1000 });
      return { kind: "waiting" };
    }
    if (node.type === "phone.snapshot") {
      const settings = config.data as Parameters<typeof photoCommand>[1];
      const values = job.resume?.values ?? {};
      if (job.resume) {
        // The photo got here first and already moved the run on.
        if (job.resume.outcome === "timeout" && !(await deps.waits.claimTimeout(job.resume.waitId))) return { kind: "waiting" };
        const url = values.key ? deps.mediaUrl(values.key) : null;
        if (url) {
          await log("ok", "Photo taken", undefined, { url });
          return advance(job, nextNodeId(definition, node.id, pathEdgeKind("done")), { ...job.outputs, [node.id]: { url } });
        }
        await log("skipped", noPhotoText(values.key ? "failed" : values.problem));
        return advance(job, nextNodeId(definition, node.id, pathEdgeKind("missing")), withEmptyOutputs(job.outputs, node, step));
      }
      const seconds = photoWaitSeconds(settings);
      await log("ok", "Asked your phone");
      // The wait before the phone hears of it: the photo may be there sooner than this job is done.
      const waitId = deps.waits.idFor(job.runId, job.seq);
      await deps.waits.keepJob(waitId, job, seconds);
      await deps.waits.create({
        id: waitId,
        runId: job.runId,
        userId: job.userId,
        nodeId: node.id,
        topic: PHOTO_EVENT,
        match: { photoId: waitId },
        expiresAt: new Date(now() + seconds * 1000).toISOString(),
      });
      // Sent again when this job is retried: the id is the same, so the phone takes one photo.
      const problem = notDelivered(await deps.services.phone(job.userId, photoCommand(waitId, settings)));
      const seq = job.seq + 1;
      // No phone got it: nothing to wait for, so the time is up at once.
      await deps.enqueue(
        { ...job, seq, resume: { waitId, outcome: "timeout", ...(problem ? { values: { problem } } : {}) } },
        { jobId: stepJobId(job.runId, seq), delayMs: problem ? 0 : seconds * 1000 },
      );
      return { kind: "waiting" };
    }
    if (node.type === "flow.wait") {
      const seconds = (config.data as { seconds: number }).seconds;
      // Logged as the wait starts, so no tense: the dashboard shows it as waiting until the next step logs or the run ends.
      await log("ok", `${seconds} s`);
      return advance(job, nextNodeId(definition, node.id, "next"), job.outputs, seconds * 1000);
    }

    const handler = deps.handler(node.type);
    if (!handler) return fail(`"${step.label}" can't run right now.`);

    // Without this value it would do half its work: "Here's the clip:" and no link.
    const needed = neededFromFailed(definition, node, job.failed ?? []);
    if (needed) {
      await log("skipped", `This step needs "${needed.label}" from "${needed.source}", which didn't work.${otherWay ? ` ${WENT_OTHER_WAY}` : ""}`);
      return advanceWithout();
    }

    const lacking = await noProduct();
    if (lacking) return skip(lacking);

    // Scopes are checked on save too, but a token can lose one after that.
    // They may have reconnected just now, so a missing one is looked up again.
    const lacksScopes = async (fresh: boolean) => missingScopesForStep(node.type, await deps.grantedScopes(job.userId, fresh)).length > 0;
    if ((await lacksScopes(false)) && (await lacksScopes(true))) {
      return skip("Reconnect Twitch to use this step.", "reconnect_twitch");
    }

    // Not the other way: a test leaves it out, it didn't go wrong.
    if (job.test && step.kind === "action" && step.skippedInTest) {
      await log("skipped", step.skippedInTest);
      return advance(job, nextNodeId(definition, node.id, workedWay(node)), withEmptyOutputs(job.outputs, node, step));
    }

    // A retry after the handler already ran (the bookkeeping below failed) reuses its result.
    const kept = await deps.stepResults.get(job.runId, job.seq);
    if (kept && "failed" in kept) return fail(kept.failed, { note: kept.note });
    let result: StepResult;
    try {
      const answer: StepResult =
        kept ??
        (await handler.run({
          config: config.data,
          scope,
          ctx: {
            userId: job.userId,
            broadcasterId: job.event.broadcasterId,
            workflowId: job.workflowId,
            runId: job.runId,
            nodeId: node.id,
            seq: job.seq,
            tries: job.tries,
            // Each time it's put off, seq and tries both go up by one.
            idempotencyKey: `${job.runId}:${job.seq - job.tries}`,
            test: job.test,
            chainDepth: job.chainDepth,
            chatterId: eventChatMessage(job.event)?.chatterId ?? null,
            person: eventPerson(job.event),
            eventServerId: "server" in job.event.data ? (job.event.data.server?.id ?? null) : null,
            answerTo: eventAnswerTo(job.event),
          },
          services,
        }));
      result = orGiveUp(answer, job.tries, now());
    } catch (error) {
      const stepError = error instanceof StepError ? error : null;
      const retryable = stepError ? stepError.retryable : true;
      if (retryable && !lastAttempt && attempt < HANDLER_ATTEMPTS) throw error;
      const message = stepError?.userMessage ?? `"${step.label}" failed.`;
      if (!retryable) await deps.stepResults.save(job.runId, job.seq, { failed: message, ...(stepError?.note ? { note: stepError.note } : {}) });
      // A non-retryable StepError is an expected outcome (reconnect Twitch, refused); anything else gets reported.
      return fail(message, { note: stepError?.note, unexpected: retryable ? error : undefined });
    }

    if ("retryAt" in result) {
      await log("rescheduled", result.reason);
      // Same node again, as the next seq (each seq is one log line and one job id).
      const seq = job.seq + 1;
      const delayMs = delayUntil(result.retryAt, now());
      await deps.enqueue({ ...job, seq, tries: job.tries + 1 }, { jobId: stepJobId(job.runId, seq), delayMs });
      return { kind: "next", nodeId: node.id, delayMs };
    }
    await deps.stepResults.save(job.runId, job.seq, result);
    if ("skip" in result) {
      return skip(result.skip, result.note);
    }
    await log("ok", result.message ?? step.label, undefined, result.outputs);
    const outputs = result.outputs ? { ...job.outputs, [node.id]: result.outputs } : job.outputs;
    return advance(job, nextNodeId(definition, node.id, result.way ?? "next"), outputs);
  }

  /** Ends the run of a job that won't be tried again. */
  async function giveUp(job: StepJob): Promise<void> {
    await finish(job, "failed", "This run stopped unexpectedly.");
    deps.counts.ran(job, "failed");
  }

  return { run, giveUp };
}

export type Executor = ReturnType<typeof createExecutor>;
