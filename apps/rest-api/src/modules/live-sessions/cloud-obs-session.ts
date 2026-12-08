import { signNodeToken, type NodeTokenInput } from "@repo/node-token";
import { reportError } from "@repo/sentry";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { listUserInstances, type StartInstanceRow } from "@/modules/live-sessions/cloud-obs";

// POST /api/live/cloud-obs/session (SWIRL-431): the phone talks obs-websocket to its OBS node directly.
// rest-api checks the user owns a running instance, signs a 60 s obs:command node token and asks the
// node for a single-use ws ticket. The phone gets only the ws URL with that ticket: never the token.

/** The phone opens a session when its live view shows and on each reconnect: 30 a minute per user. */
const SESSIONS_PER_USER = 30;
const sessions = new AttemptLimiter({ windowMs: 60 * 1000 });
/** The node answers a ticket request in milliseconds; a node that takes longer is unreachable for the phone. */
const NODE_TICKET_TIMEOUT_MS = 10 * 1000;

/** Tests only. */
export function resetCloudObsSessionLimits(): void {
  sessions.clear();
}

export type CloudObsSessionResult =
  | { ok: true; wsUrl: string }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  | { ok: false; reason: "no_instance" | "not_running" | "obs_unreachable" | "failed" };

export interface CloudObsSessionDeps {
  listInstances: (userId: string) => Promise<StartInstanceRow[]>;
  sign: (input: NodeTokenInput) => Promise<string>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

const defaultDeps: CloudObsSessionDeps = { listInstances: listUserInstances, sign: signNodeToken, fetch: (url, init) => fetch(url, init) };

/** The node's ticket, or its status (502 for a malformed body), or the fetch error's name; never the token. */
async function fetchTicket(deps: CloudObsSessionDeps, url: string, token: string): Promise<{ ticket: string } | { status: number } | { error: string }> {
  try {
    const res = await deps.fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(NODE_TICKET_TIMEOUT_MS),
    });
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return { status: res.status };
    }
    const body = (await res.json().catch(() => null)) as { ticket?: unknown } | null;
    return typeof body?.ticket === "string" && body.ticket ? { ticket: body.ticket } : { status: 502 };
  } catch (err) {
    return { error: (err as Error)?.name ?? "error" };
  }
}

/** The node's ws endpoint for this instance: api_url with http(s) → ws(s), same host and port. */
export function nodeWsUrl(apiUrl: string, instanceId: string, ticket: string): string {
  const url = new URL(apiUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/obs/instances/${instanceId}/ws`;
  url.search = `ticket=${encodeURIComponent(ticket)}`;
  url.hash = "";
  return url.href;
}

export async function openCloudObsSession(userId: string, deps: CloudObsSessionDeps = defaultDeps): Promise<CloudObsSessionResult> {
  const wait = sessions.take([{ key: `user:${userId}`, limit: SESSIONS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };

  const result = await run(userId, deps);
  // Never log the wsUrl: it carries the ticket.
  console.log(`[live-sessions] cloud obs session user=${userId} instance=${result.instanceId ?? "-"} result=${result.out.ok ? "ok" : result.out.reason}`);
  return result.out;
}

async function run(userId: string, deps: CloudObsSessionDeps): Promise<{ out: CloudObsSessionResult; instanceId?: string }> {
  let rows: StartInstanceRow[];
  try {
    rows = await deps.listInstances(userId);
  } catch (err) {
    reportError(err, "live-sessions.cloud-obs-session", { user_id: userId });
    return { out: { ok: false, reason: "failed" } };
  }
  // Owner only: listInstances returns the user's own rows (moderators: SWIRL-61).
  if (rows.length === 0) return { out: { ok: false, reason: "no_instance" } };
  const instance = rows.filter((r) => r.status === "running").sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0];
  if (!instance) return { out: { ok: false, reason: "not_running" } };
  const instanceId = instance.id;

  const node = Array.isArray(instance.obs_nodes) ? instance.obs_nodes[0] : instance.obs_nodes;
  const apiUrl = node?.api_url;
  if (!apiUrl || !/^https?:\/\//i.test(apiUrl) || !URL.canParse(apiUrl)) {
    reportError(new Error("cloud obs node has no http(s) api_url"), "live-sessions.cloud-obs-session", { instance_id: instanceId });
    return { out: { ok: false, reason: "obs_unreachable" }, instanceId };
  }

  let token: string;
  try {
    token = await deps.sign({ nodeId: instance.node_id, userId, scope: "obs:command", instanceId, role: "user" });
  } catch (err) {
    reportError(err, "live-sessions.cloud-obs-session.signing-key");
    return { out: { ok: false, reason: "obs_unreachable" }, instanceId };
  }

  const answer = await fetchTicket(deps, `${apiUrl.replace(/\/+$/, "")}/obs/instances/${instanceId}/ws-ticket`, token);
  if ("error" in answer) return { out: { ok: false, reason: "obs_unreachable" }, instanceId };
  if ("status" in answer) {
    if (answer.status === 404) return { out: { ok: false, reason: "no_instance" }, instanceId };
    if (answer.status === 409) return { out: { ok: false, reason: "not_running" }, instanceId };
    if (answer.status !== 502) reportError(new Error(`cloud obs node ws-ticket failed (${answer.status})`), "live-sessions.cloud-obs-session.node", { instance_id: instanceId });
    return { out: { ok: false, reason: "obs_unreachable" }, instanceId };
  }
  return { out: { ok: true, wsUrl: nodeWsUrl(apiUrl, instanceId, answer.ticket) }, instanceId };
}
