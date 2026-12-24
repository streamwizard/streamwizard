import {
  NODE_DEADLINE_MS,
  type ObsCommand,
  type ObsCommandBody,
  obsCommandBodySchema,
  type ObsCommandResult,
} from "@repo/obs-node-contract/command";
import OBSWebSocket from "obs-websocket-js";
import { instanceTarget, OBS_WS_PORT_INTERNAL } from "@/clients/docker";
import { getInstanceSecrets } from "@/services/cache/instance-secrets-cache";
import { debug, log } from "@/utils/logger";
import type { Instance } from "@/types";

// The app's scoped obs-websocket (SWIRL-431, services/proxy/obs-scoped.ts) only
// lists and switches scenes; a leaked ticket must not stop the stream or toggle
// sources.
export const TOKEN_ALLOWED_REQUESTS: ReadonlySet<string> = new Set(["GetSceneList", "SetCurrentProgramScene"]);
// obs-websocket EventSubscription mask for that socket: Scenes (1 << 2) only.
// Grows together with TOKEN_ALLOWED_REQUESTS (Inputs events carry source settings).
export const ALLOWED_EVENT_SUBSCRIPTIONS = 4;

/**
 * One deadline for the whole batch: its wait for earlier ones, the connect and
 * every answer. Below the callers' own timeouts (rest-api 7 s, workflow engine
 * 10 s), so they hear from us before they give up. A caller with less time left
 * says so (`budget_ms`). An object so tests can shorten it.
 */
export const obsBatch = { deadlineMs: NODE_DEADLINE_MS };

/** When a batch that arrived at `receivedAt` has to be done (epoch ms). */
export function batchDeadline(budgetMs: number | undefined, receivedAt = Date.now()): number {
  return receivedAt + Math.min(obsBatch.deadlineMs, budgetMs ?? obsBatch.deadlineMs);
}

export class ObsCommandError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 409 | 502 | 504,
  ) {
    super(message);
  }
}

// One in-flight execution per instance: two rapid switch decisions must not
// race two obs-websocket handshakes against the same container. Later calls
// chain behind the earlier one regardless of its outcome.
const inFlight = new Map<string, Promise<unknown>>();

function serialize<T>(instanceId: string, task: () => Promise<T>): Promise<T> {
  const prev = inFlight.get(instanceId) ?? Promise.resolve();
  const run = prev.then(task, task);
  const guard = run.then(
    () => undefined,
    () => undefined,
  );
  inFlight.set(instanceId, guard);
  guard.then(() => {
    if (inFlight.get(instanceId) === guard) inFlight.delete(instanceId);
  });
  return run;
}

export function parseObsCommandBody(body: unknown): ObsCommandBody {
  const parsed = obsCommandBodySchema.safeParse(body);
  if (!parsed.success) throw new ObsCommandError("Invalid or not allowed OBS commands", 400);
  return parsed.data;
}

/** What OBS says is on air; a part it leaves out is null. */
async function sceneOnAir(call: (request: string) => Promise<unknown>): Promise<{ uuid: string | null; name: string | null }> {
  const scene = (await call("GetCurrentProgramScene")) as Record<string, unknown> | undefined;
  const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
  // obs-websocket 5.3 and later use the short names.
  return {
    uuid: text(scene?.sceneUuid) ?? text(scene?.currentProgramSceneUuid),
    name: text(scene?.sceneName) ?? text(scene?.currentProgramSceneName),
  };
}

// Connect-per-call on purpose: switches are rare (a few per stream) and the
// handshake is <50ms on the instance network, while a pooled socket would need container
// restart/stop lifecycle handling for no measurable win. All commands in one
// batch ride a single connection so "switch scene + toggle warning source"
// stays atomic-ish.
//
// A command with only_if_scene_in asks OBS for the scene on air right before it
// runs, over the same connection. obs-websocket has no conditional request, so
// that is as close as it gets: a few milliseconds.
export async function executeObsCommands(
  instance: Instance,
  commands: ObsCommand[],
  deadlineAt = batchDeadline(undefined),
): Promise<ObsCommandResult[]> {
  if (instance.status !== "running") {
    throw new ObsCommandError(`Instance is not running (status: ${instance.status})`, 409);
  }
  let password: string | null;
  try {
    password = (await getInstanceSecrets(instance.id)).obs_ws_password;
  } catch (err) {
    throw new ObsCommandError(`Could not load the instance's OBS WebSocket password: ${(err as Error).message}`, 502);
  }
  if (!password) {
    throw new ObsCommandError("Instance is missing OBS WebSocket password", 502);
  }
  const url = `ws://${instanceTarget(instance.container_name, OBS_WS_PORT_INTERNAL)}`;

  return serialize(instance.id, async () => {
    const msLeft = deadlineAt - Date.now();
    if (msLeft <= 0) throw new ObsCommandError("No time left for these commands, nothing was sent", 504);

    const obs = new OBSWebSocket();
    // obs-websocket-js never settles a call whose connection closed, so every
    // wait races this: the deadline, or OBS closing the connection.
    const gone = new AbortController();
    const lost = new Promise<never>((_, reject) => {
      gone.signal.addEventListener("abort", () => reject(gone.signal.reason));
    });
    lost.catch(() => {});
    const timer = setTimeout(() => gone.abort(new Error("obs-websocket timeout")), msLeft);

    try {
      try {
        await Promise.race([obs.connect(url, password, { rpcVersion: 1 }), lost]);
      } catch (err) {
        throw new ObsCommandError(`obs-websocket connect failed: ${(err as Error).message}`, 502);
      }
      obs.once("ConnectionClosed", () => gone.abort(new Error("obs-websocket connection closed")));

      const call = (request: string, params?: ObsCommand["params"]): Promise<unknown> =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        Promise.race([obs.call(request as any, params as any), lost]);

      const results: ObsCommandResult[] = [];
      for (const cmd of commands) {
        if (gone.signal.aborted) {
          results.push({ ok: false, error: "skipped" });
          continue;
        }
        let sent = false;
        try {
          if (cmd.only_if_scene_in) {
            const onAir = await sceneOnAir(call);
            if (onAir.uuid === null || !cmd.only_if_scene_in.includes(onAir.uuid)) {
              results.push({ ok: false, error: "scene_guard", current_scene: onAir });
              continue;
            }
          }
          sent = true;
          results.push({ ok: true, response: (await call(cmd.request, cmd.params)) ?? {} });
        } catch (err) {
          if (gone.signal.aborted) {
            log("warn", "obs command got no answer", { instanceId: instance.id, request: cmd.request, error: (err as Error).message });
            results.push({ ok: false, error: sent ? "timeout" : "skipped" });
            continue;
          }
          // OBSWebSocketError carries the numeric request status; other errors have no (numeric) code.
          const code = (err as { code?: unknown }).code;
          results.push({ ok: false, error: (err as Error).message, ...(typeof code === "number" ? { code } : {}) });
        }
      }
      debug("obs-command", `executed ${commands.length} command(s) on ${instance.container_name}`);
      return results;
    } finally {
      clearTimeout(timer);
      // Not awaited: a hung OBS doesn't confirm the close (that takes 30 s), and the next command must not wait for it.
      obs.disconnect().catch((err) => {
        log("warn", "obs-websocket disconnect failed", { instanceId: instance.id, error: (err as Error).message });
      });
    }
  });
}
