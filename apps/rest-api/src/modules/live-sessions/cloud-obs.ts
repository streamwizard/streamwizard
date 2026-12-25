import type { UserInstanceNode } from "@repo/supabase/queries/obs-nodes/instances";
import { z } from "zod";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { backgroundWork } from "@/lib/background-work";
import { reportThrottled } from "@/lib/report-throttled";
import {
  callNode,
  type CloudObsDeps,
  cloudObsDeps,
  latestInstance,
  type NodeAnswer,
} from "@/modules/live-sessions/cloud-obs-node";

// The account's Cloud OBS in the phone app: whether it runs, and starting it.

/** The app reads it every 15 seconds while it shows the live screen, and every 3 while OBS starts. */
const STATE_READS_PER_USER = 30;
const stateReads = new AttemptLimiter({ windowMs: 60 * 1000 });

const STARTS_PER_USER = 5;
const starts = new AttemptLimiter({ windowMs: 60 * 1000 });

/** Tests only. */
export function resetCloudObsLimits(): void {
  stateReads.clear();
  starts.clear();
}

/** What the app shows. The app reads these names. */
export type CloudObsState = "running" | "starting" | "off" | "none";

/** One state for the statuses of all the account's instances: the one that is furthest along counts. */
export function cloudObsState(statuses: readonly string[]): CloudObsState {
  if (statuses.length === 0) return "none";
  if (statuses.includes("running")) return "running";
  return statuses.includes("creating") ? "starting" : "off";
}

type RateLimited = { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

export type CloudObsStateResult = { ok: true; state: CloudObsState } | { ok: false; reason: "failed" } | RateLimited;

/** GET /api/live/cloud-obs. The node keeps the status of an instance up to date. */
export async function getCloudObsState(userId: string, deps = cloudObsDeps): Promise<CloudObsStateResult> {
  const wait = stateReads.take([{ key: `user:${userId}`, limit: STATE_READS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };
  try {
    const instances = await deps.listInstances(userId);
    return { ok: true, state: cloudObsState(instances.map((instance) => instance.status)) };
  } catch (err) {
    reportThrottled(err, "live-sessions.cloud-obs-state", { userId });
    return { ok: false, reason: "failed" };
  }
}

/** A node answers once OBS runs, after it has fetched the settings and plugins. */
const START_TIMEOUT_MS = 120 * 1000;
/** A node that refuses does so at once, so the phone waits this long for a refusal. */
const REFUSAL_WINDOW_MS = 5 * 1000;

export type CloudObsStartResult =
  /** `accepted`: this call started it, rather than found it running or starting. */
  | { ok: true; state: "running" | "starting"; accepted: boolean }
  | { ok: false; reason: "no_instance" | "plan_required" | "stream_key_not_granted" | "not_configured" | "failed" }
  | RateLimited;

/** The node started it, or is still at it. */
const STARTED: CloudObsStartResult = { ok: true, state: "starting", accepted: true };

/** How a node says why it refuses, with a code where the streamer can do something about it. */
const nodeRefusal = z.object({ error: z.string().optional(), code: z.string().optional() });

function readStartAnswer({ status, body }: NodeAnswer): CloudObsStartResult | null {
  if (status === 200) return STARTED;
  const { error, code } = nodeRefusal.safeParse(body).data ?? {};
  if (status === 403 && code === "plan_required") return { ok: false, reason: "plan_required" };
  if (status === 409 && code === "stream_key_not_granted") return { ok: false, reason: "stream_key_not_granted" };
  // The node's other 409: a start is already running.
  if (status === 409 && error) return { ok: true, state: "starting", accepted: false };
  return null;
}

/**
 * POST /api/live/cloud-obs/start: starts the account's stopped Cloud OBS. The
 * node goes on after the answer, and the app follows it with getCloudObsState().
 */
export async function startCloudObs(
  userId: string,
  deps: CloudObsDeps = cloudObsDeps,
  refusalWindowMs = REFUSAL_WINDOW_MS,
): Promise<CloudObsStartResult> {
  const wait = starts.take([{ key: `user:${userId}`, limit: STARTS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };

  let instance: UserInstanceNode | undefined;
  try {
    const instances = await deps.listInstances(userId);
    const state = cloudObsState(instances.map(({ status }) => status));
    if (state === "running" || state === "starting") return { ok: true, state, accepted: false };
    instance = latestInstance(instances, ["stopped", "error"]);
    if (!instance) return { ok: false, reason: "no_instance" };
    if (!(await deps.hasAccess(userId))) return { ok: false, reason: "plan_required" };
  } catch (err) {
    reportThrottled(err, "live-sessions.cloud-obs-start", { userId });
    return { ok: false, reason: "failed" };
  }

  const answer = callNode(deps, {
    instance,
    userId,
    scope: "instances:control",
    path: `/instances/${instance.id}/start`,
    // The node finishes a start by itself, so a rest-api that stops doesn't wait for it.
    signal: AbortSignal.any([AbortSignal.timeout(START_TIMEOUT_MS), backgroundWork.stopping]),
    read: readStartAnswer,
  });
  backgroundWork.run("live-sessions.cloud-obs-start", answer, { userId });
  const early = await Promise.race([answer, Bun.sleep(refusalWindowMs)]);

  if (!early) return STARTED;
  if (early.ok) return early.result;
  if (early.reason === "gave_up") return STARTED;
  return { ok: false, reason: early.reason === "not_configured" ? "not_configured" : "failed" };
}
