import { signNodeToken, type NodeTokenInput } from "@repo/node-token";
import { reportError } from "@repo/sentry";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { hasCloudObsPlan, listUserInstances, reportSigningKeyOnce, type StartInstanceRow } from "@/modules/live-sessions/cloud-obs";

// POST /api/live/cloud-obs/session (SWIRL-431): the phone talks obs-websocket to its OBS node directly.
// rest-api checks the user owns a running instance and has the plan, signs a 60 s obs:command node token
// and asks the node for a single-use ws ticket. The phone gets only the ws URL with that ticket: never the token.

/** The phone opens a session when its live view shows and on each reconnect: 30 a minute per user. */
const SESSIONS_PER_USER = 30;
const sessions = new AttemptLimiter({ windowMs: 60 * 1000 });
/** The node answers a ticket request in milliseconds; a node that takes longer is unreachable for the phone. */
const NODE_TICKET_TIMEOUT_MS = 10 * 1000;
/** Cap on a node's Retry-After passed on to the phone. */
const MAX_NODE_RETRY_AFTER_SECONDS = 60;

/** Tests only. */
export function resetCloudObsSessionLimits(): void {
  sessions.clear();
}

export type CloudObsSessionResult =
  | { ok: true; wsUrl: string }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  | { ok: false; reason: "no_instance" | "not_running" | "plan_required" | "obs_unreachable" | "failed" };

export interface CloudObsSessionDeps {
  listInstances: (userId: string) => Promise<StartInstanceRow[]>;
  hasPlan: (userId: string) => Promise<boolean>;
  sign: (input: NodeTokenInput) => Promise<string>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

const defaultDeps: CloudObsSessionDeps = {
  listInstances: listUserInstances,
  hasPlan: hasCloudObsPlan,
  sign: signNodeToken,
  fetch: (url, init) => fetch(url, init),
};

type NodeAnswer = { ticket: string } | { status: number; retryAfter?: string | null } | { error: string };

/** The node's ticket, or its status (502 for a malformed body), or the fetch error's name; never the token. */
async function fetchTicket(deps: CloudObsSessionDeps, url: string, token: string): Promise<NodeAnswer> {
  try {
    const res = await deps.fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(NODE_TICKET_TIMEOUT_MS),
    });
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return { status: res.status, retryAfter: res.headers.get("retry-after") };
    }
    const body = (await res.json().catch(() => null)) as { ticket?: unknown } | null;
    return typeof body?.ticket === "string" && body.ticket ? { ticket: body.ticket } : { status: 502 };
  } catch (err) {
    return { error: (err as Error)?.name ?? "error" };
  }
}

/** The node's http(s) base URL without credentials, query or fragment; null when api_url is not one. */
function nodeBase(apiUrl: string | null | undefined): URL | null {
  if (!apiUrl || !URL.canParse(apiUrl)) return null;
  const url = new URL(apiUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url;
}

/** `path` under the node's base path. */
function nodeUrl(base: URL, path: string): URL {
  const url = new URL(base);
  url.pathname = `${base.pathname.replace(/\/+$/, "")}${path}`;
  return url;
}

export async function openCloudObsSession(userId: string, deps: CloudObsSessionDeps = defaultDeps): Promise<CloudObsSessionResult> {
  const wait = sessions.take([{ key: `user:${userId}`, limit: SESSIONS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };

  let rows: StartInstanceRow[];
  try {
    rows = await deps.listInstances(userId);
  } catch (err) {
    reportError(err, "live-sessions.cloud-obs-session", { user_id: userId });
    return { ok: false, reason: "failed" };
  }
  // Owner only: listInstances returns the user's own rows (moderators: SWIRL-61).
  if (rows.length === 0) return { ok: false, reason: "no_instance" };
  const instance = rows.filter((r) => r.status === "running").sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0];
  if (!instance) return { ok: false, reason: "not_running" };
  const instanceId = instance.id;

  try {
    if (!(await deps.hasPlan(userId))) return { ok: false, reason: "plan_required" };
  } catch (err) {
    reportError(err, "live-sessions.cloud-obs-session.plan", { user_id: userId });
    return { ok: false, reason: "failed" };
  }

  const node = Array.isArray(instance.obs_nodes) ? instance.obs_nodes[0] : instance.obs_nodes;
  const base = nodeBase(node?.api_url);
  if (!base) {
    reportError(new Error("cloud obs node has no http(s) api_url"), "live-sessions.cloud-obs-session", { instance_id: instanceId });
    return { ok: false, reason: "obs_unreachable" };
  }

  let token: string;
  try {
    token = await deps.sign({ nodeId: instance.node_id, userId, scope: "obs:command", instanceId, role: "user" });
  } catch (err) {
    reportSigningKeyOnce(err, "live-sessions.cloud-obs-session.signing-key");
    return { ok: false, reason: "obs_unreachable" };
  }

  const answer = await fetchTicket(deps, nodeUrl(base, `/obs/instances/${instanceId}/ws-ticket`).href, token);
  if ("error" in answer) return { ok: false, reason: "obs_unreachable" };
  if ("status" in answer) {
    if (answer.status === 404) return { ok: false, reason: "no_instance" };
    if (answer.status === 409) return { ok: false, reason: "not_running" };
    if (answer.status === 429) {
      const seconds = Math.min(MAX_NODE_RETRY_AFTER_SECONDS, Math.max(1, Number.parseInt(answer.retryAfter ?? "", 10) || 1));
      return { ok: false, reason: "rate_limited", retryAfterSeconds: seconds };
    }
    if (answer.status !== 502) reportError(new Error(`cloud obs node ws-ticket failed (${answer.status})`), "live-sessions.cloud-obs-session.node", { instance_id: instanceId });
    return { ok: false, reason: "obs_unreachable" };
  }

  const ws = nodeUrl(base, `/obs/instances/${instanceId}/ws`);
  ws.protocol = base.protocol === "https:" ? "wss:" : "ws:";
  ws.search = `ticket=${encodeURIComponent(answer.ticket)}`;
  return { ok: true, wsUrl: ws.href };
}
