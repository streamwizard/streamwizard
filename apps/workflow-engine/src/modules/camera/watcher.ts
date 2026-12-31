import type { ActiveWorkflowTrigger } from "@repo/supabase/queries/workflows/triggers";
import { cameraBack, cameraBitrateLow, cameraLost, LOW_BITRATE_MAX_SECONDS } from "@repo/workflows/catalog/camera";
import { CAMERA_AWAY_MAX_SECONDS, type NeutralEvent, type NeutralEventOf } from "@repo/workflows/events/types";
import { cutText } from "@repo/workflows/lib/text";
import { type EventJob, eventJobId } from "@repo/workflows/queues";
import { averageKbps, type BitrateSample, type CameraSample, hasVideo } from "./health";

/**
 * Turns the live stats of every camera into the four camera events: connected,
 * lost, back, bitrate low. Each trigger has its own times and limit, so an
 * event is aimed at one workflow (the job's `workflowId`).
 *
 * What it knows of a camera is in memory, with a copy in Redis: after a
 * restart of the engine a camera that was already on isn't "connected" again,
 * and an outage goes on where it was.
 */

const FORGET_MS = CAMERA_AWAY_MAX_SECONDS * 1000;
/** The copy in Redis is refreshed this often while video comes in. */
const SAVE_EVERY_MS = 60_000;
/** Samples come every second. After a longer silence we don't know when the video stopped, only that it did. */
const BLIND_MS = 15_000;
/** A bitrate has to get this much over the limit before it can be low again, so hovering around it isn't news. */
const RECOVERED = 1.2;

type CameraEventType = Extract<NeutralEvent["type"], `camera.${string}`>;

/** The copy of a camera kept across restarts. Copies of an older engine only have the two times. */
export type StoredCamera = { seenAt: number; awaySince: number | null; sessionId?: string; toldLost?: string[]; toldLow?: string[] };

/** That a camera connected or came back. `awayMs` is null for one we didn't know, `told` the workflows that heard it. */
type News = { at: number; awayMs: number | null; told: Set<string> };

type Camera = {
  userId: string;
  id: string;
  name: string;
  /** The session its video comes from. A reconnect opens a new one, often before the old one ends. */
  sessionId: string;
  /** The last sample with video. */
  seenAt: number;
  /** When the video stopped, while it's gone. */
  awaySince: number | null;
  savedAt: number;
  /** When we last asked whether its session ended. */
  checkedAt: number;
  bitrates: BitrateSample[];
  /** Not told to every workflow yet. */
  news: News | null;
  /** Workflows that heard about this outage. */
  toldLost: Set<string>;
  /** Workflows that heard about the low bitrate, until it recovers. */
  toldLow: Set<string>;
};

export type CameraWatcherDeps = {
  /** The user's switched-on workflows that start on this event (cached). */
  triggers(userId: string, eventType: string): Promise<ActiveWorkflowTrigger[]>;
  /** The user's Twitch channel, which Twitch steps act on. */
  channelId(userId: string): Promise<string | null>;
  load(userId: string, cameraId: string): Promise<StoredCamera | null>;
  save(userId: string, cameraId: string, camera: StoredCamera, seconds: number): Promise<void>;
  /** True for the first engine replica that asks, also when it asks again to retry: they all watch every camera. */
  claim(moment: string): Promise<boolean>;
  queue(job: EventJob, jobId: string): Promise<void>;
  /** When this session ended (epoch ms), or null while it may still be on. */
  sessionEndedAt(sessionId: string): Promise<number | null>;
  /** The camera (stream key) a session belongs to, or null when it isn't known. */
  cameraOfSession(sessionId: string): Promise<{ id: string; label: string | null } | null>;
  now?(): number;
};

function newCamera(from: Pick<Camera, "userId" | "id" | "sessionId" | "seenAt"> & { label?: string | null }): Camera {
  const { label, ...known } = from;
  return { ...known, name: cameraName(label), awaySince: null, savedAt: 0, checkedAt: 0, bitrates: [], news: null, toldLost: new Set(), toldLow: new Set() };
}

function cameraName(label?: string | null): string {
  return cutText(label?.trim() || "Your camera", 100);
}

/** Gone for good: when it returns, it connects anew. */
function isForgotten({ seenAt, awaySince }: Pick<Camera, "seenAt" | "awaySince">, at: number): boolean {
  return at - (awaySince ?? seenAt) > FORGET_MS + BLIND_MS;
}

export function createCameraWatcher(deps: CameraWatcherDeps) {
  const now = deps.now ?? Date.now;
  const cameras = new Map<string, Camera>();
  const loading = new Set<string>();
  /** Sessions without video that have no outage to go on with, and when we looked: they send a sample every second. */
  const noOutage = new Map<string, number>();

  /** `moment` makes the event's id: the same one when it is told again after a failure, so the queue drops a second copy. */
  async function tell<T extends CameraEventType>(camera: Camera, workflowId: string, type: T, data: Omit<NeutralEventOf<T>["data"], "camera">, moment = now()): Promise<void> {
    const at = now();
    // Twitch steps act on the owner's channel; without one linked there's nothing to run them on.
    const broadcasterId = await deps.channelId(camera.userId);
    if (!broadcasterId || !(await deps.claim(`${type}:${workflowId}:${camera.id}`))) return;
    const event = {
      type,
      provider: "streamwizard",
      id: `${type}-${workflowId}-${camera.id}-${moment}`,
      broadcasterId,
      occurredAt: new Date(at).toISOString(),
      data: { camera: camera.name, ...data },
    } as NeutralEventOf<T>;
    await deps.queue({ event, userId: camera.userId, chainDepth: 0, test: false, workflowId }, eventJobId(event));
  }

  async function save(camera: Camera): Promise<void> {
    camera.savedAt = now();
    const { seenAt, awaySince, sessionId } = camera;
    const copy = { seenAt, awaySince, sessionId, toldLost: [...camera.toldLost], toldLow: [...camera.toldLow] };
    await deps.save(camera.userId, camera.id, copy, CAMERA_AWAY_MAX_SECONDS + SAVE_EVERY_MS / 1000);
  }

  /** Says that it connected, or that it's back. */
  async function tellNews(camera: Camera): Promise<void> {
    const { news } = camera;
    if (!news) return;
    // Taken before, so the next sample doesn't tell it too; put back when it failed, so that one tries again.
    camera.news = null;
    const { at, awayMs, told } = news;
    try {
      if (awayMs === null || awayMs >= FORGET_MS) {
        for (const trigger of await deps.triggers(camera.userId, "camera.connected")) {
          if (told.has(trigger.workflow_id)) continue;
          await tell(camera, trigger.workflow_id, "camera.connected", {}, at);
          told.add(trigger.workflow_id);
        }
        return;
      }
      for (const trigger of await deps.triggers(camera.userId, "camera.back")) {
        const config = cameraBack.config.safeParse(trigger.config);
        if (!config.success || told.has(trigger.workflow_id) || awayMs < config.data.seconds * 1000) continue;
        await tell(camera, trigger.workflow_id, "camera.back", { awaySeconds: Math.round(awayMs / 1000) }, at);
        told.add(trigger.workflow_id);
      }
    } catch (error) {
      camera.news ??= news;
      throw error;
    }
  }

  async function tellLost(camera: Camera): Promise<void> {
    const since = camera.awaySince;
    for (const trigger of await deps.triggers(camera.userId, "camera.lost")) {
      // It can come back while the triggers load.
      if (since === null || camera.awaySince !== since) return;
      const config = cameraLost.config.safeParse(trigger.config);
      if (!config.success || camera.toldLost.has(trigger.workflow_id) || now() - since < config.data.seconds * 1000) continue;
      // Marked before, so the next tick doesn't tell it too; taken back when it failed, so that one tries again.
      camera.toldLost.add(trigger.workflow_id);
      try {
        await tell(camera, trigger.workflow_id, "camera.lost", {}, since);
      } catch (error) {
        if (camera.awaySince === since) camera.toldLost.delete(trigger.workflow_id);
        throw error;
      }
      await save(camera);
    }
  }

  async function tellLow(camera: Camera): Promise<void> {
    for (const trigger of await deps.triggers(camera.userId, "camera.bitrate_low")) {
      const config = cameraBitrateLow.config.safeParse(trigger.config);
      if (!config.success || camera.awaySince !== null) continue;
      const average = averageKbps(camera.bitrates, config.data.seconds, now());
      if (average === null) continue;
      if (average >= config.data.kbps * RECOVERED && camera.toldLow.delete(trigger.workflow_id)) await save(camera);
      if (average >= config.data.kbps || camera.toldLow.has(trigger.workflow_id)) continue;
      camera.toldLow.add(trigger.workflow_id);
      try {
        await tell(camera, trigger.workflow_id, "camera.bitrate_low", { kbps: Math.round(average) });
      } catch (error) {
        camera.toldLow.delete(trigger.workflow_id);
        throw error;
      }
      await save(camera);
    }
  }

  /** First video from a camera this engine doesn't know: new, or one it was watching before a restart. */
  async function meet(key: string, camera: Camera): Promise<void> {
    const stored = await deps.load(camera.userId, camera.id);
    const known = stored && camera.seenAt - stored.seenAt < FORGET_MS ? stored : null;
    camera.toldLow = new Set(known?.toldLow);
    const at = camera.seenAt;
    if (!known) camera.news = { at, awayMs: null, told: new Set() };
    else if (known.awaySince !== null) camera.news = { at, awayMs: at - known.awaySince, told: new Set() };
    cameras.set(key, camera);
    await save(camera);
    await tellNews(camera);
  }

  /** The video of a session stopped, and this engine doesn't know its camera: go on with what an engine before it stored. */
  async function goOnAway(userId: string, id: string, sessionId: string, label?: string | null): Promise<void> {
    const key = `${userId}:${id}`;
    if (cameras.has(key) || loading.has(key)) return;
    loading.add(key);
    try {
      const stored = await deps.load(userId, id);
      // While it was on, only the end of its own session counts: this can be the old one of a camera that reconnected.
      if (!stored?.sessionId || isForgotten(stored, now()) || (stored.awaySince === null && stored.sessionId !== sessionId)) {
        noOutage.set(sessionId, now());
        return;
      }
      const camera = newCamera({ userId, id, label, sessionId: stored.sessionId, seenAt: stored.seenAt });
      Object.assign(camera, { awaySince: stored.awaySince, toldLost: new Set(stored.toldLost), toldLow: new Set(stored.toldLow) });
      cameras.set(key, camera);
      await wentAway(camera);
    } finally {
      loading.delete(key);
    }
  }

  async function onStats(userId: string, sample: CameraSample): Promise<void> {
    const video = hasVideo(sample);
    if (video === null) return;
    const id = sample.stream_key_id ?? sample.session_id;
    const key = `${userId}:${id}`;
    const camera = cameras.get(key);
    const at = now();

    if (!video) {
      // The old session of a camera that already reconnected says nothing about the new one.
      if (camera?.sessionId === sample.session_id) await wentAway(camera);
      else if (!camera && !noOutage.has(sample.session_id)) await goOnAway(userId, id, sample.session_id, sample.label);
      return;
    }

    if (!camera) {
      if (loading.has(key)) return;
      loading.add(key);
      try {
        await meet(key, newCamera({ userId, id, label: sample.label, sessionId: sample.session_id, seenAt: at }));
      } finally {
        loading.delete(key);
      }
      return;
    }

    const awayMs = camera.awaySince === null ? null : at - camera.awaySince;
    const reconnected = camera.sessionId !== sample.session_id;
    Object.assign(camera, { name: cameraName(sample.label), sessionId: sample.session_id, seenAt: at, awaySince: null });
    if (sample.kbps !== undefined) {
      camera.bitrates.push({ at, kbps: sample.kbps });
      const from = at - (LOW_BITRATE_MAX_SECONDS + 2) * 1000;
      while (camera.bitrates[0] && camera.bitrates[0].at < from) camera.bitrates.shift();
    }
    // News that couldn't be told yet stays, unless this outage was longer.
    const untoldMs = camera.news ? (camera.news.awayMs ?? Infinity) : -1;
    if (awayMs !== null && awayMs > untoldMs) camera.news = { at, awayMs, told: new Set() };
    if (awayMs !== null || reconnected || at - camera.savedAt >= SAVE_EVERY_MS) await save(camera);
    await tellNews(camera);
    await tellLow(camera);
  }

  async function wentAway(camera: Camera, at = now()): Promise<void> {
    if (camera.awaySince !== null) return;
    camera.awaySince = at - camera.seenAt > BLIND_MS ? at : camera.seenAt;
    camera.bitrates = [];
    // What was told about a low bitrate stays: a shaky camera that drops and returns isn't news each time.
    camera.toldLost.clear();
    await save(camera);
  }

  async function onSessionEnded(userId: string, sessionId: string): Promise<void> {
    for (const camera of cameras.values()) {
      if (camera.userId === userId && camera.sessionId === sessionId) return wentAway(camera);
    }
    const camera = await deps.cameraOfSession(sessionId);
    if (camera) await goOnAway(userId, camera.id, sessionId, camera.label);
  }

  /** A camera we hear nothing of may have stopped without us hearing that. The session in the database knows. */
  async function checkSilent(camera: Camera): Promise<void> {
    const at = now();
    if (camera.awaySince !== null || at - Math.max(camera.seenAt, camera.checkedAt) < BLIND_MS) return;
    camera.checkedAt = at;
    const { sessionId } = camera;
    const endedAt = await deps.sessionEndedAt(sessionId);
    // It can come back while we ask.
    if (endedAt !== null && camera.sessionId === sessionId && camera.seenAt < at) await wentAway(camera, Math.max(camera.seenAt, Math.min(endedAt, at)));
  }

  /** Every second: says which cameras have been gone long enough, and forgets the ones gone for good. */
  async function tick(): Promise<void> {
    const at = now();
    const away: Camera[] = [];
    const silent: Camera[] = [];
    for (const [key, camera] of cameras) {
      (camera.awaySince === null ? silent : away).push(camera);
      if (isForgotten(camera, at)) cameras.delete(key);
    }
    for (const [sessionId, lookedAt] of noOutage) if (at - lookedAt >= SAVE_EVERY_MS) noOutage.delete(sessionId);
    // One streamer's failed lookup must not hold up the others.
    const results = await Promise.allSettled([...away.map(tellLost), ...silent.map(checkSilent)]);
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }

  return { onStats, onSessionEnded, tick };
}

export type CameraWatcher = ReturnType<typeof createCameraWatcher>;
