import { type NodeTokenInput, signNodeToken } from "@repo/node-token";
import { supabase } from "@repo/supabase";
import { listUserInstanceNodes, type UserInstanceNode } from "@repo/supabase/queries/obs-nodes/instances";
import { reportThrottled } from "@/lib/report-throttled";
import { accountHasLiveAccess, accountMayKeepSessions } from "@/modules/live-sessions/access";

// How rest-api reaches a streamer's Cloud OBS for the phone app: which instance,
// and one call to its node, with a node token that rest-api signs for that
// instance and that one action. The token goes to the node only, never into an
// answer, a log or a report.

/** What the Cloud OBS routes reach outside this module. Tests swap it. */
export interface CloudObsDeps {
  /** The user's own instances. Throws when they can't be read. */
  listInstances: (userId: string) => Promise<UserInstanceNode[]>;
  /** Whether the user may start their instance. Throws when it can't be read. */
  hasAccess: (userId: string) => Promise<boolean>;
  /** Whether the user may control a running one, also with a past_due plan. Throws when it can't be read. */
  mayControl: (userId: string) => Promise<boolean>;
  sign: (input: NodeTokenInput) => Promise<string>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

export const cloudObsDeps: CloudObsDeps = {
  listInstances: (userId) => listUserInstanceNodes(supabase, userId),
  hasAccess: accountHasLiveAccess,
  mayControl: accountMayKeepSessions,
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

export interface NodeAnswer {
  status: number;
  /** null when it isn't JSON, or longer than MAX_ANSWER_BYTES. */
  body: unknown;
  retryAfter: string | null;
}

interface NodeCall<Result> {
  instance: UserInstanceNode;
  userId: string;
  scope: "instances:control" | "obs:command";
  /** Under the node's address. */
  path: string;
  signal: AbortSignal;
  /**
   * What the node's answer means. null when it isn't one the node gives here:
   * a fault, or a page from what stands in front of the node. That is reported.
   */
  read: (answer: NodeAnswer) => Result | null;
}

export type NodeCallResult<Result> =
  | { ok: true; result: Result }
  /**
   * not_configured: rest-api has no key to sign with. gave_up: `signal` ended the
   * call, and the node may go on with it. unreachable: the node wasn't asked, or
   * gave no answer of its own.
   */
  | { ok: false; reason: "not_configured" | "gave_up" | "unreachable" };

/** Room for every answer of a node that is read here: a ticket, or a refusal with its code. */
const MAX_ANSWER_BYTES = 16 * 1024;

async function readJson(res: Response): Promise<unknown> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      size += part.value.byteLength;
      if (size > MAX_ANSWER_BYTES) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch {
    return null;
  }
}

/** One POST to the node of an instance. Never throws. */
export async function callNode<Result>(deps: CloudObsDeps, call: NodeCall<Result>): Promise<NodeCallResult<Result>> {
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
  // Nothing was sent yet, so the node won't go on with it.
  if (call.signal.aborted) return { ok: false, reason: "unreachable" };
  let answer: NodeAnswer;
  try {
    const res = await deps.fetch(url.href, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: call.signal,
    });
    answer = { status: res.status, body: await readJson(res), retryAfter: res.headers.get("Retry-After") };
  } catch (err) {
    if (call.signal.aborted) return { ok: false, reason: "gave_up" };
    report(`no answer (${(err as { code?: string }).code ?? (err as Error).name})`);
    return { ok: false, reason: "unreachable" };
  }
  const result = call.read(answer);
  if (result !== null) return { ok: true, result };
  const { status } = answer;
  report(`it ${status >= 500 ? "failed" : status >= 400 ? "refused" : "gave no usable answer"} (${status})`);
  return { ok: false, reason: "unreachable" };
}
