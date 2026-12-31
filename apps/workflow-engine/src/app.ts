import { createEditCommands } from "@repo/commands/edit";
import { COMMANDS_CHANGED, QUEUE_CHANGED } from "@repo/commands/messages";
import { openViewerQueue } from "@repo/commands/queue";
import { Hono } from "hono";
import { OVERLAY_LIVE_STATE_EVENT, type OverlayLiveOp, type OverlayLiveOpResult } from "@repo/schemas/overlay-live";
import { WORKFLOW_OVERLAY_EVENT, type WorkflowOverlayCommand } from "@repo/schemas/workflow-overlay";
import { WORKFLOW_PHONE_EVENT, type WorkflowPhoneCommand } from "@repo/schemas/workflow-phone";
import { sendObsCommands } from "@repo/obs-command";
import { serviceAuthHeader } from "@repo/service-token";
import { reportError } from "@repo/sentry";
import { createReportThrottle } from "@repo/sentry/throttle";
import { supabase } from "@repo/supabase";
import { applyOverlayItemLiveOp } from "@repo/supabase/queries/overlays/live-states";
import { findLinkedViewer } from "@repo/supabase/queries/discord/servers/viewers";
import { getIngestSessionRoute, getLastIngestStatsAt } from "@repo/supabase/queries/ingest/ingest";
import { getWorkflowPlayerSceneId } from "@repo/supabase/queries/overlays/workflow-players";
import { usersWithActiveSubscription } from "@repo/supabase/queries/subscriptions/subscriptions";
import { claimTimerPost, listRunningTimers, noteOnTimer, switchChatTimer } from "@repo/supabase/queries/commands/chat-timers";
import { closeLeftQueues, emptyQueue, getViewerQueue, listPlayers, listTurnsToTell, listWaiting, markTurnTold, setQueueOpen, takeNext } from "@repo/supabase/queries/commands/viewer-queue";
import { getLiveStreamOfUser, isBroadcasterLive } from "@repo/supabase/queries/stream/live-status";
import { getTwitchLinkByUserId } from "@repo/supabase/queries/users/user";
import { purgeUserStateOpLog } from "@repo/supabase/queries/users/user-states";
import { purgeStaleViewerStates } from "@repo/supabase/queries/users/viewer-states";
import { getWorkflowTriggerForTest, listScheduleTriggers } from "@repo/supabase/queries/workflows/triggers";
import { pruneWorkflowRevisions, switchOffWorkflowsOverLimit } from "@repo/supabase/queries/workflows/workflows";
import { failOrphanedWorkflowRuns, finishWorkflowRun, hasNoWorkflowRunSteps, logWorkflowRunStep, purgeExpiredWorkflowRuns, startWorkflowRun } from "@repo/supabase/queries/workflows/runs";
import { TwitchApi } from "@repo/twitch-api";
import { TtlCache } from "@repo/ttl-cache";
import { type BroadcastResult, broadcastToUser, pushToUser } from "@repo/ws-client";
import { WORKFLOW_MESSAGE_TYPES, type WorkflowRunMessage } from "@repo/workflows/messages";
import { type EventJob, QUEUES, RUN_ID_NAMESPACE } from "@repo/workflows/queues";
import { env } from "@/lib/env";
import { createQueues } from "@/lib/queues";
import { bullConnection, createCommandClient } from "@/lib/redis";
import { createAudienceLookups } from "@/modules/audience/lookups";
import { createCameraService } from "@/modules/camera/service";
import { createSessionEndLookup } from "@/modules/camera/session-end";
import { createControl } from "@/modules/control/control";
import { createControlSocket } from "@/modules/control/socket";
import { createRunCounts } from "@/modules/counts/counts";
import { createDefinitionCache } from "@/modules/definitions/cache";
import { healthRoutes } from "@/modules/health/routes";
import { createIntake } from "@/modules/intake/intake";
import { createIntakeWorker } from "@/modules/intake/worker";
import { createPlanLimits } from "@/modules/limits/plan-limits";
import { createRateLimits } from "@/modules/limits/rate";
import { createMaintenanceWorker, scheduleMaintenance } from "@/modules/maintenance/jobs";
import { runScheduleTick } from "@/modules/schedules/tick";
import { createPostWorker } from "@/lib/post-worker";
import { queueTurns, type TellDeps, tellTurn, TurnJobSchema } from "@/modules/queue/turns";
import { timerJobId } from "@/modules/timers/post";
import { runTimerTick } from "@/modules/timers/tick";
import { createTimersWorker } from "@/modules/timers/worker";
import { claimTimeout, keepWaitingJob, resumeWaitingRuns, type WaitDeps } from "@/modules/waits/waits";
import { consumeWorkflowWait, createWorkflowWait, listOpenWorkflowWaits } from "@repo/supabase/queries/workflows/waits";
import { addQuote, deleteQuote, getQuote, getRandomQuote } from "@repo/supabase/queries/quotes/quotes";
import { createExecutor } from "@/modules/runs/executor";
import { createStepsWorker } from "@/modules/runs/worker";
import { createCheckedDefinitions } from "@/modules/definitions/checked";
import { createStepResults } from "@/modules/runs/step-results";
import { createDiscordServices } from "@/modules/steps/discord/services";
import { getHandler } from "@/modules/steps/registry";
import type { OverlayDelivery, StepServices } from "@/modules/steps/types";
import { createStateServices } from "@/modules/state/services";
import { answerDiscordCommand, executeDiscordWebhook } from "@repo/discord-api";

/** What came of a push to an overlay or a phone. An older ws-server doesn't say whether anybody got it. */
function deliveryOf(result: BroadcastResult): OverlayDelivery {
  if (!result.ok) return "unavailable";
  return result.delivered === false ? "not_open" : "delivered";
}

/**
 * Wires the engine without starting anything: queues, the intake, steps and
 * maintenance workers, the ws-server control socket and the HTTP app.
 * index.ts starts and stops what this returns.
 */
export function createApp() {
  const connection = bullConnection(env.REDIS_URL);
  const queues = createQueues(connection);
  const redis = createCommandClient(env.REDIS_URL);
  const rate = createRateLimits(redis);
  const stepResults = createStepResults(redis);
  const cache = createDefinitionCache(supabase);
  const limits = createPlanLimits(supabase);
  const counts = createRunCounts();
  const twitch = (broadcasterId: string) => new TwitchApi(broadcasterId);
  const ws = { wsServerUrl: env.WS_SERVER_URL };
  // Best effort: the bot reads commands again within a minute by itself, and the Queue tab when the streamer comes back to it.
  const tellOf = (type: string, tag: string) => {
    const push = pushToUser(type, ws);
    return (userId: string): void => void push(userId, {}).catch((error) => reportError(error, tag, { userId }));
  };
  const commandsChanged = tellOf(COMMANDS_CHANGED, "commands.notify-changed");
  const queueChanged = tellOf(QUEUE_CHANGED, "queue.notify-changed");
  const turns = {
    toTell: (since: Date, userId?: string) => listTurnsToTell(supabase, since, userId),
    add: async (job: object, jobId: string) => void (await queues.queueTurns.add("tell", job, { jobId })),
  };
  const allowOverlayReport = createReportThrottle({ intervalMs: 60 * 60_000 });

  // Token scopes change only when the streamer reconnects Twitch.
  const scopes = new TtlCache<string[]>({ ttlMs: 60_000, maxEntries: 5000 });
  const grantedScopes = async (userId: string, fresh = false) => {
    if (fresh) scopes.delete(userId);
    return scopes.fetch(userId, async () => (await getTwitchLinkByUserId(supabase, userId))?.twitch_scopes ?? null);
  };

  // A plan that just started should work at once, so only a "yes" is kept.
  const products = new TtlCache<true>({ ttlMs: 60_000, negativeTtlMs: 0, maxEntries: 5000 });
  const hasProduct = async (userId: string, product: string) =>
    (await products.fetch(`${userId}:${product}`, async () => ((await usersWithActiveSubscription(supabase, [userId], product)).has(userId) ? true : null))) === true;

  const enqueue = async (job: Parameters<typeof queues.steps.add>[1], opts: { jobId: string; delayMs: number }) => {
    await queues.steps.add("step", job, { jobId: opts.jobId, delay: opts.delayMs });
  };

  const waitDeps: WaitDeps = {
    openFor: (userId, topic, personId) => listOpenWorkflowWaits(supabase, userId, topic, personId),
    consume: (waitId) => consumeWorkflowWait(supabase, waitId),
    store: redis,
    enqueue: (step, jobId) => enqueue(step, { jobId, delayMs: 0 }),
    dropTimeout: async (jobId) => void (await queues.steps.remove(jobId)),
  };

  const linkOn = (cdn: string | undefined, key: string) => (cdn ? `${cdn.replace(/\/$/, "")}/${key}` : null);

  const checkedDefinition = createCheckedDefinitions({
    revision: (id, version) => cache.definition(id, version),
    limits: (userId) => limits.forUser(userId),
    mediaPrefix: (userId) => linkOn(env.ASSET_CDN_URL, `assets/${userId}/`) ?? undefined,
  });

  // Every run's progress goes to the streamer's room: the builder lights its
  // cards for "Try it" runs, and an open history refreshes for real runs too.
  function notify(userId: string, message: WorkflowRunMessage): void {
    void broadcastToUser(userId, WORKFLOW_MESSAGE_TYPES.run, message, ws);
  }

  const intake = createIntake({
    isOwnMessage: (id) => rate.isOwnMessage(id),
    chainDepthFor: (broadcasterId, chatterId, depth) => rate.chainDepthFor(broadcasterId, chatterId, depth),
    claimSkipLine: (workflowId, reason) => rate.claimSkipLine(workflowId, reason),
    resumeWaits: (job) => resumeWaitingRuns(waitDeps, job),
    triggers: (userId, eventType) => cache.triggers(userId, eventType),
    testTrigger: (userId, workflowId) => getWorkflowTriggerForTest(supabase, userId, workflowId),
    definition: checkedDefinition,
    audienceLookups: createAudienceLookups(twitch),
    passCooldown: (workflowId, chatterId, cooldown, eventId) => rate.passCooldown(workflowId, chatterId, cooldown, eventId),
    hasProduct,
    isLive: (broadcasterId) => isBroadcasterLive(supabase, broadcasterId),
    maxRunsPerMinute: async (userId) => (await limits.forUser(userId)).max_runs_per_minute,
    allowRun: rate.allowRun,
    startRun: (run) => startWorkflowRun(supabase, run),
    hasNoSteps: (runId) => hasNoWorkflowRunSteps(supabase, runId),
    enqueue,
    notify,
    counts,
    runId: (workflowId, eventJobId) => Bun.randomUUIDv5(`${workflowId}:${eventJobId}`, RUN_ID_NAMESPACE),
  });

  async function sendToOverlay(userId: string, sceneId: string, command: WorkflowOverlayCommand): Promise<OverlayDelivery> {
    return deliveryOf(await broadcastToUser(userId, WORKFLOW_OVERLAY_EVENT, command, { ...ws, sceneId }));
  }

  const sendToPhone = async (userId: string, command: WorkflowPhoneCommand): Promise<OverlayDelivery> => deliveryOf(await broadcastToUser(userId, WORKFLOW_PHONE_EVENT, command, ws));

  // The database holds the change; the message only tells overlays that are
  // open now. One that isn't reads it when it opens.
  async function changeElement(userId: string, itemId: string, change: OverlayLiveOp, changeId: string): Promise<OverlayLiveOpResult["outcome"]> {
    const result = await applyOverlayItemLiveOp(supabase, userId, itemId, change, changeId);
    if (result.outcome === "ok") {
      // The step did its work, so it doesn't wait on this: only an overlay that is open now runs behind until it reconnects.
      void broadcastToUser(userId, OVERLAY_LIVE_STATE_EVENT, result.state, ws).then((sent) => {
        if (!sent.ok && allowOverlayReport(sent.reason)) reportError(new Error(`Overlay change not broadcast: ${sent.reason}`), "overlay.live_state", { userId });
      });
    }
    return result.outcome;
  }

  const services: StepServices = {
    twitch,
    rememberSentMessage: rate.rememberSentMessage,
    findSentChat: rate.findSentChat,
    lostAnswers: rate.lostAnswers,
    discordWebhook: executeDiscordWebhook,
    discordAnswer: { find: rate.findDiscordAnswer, isFirst: rate.isFirstAnswer, send: answerDiscordCommand },
    discord: env.DISCORD_BOT_TOKEN ? createDiscordServices(supabase, env.DISCORD_BOT_TOKEN) : null,
    // Above the node's own 5 s, so it has answered (or given up) before we do.
    obs: (userId, commands) => sendObsCommands(userId, commands, { deadlineMs: 10_000 }),
    overlay: {
      playerScene: (userId, itemId) => getWorkflowPlayerSceneId(supabase, userId, itemId),
      send: sendToOverlay,
      change: changeElement,
    },
    phone: sendToPhone,
    state: createStateServices(supabase, env.WS_SERVER_URL),
    editCommands: createEditCommands(supabase, commandsChanged),
    quotes: {
      get: (userId, number) => getQuote(supabase, userId, number),
      random: (userId, search) => getRandomQuote(supabase, userId, search),
      add: (userId, values, key) => addQuote(supabase, userId, values, Bun.randomUUIDv5(`quote:${key}`, RUN_ID_NAMESPACE)),
      remove: (userId, number) => deleteQuote(supabase, userId, { number }),
    },
    switchTimer: (userId, name, on) => switchChatTimer(supabase, userId, { name }, on),
    queue: {
      setOpen: async (userId, open) => {
        const changed = await (open ? openViewerQueue(supabase, userId, commandsChanged) : setQueueOpen(supabase, userId, false));
        if (changed) queueChanged(userId);
        return changed;
      },
      next: async (userId, count, key, chainDepth) => {
        const taken = await takeNext(supabase, userId, { count, key });
        if (taken.length > 0) {
          queueChanged(userId);
          await queueTurns(turns, userId, chainDepth);
        }
        return taken;
      },
      empty: async (userId) => {
        const count = await emptyQueue(supabase, userId);
        if (count > 0) queueChanged(userId);
        return count;
      },
      waiting: async (userId) => (await listWaiting(supabase, userId)).length,
    },
  };

  const executor = createExecutor({
    workflow: (id) => cache.workflow(id),
    definition: checkedDefinition,
    handler: getHandler,
    mediaUrl: (key) => linkOn(env.ASSET_CDN_URL ?? env.NEXT_PUBLIC_CDN_URL, key),
    stepResults,
    waits: {
      idFor: (runId, seq) => Bun.randomUUIDv5(`wait:${runId}:${seq}`, RUN_ID_NAMESPACE),
      create: (wait) => createWorkflowWait(supabase, wait),
      keepJob: (waitId, job, seconds) => keepWaitingJob(redis, waitId, job, seconds),
      claimTimeout: (waitId) => claimTimeout(waitDeps, waitId),
      linkedViewer: (userId, account) => findLinkedViewer(supabase, userId, account),
    },
    maxSteps: async (userId) => (await limits.forUser(userId)).max_steps_per_workflow,
    logStep: (line) => logWorkflowRunStep(supabase, line),
    finishRun: (runId, status, error) => finishWorkflowRun(supabase, runId, status, error),
    enqueue,
    grantedScopes,
    hasProduct,
    notify,
    counts,
    services,
  });

  const queueEvent = async (job: EventJob, jobId: string) => void (await queues.events.add("event", job, { jobId }));

  const channels = new TtlCache<string>({ ttlMs: 60_000, maxEntries: 5000 });
  const channelId = (userId: string) => channels.fetch(userId, async () => (await getTwitchLinkByUserId(supabase, userId))?.twitch_user_id ?? null);
  const camera = createCameraService(redis, {
    triggers: (userId, eventType) => cache.triggers(userId, eventType),
    channelId,
    queue: queueEvent,
    sessionEndedAt: createSessionEndLookup({
      endedAt: async (sessionId) => (await getIngestSessionRoute(supabase, sessionId))?.ended_at ?? null,
      lastStatsAt: (sessionId) => getLastIngestStatsAt(supabase, sessionId),
    }),
    cameraOfSession: async (sessionId) => {
      const session = await getIngestSessionRoute(supabase, sessionId);
      return session && { id: session.key_id, label: session.label };
    },
  });

  const control = createControl({
    queueEvent,
    camera: camera.handle,
    tellTurn: (userId) => queueTurns(turns, userId),
    forget: (userId, workflowId) => cache.forget(userId, workflowId),
  });
  const controlSocket = env.WS_SERVER_URL ? createControlSocket(env.WS_SERVER_URL, () => serviceAuthHeader("consumer"), control) : null;

  const tellDeps: TellDeps = {
    queue: (userId) => getViewerQueue(supabase, userId),
    players: (userId, round) => listPlayers(supabase, userId, round),
    waiting: services.queue.waiting,
    channelId,
    queueEvent,
    told: (turn) => markTurnTold(supabase, turn),
    services,
  };

  const workers = [
    createIntakeWorker(intake, connection, env.WORKER_CONCURRENCY),
    createStepsWorker(executor, connection, env.WORKER_CONCURRENCY),
    createMaintenanceWorker(
      {
        purgeExpiredRuns: (limit) => purgeExpiredWorkflowRuns(supabase, limit),
        pruneRevisions: () => pruneWorkflowRevisions(supabase),
        purgeState: async () => (await purgeUserStateOpLog(supabase)) + (await purgeStaleViewerStates(supabase)),
        failOrphanedRuns: () => failOrphanedWorkflowRuns(supabase),
        switchOffOverLimit: () => switchOffWorkflowsOverLimit(supabase),
        scheduleTick: (planned) =>
          runScheduleTick(
            {
              store: redis,
              listSchedules: () => listScheduleTriggers(supabase),
              queue: queueEvent,
            },
            planned,
          ),
        timerTick: () =>
          runTimerTick({
            running: () => listRunningTimers(supabase),
            store: redis,
            waitsFor: (timerId, messages) => noteOnTimer(supabase, timerId, { messages_missing: messages }),
            queue: async (turn) => void (await queues.timers.add("post", turn, { jobId: timerJobId(turn) })),
          }),
        queueTick: async () => {
          for (const userId of await closeLeftQueues(supabase)) queueChanged(userId);
          await queueTurns(turns);
        },
      },
      connection,
    ),
    createTimersWorker(
      {
        live: (userId) => getLiveStreamOfUser(supabase, userId),
        claim: (turn) => claimTimerPost(supabase, turn),
        note: (timerId, note) => noteOnTimer(supabase, timerId, note),
        grantedScopes,
        services,
      },
      connection,
    ),
    createPostWorker(
      {
        queue: QUEUES.queueTurns,
        name: "queue-turns",
        schema: TurnJobSchema,
        post: (job, lastAttempt) => tellTurn(tellDeps, job, lastAttempt),
        about: ({ userId }) => ({ userId }),
      },
      connection,
    ),
  ];

  const http = new Hono().route("/", healthRoutes(() => workers.every((w) => w.isRunning())));

  async function start(): Promise<void> {
    // The command client fails fast while Redis is down instead of queueing,
    // so it must be connected before the first job runs.
    await redis.connect();
    await scheduleMaintenance(queues.maintenance);
    for (const worker of workers) {
      worker.on("error", (error) => console.warn(`[worker] ${worker.name}: ${error.message}`));
      // run() resolves only when the worker closes.
      void worker.run();
    }
    counts.start();
    camera.start();
    controlSocket?.connect();
  }

  async function stop(): Promise<void> {
    controlSocket?.disconnect();
    camera.stop();
    // close() waits for the jobs in progress to finish.
    await Promise.all(workers.map((w) => w.close()));
    await counts.flush(true);
    await Promise.all(Object.values(queues).map((queue) => queue.close()));
    redis.close();
  }

  return { start, stop, fetch: http.fetch, queues };
}
