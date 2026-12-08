import { signNodeToken, type NodeTokenInput } from "@repo/node-token";
import { reportError } from "@repo/sentry";
import { TokenBucketLimiter } from "@/lib/token-bucket";
import { listUserInstances, type StartInstanceRow } from "@/modules/live-sessions/cloud-obs";
import type { CloudObsCommand } from "@/modules/live-sessions/schemas";

// POST /api/live/cloud-obs/commands (SWIRL-419): the phone's one OBS control path. rest-api checks
// the user owns a running instance, signs a 60 s obs:command node token and calls the node's
// POST /obs/instances/:id/command. The token, the node URL and the OBS password never reach the phone.

/** Scene taps: about 5 a second per user, 10 at once. */
const commands = new TokenBucketLimiter({ ratePerSecond: 5, burst: 10 });
/** obs-websocket answers in milliseconds; a node that takes longer than this is unreachable for the phone. */
const NODE_COMMAND_TIMEOUT_MS = 10 * 1000;

/** Tests only. */
export function resetCloudObsCommandLimits(): void {
  commands.clear();
}

export type CloudObsCommandResult =
  | { ok: true; body: ListScenesBody | { ok: true; sceneUuid: string } }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  | { ok: false; reason: "no_instance" | "not_running" | "unknown_scene" | "obs_refused" | "obs_unreachable" | "failed" };

interface ListScenesBody {
  currentSceneUuid: string | null;
  scenes: { uuid: string; name: string }[];
}

export interface CloudObsCommandDeps {
  listInstances: (userId: string) => Promise<StartInstanceRow[]>;
  sign: (input: NodeTokenInput) => Promise<string>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

const defaultDeps: CloudObsCommandDeps = { listInstances: listUserInstances, sign: signNodeToken, fetch: (url, init) => fetch(url, init) };

type NodeResult = { ok: true; response?: unknown } | { ok: false; error?: unknown; code?: unknown };

/** obs-websocket RequestStatus.ResourceNotFound. */
const OBS_RESOURCE_NOT_FOUND = 600;
type NodeCall = { results: NodeResult[] } | { status: number } | { error: string };

function nodeRequest(command: CloudObsCommand): { request: string; params?: Record<string, unknown> } {
  if (command.command === "switch_scene") return { request: "SetCurrentProgramScene", params: { sceneUuid: command.sceneUuid } };
  return { request: "GetSceneList" };
}

async function callNode(deps: CloudObsCommandDeps, url: string, token: string, command: CloudObsCommand): Promise<NodeCall> {
  try {
    const res = await deps.fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ commands: [nodeRequest(command)] }),
      redirect: "error",
      signal: AbortSignal.timeout(NODE_COMMAND_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { status: res.status };
    }
    const body = (await res.json().catch(() => null)) as { results?: unknown } | null;
    return Array.isArray(body?.results) ? { results: body.results as NodeResult[] } : { status: 502 };
  } catch (err) {
    return { error: (err as Error)?.name ?? "error" };
  }
}

/** GetSceneList's answer to the phone's shape, in the order the OBS UI shows (obs-websocket lists it bottom-up). */
export function toSceneList(response: unknown): ListScenesBody | null {
  const r = response as { currentProgramSceneUuid?: unknown; scenes?: unknown } | null;
  if (!r || !Array.isArray(r.scenes)) return null;
  const scenes = (r.scenes as { sceneUuid?: unknown; sceneName?: unknown }[])
    .filter((s) => typeof s?.sceneUuid === "string" && typeof s?.sceneName === "string")
    .map((s) => ({ uuid: s.sceneUuid as string, name: s.sceneName as string }))
    .reverse();
  return { currentSceneUuid: typeof r.currentProgramSceneUuid === "string" ? r.currentProgramSceneUuid : null, scenes };
}

export async function runCloudObsCommand(userId: string, command: CloudObsCommand, deps: CloudObsCommandDeps = defaultDeps): Promise<CloudObsCommandResult> {
  const wait = commands.take(`user:${userId}`);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };

  const result = await run(userId, command, deps);
  const instanceId = "instanceId" in result ? result.instanceId : null;
  console.log(`[live-sessions] cloud obs command user=${userId} instance=${instanceId ?? "-"} command=${command.command} result=${result.out.ok ? "ok" : result.out.reason}`);
  return result.out;
}

async function run(userId: string, command: CloudObsCommand, deps: CloudObsCommandDeps): Promise<{ out: CloudObsCommandResult; instanceId?: string }> {
  let rows: StartInstanceRow[];
  try {
    rows = await deps.listInstances(userId);
  } catch (err) {
    reportError(err, "live-sessions.cloud-obs-commands", { user_id: userId });
    return { out: { ok: false, reason: "failed" } };
  }
  // Owner only: listInstances returns the user's own rows (moderators: SWIRL-61).
  if (rows.length === 0) return { out: { ok: false, reason: "no_instance" } };
  const instance = rows.filter((r) => r.status === "running").sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0];
  if (!instance) return { out: { ok: false, reason: "not_running" } };
  const instanceId = instance.id;

  const node = Array.isArray(instance.obs_nodes) ? instance.obs_nodes[0] : instance.obs_nodes;
  if (!node?.api_url) {
    reportError(new Error("cloud obs node has no api_url"), "live-sessions.cloud-obs-commands", { instance_id: instanceId });
    return { out: { ok: false, reason: "obs_unreachable" }, instanceId };
  }

  let token: string;
  try {
    token = await deps.sign({ nodeId: instance.node_id, userId, scope: "obs:command", instanceId, role: "user" });
  } catch (err) {
    reportError(err, "live-sessions.cloud-obs-commands: signing key");
    return { out: { ok: false, reason: "obs_unreachable" }, instanceId };
  }

  const answer = await callNode(deps, `${node.api_url.replace(/\/+$/, "")}/obs/instances/${instanceId}/command`, token, command);
  if ("error" in answer) return { out: { ok: false, reason: "obs_unreachable" }, instanceId };
  if ("status" in answer) {
    if (answer.status === 404) return { out: { ok: false, reason: "no_instance" }, instanceId };
    if (answer.status === 409) return { out: { ok: false, reason: "not_running" }, instanceId };
    if (answer.status !== 502) reportError(new Error(`cloud obs node command failed (${answer.status})`), "live-sessions.cloud-obs-commands: node", { instance_id: instanceId });
    return { out: { ok: false, reason: "obs_unreachable" }, instanceId };
  }

  const first = answer.results[0];
  if (!first) return { out: { ok: false, reason: "obs_unreachable" }, instanceId };
  if (!first.ok) {
    // OBS has no such scene: deleted or renamed since the phone listed it.
    if (command.command === "switch_scene" && first.code === OBS_RESOURCE_NOT_FOUND) return { out: { ok: false, reason: "unknown_scene" }, instanceId };
    return { out: { ok: false, reason: "obs_refused" }, instanceId };
  }
  if (command.command === "switch_scene") return { out: { ok: true, body: { ok: true, sceneUuid: command.sceneUuid } }, instanceId };
  const list = toSceneList(first.response);
  return { out: list ? { ok: true, body: list } : { ok: false, reason: "obs_unreachable" }, instanceId };
}
