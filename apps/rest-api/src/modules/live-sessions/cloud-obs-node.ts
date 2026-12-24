import { type NodeTokenInput, signNodeToken } from "@repo/node-token";
import { supabase } from "@repo/supabase";
import { listUserInstanceNodes, type UserInstanceNode } from "@repo/supabase/queries/obs-nodes/instances";
import { reportThrottled } from "@/lib/report-throttled";
import { accountHasLiveAccess } from "@/modules/live-sessions/access";

// How rest-api reaches a streamer's Cloud OBS for the phone app: which instance,
// and one call to its node, with a node token that rest-api signs for that
// instance and that one action. The token goes to the node only, never into an
// answer, a log or a report.

/** What the Cloud OBS routes reach outside this module. Tests swap it. */
export interface CloudObsDeps {
  /** The user's own instances. Throws when they can't be read. */
  listInstances: (userId: string) => Promise<UserInstanceNode[]>;
  /** Throws when it can't be read. */
  hasAccess: (userId: string) => Promise<boolean>;
  sign: (input: NodeTokenInput) => Promise<string>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

export const cloudObsDeps: CloudObsDeps = {
  listInstances: (userId) => listUserInstanceNodes(supabase, userId),
  hasAccess: accountHasLiveAccess,
  sign: signNodeToken,
  fetch: (url, init) => fetch(url, init),
};

/** The one with any of these statuses that changed last: a user can have instances on several nodes. */
export function latestInstance(instances: UserInstanceNode[], statuses: string[]): UserInstanceNode | undefined {
  return instances
    .filter((instance) => statuses.includes(instance.status))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
}

/** `path` under a node's http(s) address, without what else that address may hold. null when it isn't one. */
export function nodeUrl(apiUrl: string | null, path: string): URL | null {
  const base = apiUrl ? URL.parse(apiUrl) : null;
  if (base?.protocol !== "https:" && base?.protocol !== "http:") return null;
  return new URL(`${base.origin}${base.pathname.replace(/\/+$/, "")}${path}`);
}

interface NodeCall {
  instance: UserInstanceNode;
  userId: string;
  scope: "instances:control" | "obs:command";
  /** Under the node's address. */
  path: string;
  signal: AbortSignal;
  /** The statuses that aren't a fault. Any other one is reported. */
  expected: number[];
}

export type NodeAnswer =
  /** `body` is null when it isn't JSON. */
  | { ok: true; status: number; body: unknown; retryAfter: string | null }
  /** not_configured: rest-api has no key to sign with. gave_up: `signal` ended the call. */
  | { ok: false; reason: "not_configured" | "gave_up" | "unreachable" };

/** One POST to the node of an instance. Never throws. */
export async function callNode(deps: CloudObsDeps, call: NodeCall): Promise<NodeAnswer> {
  const { instance, userId, scope } = call;
  // Its own words, not the error's: that one can quote the key or the address.
  const report = (problem: string) =>
    reportThrottled(new Error(`cloud obs node, ${scope}: ${problem}`), "live-sessions.cloud-obs-node", {
      userId,
      instanceId: instance.id,
      nodeId: instance.nodeId,
    });

  const url = nodeUrl(instance.apiUrl, call.path);
  if (!url) {
    report("it has no http(s) api_url");
    return { ok: false, reason: "unreachable" };
  }
  let token: string;
  try {
    token = await deps.sign({ nodeId: instance.nodeId, userId, scope, instanceId: instance.id, role: "user" });
  } catch {
    report("NODE_TOKEN_SIGNING_JWK is missing, unreadable or another app's key");
    return { ok: false, reason: "not_configured" };
  }
  try {
    const res = await deps.fetch(url.href, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: call.signal,
    });
    if (!call.expected.includes(res.status)) report(`it ${res.status < 500 ? "refused" : "failed"} (${res.status})`);
    const body: unknown = await res.json().catch(() => null);
    return { ok: true, status: res.status, body, retryAfter: res.headers.get("Retry-After") };
  } catch (err) {
    if (call.signal.aborted) return { ok: false, reason: "gave_up" };
    report(`no answer (${(err as { code?: string }).code ?? (err as Error).name})`);
    return { ok: false, reason: "unreachable" };
  }
}
