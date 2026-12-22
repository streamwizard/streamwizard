import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { R2ObjectInfo } from "@repo/storage";

let reported: string[] = [];
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...realSentry,
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));

// Keeps the env schema (and the bucket key) out of the test. The empty env is
// also the default a deployment starts from: no OBS_STORAGE_SWEEP_ENABLED.
mock.module("@/env", () => ({ env: {} }));
mock.module("@/lib/obs-storage", () => ({ obsStorage: {} }));

const { createObsStorageSweeper, MAX_ORPHANS_PER_SWEEP, obsStorageSweeper, ORPHAN_GRACE_MS } = await import(
  "@/modules/obs-nodes/storage-sweeper"
);

const NOW = new Date("2026-12-16T12:00:00Z").getTime();
const ago = (ms: number) => new Date(NOW - ms);

const USER = "11111111-1111-4111-8111-111111111111";
const GONE_USER = "22222222-2222-4222-8222-222222222222";
const INSTANCE = "33333333-3333-4333-8333-333333333333";
const GONE_INSTANCE = "44444444-4444-4444-8444-444444444444";

/** A fake bucket: object keys with their age. */
function bucket(objects: Record<string, number>) {
  const keys = new Map(Object.entries(objects));
  const deleted: string[] = [];
  return {
    deleted,
    listFolders: async (prefix: string) => {
      const folders = new Set<string>();
      for (const key of keys.keys()) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash >= 0) folders.add(prefix + rest.slice(0, slash + 1));
      }
      return [...folders];
    },
    listObjects: async (prefix: string): Promise<R2ObjectInfo[]> =>
      [...keys].filter(([k]) => k.startsWith(prefix)).map(([key, age]) => ({ key, size: 1, lastModified: ago(age) })),
    deleteObject: async (key: string) => {
      deleted.push(key);
      keys.delete(key);
    },
  };
}

const OLD = ORPHAN_GRACE_MS * 2;

function make(store: ReturnType<typeof bucket>, opts: { known?: string[]; live?: string[] } = {}) {
  return createObsStorageSweeper({
    selectInstanceKeys: async () => new Set(opts.known ?? []),
    instanceExists: async (instanceId, userId) => (opts.live ?? []).includes(`${userId}/${instanceId}`),
    listFolders: store.listFolders,
    listObjects: store.listObjects,
    deleteObject: store.deleteObject,
    now: () => NOW,
  });
}

describe("obs storage sweeper", () => {
  it("is off without OBS_STORAGE_SWEEP_ENABLED", () => {
    expect(obsStorageSweeper).toBeNull();
  });

  beforeEach(() => {
    reported = [];
  });

  it("deletes config and media folders whose instance row is gone", async () => {
    const store = bucket({
      [`obs-configs/${GONE_USER}/${GONE_INSTANCE}/basic/scenes.json`]: OLD,
      [`obs-configs/${GONE_USER}/${GONE_INSTANCE}/global.ini`]: OLD,
      [`obs-media/${GONE_USER}/${GONE_INSTANCE}/clip.mp4`]: OLD,
    });
    const result = await make(store).sweep();
    expect(result).toEqual({ removedFolders: 2, removedObjects: 3 });
    expect(store.deleted).toHaveLength(3);
  });

  it("keeps folders of existing instances", async () => {
    const store = bucket({
      [`obs-configs/${USER}/${INSTANCE}/global.ini`]: OLD,
      [`obs-media/${USER}/${INSTANCE}/clip.mp4`]: OLD,
    });
    const result = await make(store, { known: [`${USER}/${INSTANCE}`] }).sweep();
    expect(result.removedFolders).toBe(0);
    expect(store.deleted).toEqual([]);
  });

  it("keeps a folder with a recent write (an instance being created)", async () => {
    const store = bucket({
      [`obs-configs/${GONE_USER}/${GONE_INSTANCE}/old.ini`]: OLD,
      [`obs-configs/${GONE_USER}/${GONE_INSTANCE}/new.ini`]: ORPHAN_GRACE_MS / 2,
    });
    expect((await make(store).sweep()).removedFolders).toBe(0);
  });

  it("re-checks the live table before deleting", async () => {
    const store = bucket({ [`obs-configs/${USER}/${INSTANCE}/global.ini`]: OLD });
    const result = await make(store, { live: [`${USER}/${INSTANCE}`] }).sweep();
    expect(result.removedFolders).toBe(0);
  });

  it("ignores folders that aren't shaped like <user uuid>/<instance uuid>/", async () => {
    const store = bucket({
      [`obs-configs/not-a-uuid/${GONE_INSTANCE}/global.ini`]: OLD,
      [`obs-configs/${GONE_USER}/shared/global.ini`]: OLD,
    });
    expect((await make(store).sweep()).removedFolders).toBe(0);
  });

  it("stops at the cap and reports it", async () => {
    const objects: Record<string, number> = {};
    for (let i = 0; i <= MAX_ORPHANS_PER_SWEEP; i++) {
      const instanceId = `44444444-4444-4444-8444-${String(i).padStart(12, "0")}`;
      objects[`obs-configs/${GONE_USER}/${instanceId}/global.ini`] = OLD;
    }
    const store = bucket(objects);
    const result = await make(store).sweep();
    expect(result.removedFolders).toBe(MAX_ORPHANS_PER_SWEEP);
    expect(reported).toEqual(["obs-storage-sweeper.orphan-cap"]);
  });
});
