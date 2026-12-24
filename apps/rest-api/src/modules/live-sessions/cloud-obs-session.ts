import type { UserInstanceNode } from "@repo/supabase/queries/obs-nodes/instances";
import { z } from "zod";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { reportThrottled } from "@/lib/report-throttled";
import {
  callNode,
  type CloudObsDeps,
  cloudObsDeps,
  latestInstance,
  nodeUrl,
} from "@/modules/live-sessions/cloud-obs-node";

// The phone app talks to its Cloud OBS straight through the node, over a
// WebSocket. rest-api checks whose OBS it is, gets a ticket for one connection
// from the node, and gives the phone the address with that ticket in it. So the
// address is a secret too: it goes to the phone, never into a log or a report.

/** The app asks for one when it shows the live view, and each time it connects again. */
const SESSIONS_PER_USER = 30;
const sessions = new AttemptLimiter({ windowMs: 60 * 1000 });

/** Below the 10 quiet seconds after which Bun closes the phone's connection. A node needs milliseconds. */
const TICKET_TIMEOUT_MS = 8 * 1000;
/** The longest a node that asks for a pause gets from the phone. */
const MAX_RETRY_AFTER_S = 60;

/** Tests only. */
export function resetCloudObsSessionLimits(): void {
  sessions.clear();
}

const ticketAnswer = z.object({ ticket: z.string().min(1) });

export type CloudObsSessionResult =
  | { ok: true; wsUrl: string }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  | {
      ok: false;
      reason: "no_instance" | "not_running" | "plan_required" | "not_configured" | "obs_unreachable" | "failed";
    };

/** POST /api/live/cloud-obs/session */
export async function openCloudObsSession(
  userId: string,
  deps: CloudObsDeps = cloudObsDeps,
): Promise<CloudObsSessionResult> {
  const wait = sessions.take([{ key: `user:${userId}`, limit: SESSIONS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };

  let instance: UserInstanceNode | undefined;
  try {
    const instances = await deps.listInstances(userId);
    if (instances.length === 0) return { ok: false, reason: "no_instance" };
    instance = latestInstance(instances, ["running"]);
    if (!instance) return { ok: false, reason: "not_running" };
    if (!(await deps.hasAccess(userId))) return { ok: false, reason: "plan_required" };
  } catch (err) {
    reportThrottled(err, "live-sessions.cloud-obs-session", { userId });
    return { ok: false, reason: "failed" };
  }

  const path = `/obs/instances/${instance.id}`;
  const answer = await callNode(deps, {
    instance,
    userId,
    scope: "obs:command",
    path: `${path}/ws-ticket`,
    signal: AbortSignal.timeout(TICKET_TIMEOUT_MS),
    expected: [200, 404, 409, 429],
  });
  if (!answer.ok) {
    return { ok: false, reason: answer.reason === "not_configured" ? "not_configured" : "obs_unreachable" };
  }
  switch (answer.status) {
    case 404:
      return { ok: false, reason: "no_instance" };
    case 409:
      return { ok: false, reason: "not_running" };
    case 429: {
      const seconds = Number.parseInt(answer.retryAfter ?? "", 10) || 1;
      return {
        ok: false,
        reason: "rate_limited",
        retryAfterSeconds: Math.min(MAX_RETRY_AFTER_S, Math.max(1, seconds)),
      };
    }
  }
  if (answer.status !== 200) return { ok: false, reason: "obs_unreachable" };
  const ticket = ticketAnswer.safeParse(answer.body).data?.ticket;
  const ws = nodeUrl(instance.apiUrl, `${path}/ws`);
  if (!ticket || !ws) {
    reportThrottled(new Error("cloud obs node gave no ticket"), "live-sessions.cloud-obs-session", {
      userId,
      instanceId: instance.id,
    });
    return { ok: false, reason: "obs_unreachable" };
  }
  ws.protocol = ws.protocol === "https:" ? "wss:" : "ws:";
  ws.search = `ticket=${encodeURIComponent(ticket)}`;
  return { ok: true, wsUrl: ws.href };
}
