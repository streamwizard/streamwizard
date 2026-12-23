import OBSWebSocket from "obs-websocket-js";
import { instanceTarget, OBS_WS_PORT_INTERNAL } from "@/clients/docker";
import { getInstanceSecrets } from "@/services/cache/instance-secrets-cache";
import { debug, log } from "@/utils/logger";
import type { Instance } from "@/types";

// Only the requests the auto-switcher and workflows need. Everything else is rejected
// even though the caller is trusted — the blast radius of a leaked service
// key stays "can switch scenes", not "can reconfigure OBS".
const ALLOWED_REQUESTS = new Set([
  "SetCurrentProgramScene",
  "GetCurrentProgramScene",
  "GetSceneList",
  "GetSceneItemList",
  "GetGroupSceneItemList",
  "SetSceneItemEnabled",
  "GetStreamStatus",
  "StopStream",
]);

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
 * 10 s), so they hear from us before they give up. An object so tests can
 * shorten it.
 */
export const obsBatch = { deadlineMs: 5_000 };

export interface ObsCommand {
  request: string;
  params?: Record<string, unknown>;
}

export interface ObsCommandResult {
  ok: boolean;
  response?: unknown;
  /** OBS's own text, "timeout" (no answer came, OBS may still have done it) or "skipped" (never sent). */
  error?: string;
  /** obs-websocket request status code (e.g. 600 ResourceNotFound) when OBS refused the request. */
  code?: number;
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

export function validateObsCommands(commands: unknown): ObsCommand[] {
  if (!Array.isArray(commands) || commands.length === 0 || commands.length > 10) {
    throw new ObsCommandError("commands must be a non-empty array (max 10)", 400);
  }
  return commands.map((cmd) => {
    if (typeof cmd?.request !== "string" || !ALLOWED_REQUESTS.has(cmd.request)) {
      throw new ObsCommandError(`request not allowed: ${String(cmd?.request)}`, 400);
    }
    if (cmd.params !== undefined && (typeof cmd.params !== "object" || cmd.params === null || Array.isArray(cmd.params))) {
      throw new ObsCommandError(`params must be an object on ${cmd.request}`, 400);
    }
    return { request: cmd.request, params: cmd.params as Record<string, unknown> | undefined };
  });
}

// Connect-per-call on purpose: switches are rare (a few per stream) and the
// handshake is <50ms on the instance network, while a pooled socket would need container
// restart/stop lifecycle handling for no measurable win. All commands in one
// batch ride a single connection so "switch scene + toggle warning source"
// stays atomic-ish.
export async function executeObsCommands(instance: Instance, commands: ObsCommand[]): Promise<ObsCommandResult[]> {
  if (instance.status !== "running") {
    throw new ObsCommandError(`Instance is not running (status: ${instance.status})`, 409);
  }
  const deadlineAt = Date.now() + obsBatch.deadlineMs;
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
    if (msLeft <= 0) throw new ObsCommandError("OBS was busy with earlier commands, nothing was sent", 504);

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

      const results: ObsCommandResult[] = [];
      for (const cmd of commands) {
        if (gone.signal.aborted) {
          results.push({ ok: false, error: "skipped" });
          continue;
        }
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const response = await Promise.race([obs.call(cmd.request as any, cmd.params as any), lost]);
          results.push({ ok: true, response: response ?? {} });
        } catch (err) {
          if (gone.signal.aborted) {
            log("warn", "obs command got no answer", { instanceId: instance.id, request: cmd.request, error: (err as Error).message });
            results.push({ ok: false, error: "timeout" });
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
