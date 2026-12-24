import { docker, isApiStopping } from "@/clients/docker";
import { getInstanceByIdAdmin } from "@/clients/streamwizard-api/instances";
import { attachInstance, detachInstance } from "@/services/obs/obs-event-listener";
import { handleGpuXserverEvent } from "@/services/docker/gpu-recovery";
import { adoptOrRemoveContainer } from "@/services/docker/adopt";
import { handleContainerDeath } from "@/services/docker/container-death";
import { UNKNOWN_EXIT_CODE } from "@/services/docker/container-exit";
import { dockerEventTime } from "@/services/docker/event-time";
import { log } from "@/utils/logger";
import { instanceIdFromContainerName } from "@/utils/container-name";
import { isPeer, peersFromEnv, rejoinInstanceNetworks } from "@/clients/instance-network";

const EVENT_RECONNECT_DELAY_MS = 5000;

const EVENT_HANDLERS = [
  { name: "gpu-xserver recovery", handle: handleGpuXserverEvent },
  { name: "container die", handle: handleContainerDieEvent },
  { name: "container start", handle: handleContainerStartEvent },
  { name: "obs scene watch", handle: handleObsSceneWatchEvent },
  { name: "instance network rejoin", handle: handlePeerStartEvent },
];

// Live counterpart to reconcileContainers: subscribes to Docker's event
// stream so a container that dies between reconciliation runs (crash, OOM
// kill, manual `docker stop` outside the API) updates the DB immediately
// instead of waiting for the next restart. Also watches gpu-xserver's own
// die/start events to auto-resume instances that crashed because of it (see
// services/docker/gpu-recovery.ts). Reconnects on stream errors/EOF since a
// dropped connection would otherwise silently stop all live updates.
//
// `since` (ms) makes Docker replay what happened while the stream was down. It
// includes the last event seen, so every handler must be safe to run twice.
export function startEventListener(since = Date.now()): void {
  let resumeFrom = since;
  const reconnect = () => setTimeout(() => startEventListener(resumeFrom), EVENT_RECONNECT_DELAY_MS);

  docker.getEvents(
    { since: since / 1000, filters: JSON.stringify({ type: ["container"], event: ["die", "start"] }) },
    (err, stream) => {
      if (err || !stream) {
        log("error", "failed to attach docker event listener, retrying", {
          error: err?.message,
          retryMs: EVENT_RECONNECT_DELAY_MS,
        });
        reconnect();
        return;
      }

      log("info", "docker event listener attached");

      // Docker writes one JSON event per line, but a chunk can end mid-line.
      let unfinishedLine = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        const lines = (unfinishedLine + chunk).split("\n");
        unfinishedLine = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim()) resumeFrom = handleEventLine(line) ?? resumeFrom;
        }
      });

      stream.on("error", (streamErr: Error) => {
        log("warn", "docker event stream errored, reconnecting", {
          error: streamErr.message,
          retryMs: EVENT_RECONNECT_DELAY_MS,
        });
        reconnect();
      });

      stream.on("end", () => {
        log("warn", "docker event stream ended, reconnecting", { retryMs: EVENT_RECONNECT_DELAY_MS });
        reconnect();
      });
    }
  );
}

// Hands one event to every handler and returns when it happened, or null when
// the line can't be read.
function handleEventLine(line: string): number | null {
  let happenedAt: number;
  try {
    happenedAt = dockerEventTime(JSON.parse(line));
  } catch (e) {
    log("error", "unreadable docker event skipped", { error: (e as Error).message });
    return null;
  }
  for (const { name, handle } of EVENT_HANDLERS) {
    handle(line).catch((e) => log("error", `${name} event handling failed`, { error: e?.message ?? String(e) }));
  }
  return happenedAt;
}

// Attaches/detaches the scene listener (services/obs/obs-event-listener.ts) as
// instance containers come and go. Deliberately its own handler rather than a
// branch inside handleContainerDieEvent: that one early-returns for containers
// marked via markApiStopping, so a detach placed there would leak a live socket
// on every ordinary /stop and /delete. Detaching is safe whoever initiated it.
async function handleObsSceneWatchEvent(rawLine: string): Promise<void> {
  const event = JSON.parse(rawLine);
  if (event.Action !== "start" && event.Action !== "die") return;

  // Container names are `obs-instance-${instanceId}`, so a detach needs no DB
  // round trip. Anything else (this manager's own container included) is ignored.
  const instanceId = instanceIdFromContainerName(event.Actor?.Attributes?.name ?? "");
  if (!instanceId) return;

  if (event.Action === "die") {
    detachInstance(instanceId);
    return;
  }

  // "start" fires well before OBS is listening (entrypoint.sh waits on Xorg
  // first); the listener's own backoff absorbs that.
  const instance = await getInstanceByIdAdmin(instanceId);
  if (!instance) return;
  attachInstance(instance, { justStarted: true });
}

// A recreated manager or shared container (rest-api, ingest) is on none of the
// per-instance networks any more: join it to all of them again.
export async function handlePeerStartEvent(rawLine: string): Promise<void> {
  const event = JSON.parse(rawLine);
  if (event.Action !== "start" || !event.Actor?.ID) return;
  const peers = peersFromEnv();
  if (!isPeer(peers, { Id: event.Actor.ID, Names: [event.Actor.Attributes?.name ?? ""] })) return;
  await rejoinInstanceNetworks(docker, peers);
}

// A start the API did not do (row has no container_id): an out-of-band
// `docker restart`. API starts write container_id first, so they are left alone.
export async function handleContainerStartEvent(rawLine: string): Promise<void> {
  const event = JSON.parse(rawLine);
  if (event.Action !== "start") return;

  const instanceId = instanceIdFromContainerName(event.Actor?.Attributes?.name ?? "");
  const containerId: string | undefined = event.Actor?.ID;
  if (!instanceId || !containerId || isApiStopping(containerId)) return;

  const instance = await getInstanceByIdAdmin(instanceId);
  if (!instance || instance.container_id) return;
  await adoptOrRemoveContainer(instance, containerId, "start_event");
}

export async function handleContainerDieEvent(rawLine: string): Promise<void> {
  const event = JSON.parse(rawLine);
  // The event stream also carries "start" events (for gpu-xserver
  // recovery, see handleGpuXserverEvent/startEventListener) -- this handler
  // only cares about "die".
  if (event.Action !== "die") return;

  if (!instanceIdFromContainerName(event.Actor?.Attributes?.name ?? "")) return;

  const containerId: string | undefined = event.Actor?.ID;
  if (!containerId) return;

  await handleContainerDeath(containerId, {
    exitCode: Number(event.Actor?.Attributes?.exitCode ?? UNKNOWN_EXIT_CODE),
    diedAt: dockerEventTime(event),
  });
}
