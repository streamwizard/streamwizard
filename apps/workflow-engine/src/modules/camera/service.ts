import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { z } from "zod";
import type { ControlEvent } from "@/modules/control/feed";
import type { CounterStore } from "@/modules/limits/rate";
import { type CameraWatcherDeps, createCameraWatcher } from "./watcher";

/**
 * The camera watcher with its copy in Redis, its one-second tick, and errors
 * reported once an hour per kind: stats arrive every second per camera, so a
 * problem would otherwise report itself just as often.
 */

/** Every replica sees a moment within a second or two of the others; the next one of its kind is at least 5 s away. */
const CLAIM_SECONDS = 4;

const StoredCameraSchema = z.object({
  seenAt: z.number(),
  awaySince: z.number().nullable(),
  // A copy from before these were stored doesn't have them.
  sessionId: z.string().optional(),
  toldLost: z.array(z.string()).optional(),
  toldLow: z.array(z.string()).optional(),
});

export function createCameraService(store: Pick<CounterStore, "get" | "set">, deps: Pick<CameraWatcherDeps, "triggers" | "channelId" | "queue" | "sessionEndedAt" | "cameraOfSession">) {
  const replica = crypto.randomUUID();
  const watcher = createCameraWatcher({
    ...deps,
    load: async (userId, cameraId) => {
      const stored = await store.get(`wf:camera:${userId}:${cameraId}`);
      return stored === null ? null : StoredCameraSchema.parse(JSON.parse(stored));
    },
    save: async (userId, cameraId, camera, seconds) => void (await store.set(`wf:camera:${userId}:${cameraId}`, JSON.stringify(camera), "EX", String(seconds))),
    claim: async (moment) => {
      const key = `wf:camera-told:${moment}`;
      if ((await store.set(key, replica, "EX", String(CLAIM_SECONDS), "NX")) !== null) return true;
      // Ours already: telling it failed, and this is the next try.
      return (await store.get(key)) === replica;
    },
  });

  const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });
  function guarded(action: string, work: Promise<void>, userId?: string): void {
    work.catch((error) => {
      if (allowReport(`${action} ${errorFingerprint(error)}`)) reportError(error, `camera.${action}`, userId ? { userId } : {});
    });
  }

  let timer: ReturnType<typeof setInterval> | null = null;
  return {
    handle(event: Extract<ControlEvent, { type: `streamwizard.${string}` }>): void {
      if (event.type === "streamwizard.ingest_stats") guarded("stats", watcher.onStats(event.userId, event.payload), event.userId);
      else guarded("session_ended", watcher.onSessionEnded(event.userId, event.payload.session_id), event.userId);
    },
    start(): void {
      timer ??= setInterval(() => guarded("tick", watcher.tick()), 1000);
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export type CameraService = ReturnType<typeof createCameraService>;
