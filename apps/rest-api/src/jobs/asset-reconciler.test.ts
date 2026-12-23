import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { R2ObjectInfo } from "@repo/storage";

// Same process-wide mock shape as the other rest-api tests.
let reported: string[] = [];
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));

// Keeps the env schema (and R2 credentials) out of the test.
mock.module("@/lib/r2", () => ({ r2: null }));
mock.module("@/env", () => ({ env: {} }));

const { createAssetReconciler, FEW_ORPHANS, KEEP_ORPHANS_MS, UPLOAD_GRACE_MS } = await import("@/jobs/asset-reconciler");

const NOW = new Date("2026-10-03T12:00:00Z").getTime();
const ago = (ms: number) => new Date(NOW - ms);
/** A media file old enough to be cleaned up. */
const file = (key: string, age = KEEP_ORPHANS_MS + 1): R2ObjectInfo => ({ key, size: 1, lastModified: ago(age) });
const files = (count: number, folder: string) => Array.from({ length: count }, (_, i) => file(`assets/${folder}/a${i}/x.png`));
const keysOf = (objects: R2ObjectInfo[]) => objects.map((object) => object.key);

describe("asset reconciler", () => {
  let deletedObjects: string[];
  let deletedRows: [string, string][];

  beforeEach(() => {
    deletedObjects = [];
    deletedRows = [];
    reported = [];
  });

  const make = (opts: {
    stale?: { id: string; user_id: string; key: string }[];
    keys?: string[];
    liveKeys?: string[];
    objects?: R2ObjectInfo[];
    deleteObject?: (key: string) => Promise<void>;
  }) =>
    createAssetReconciler({
      environment: "production",
      selectStalePending: async () => opts.stale ?? [],
      deleteRow: async (id, userId) => {
        deletedRows.push([id, userId]);
      },
      selectAllKeys: async () => opts.keys ?? [],
      keyExists: async (key) => (opts.liveKeys ?? []).includes(key),
      listObjects: async () => opts.objects ?? [],
      deleteObject:
        opts.deleteObject ??
        (async (key) => {
          deletedObjects.push(key);
        }),
      now: () => NOW,
    });

  it("drops stale pending rows and their objects", async () => {
    const result = await make({ stale: [{ id: "a1", user_id: "u1", key: "assets/u1/a1/x.png" }] }).sweep();
    expect(result).toEqual({ removedPending: 1, removedOrphans: 0 });
    expect(deletedRows).toEqual([["a1", "u1"]]);
    expect(deletedObjects).toEqual(["assets/u1/a1/x.png"]);
  });

  it("still drops the row when the object is already gone", async () => {
    const result = await make({
      stale: [{ id: "a1", user_id: "u1", key: "assets/u1/a1/x.png" }],
      deleteObject: async () => {
        throw new Error("NoSuchKey");
      },
    }).sweep();
    expect(result.removedPending).toBe(1);
    expect(deletedRows).toEqual([["a1", "u1"]]);
  });

  it("reports a failed object delete once per sweep, not once per row", async () => {
    const result = await make({
      stale: [
        { id: "a1", user_id: "u1", key: "assets/u1/a1/x.png" },
        { id: "a2", user_id: "u1", key: "assets/u1/a2/y.png" },
      ],
      deleteObject: async () => {
        throw new Error("R2 unavailable");
      },
    }).sweep();
    expect(result.removedPending).toBe(2);
    expect(reported).toEqual(["asset-reconciler: delete pending object"]);
  });

  it("drops the row of a stale upload but not another environment's file", async () => {
    const result = await make({ stale: [{ id: "a1", user_id: "u1", key: "assets/u1/staging/a1/x.png" }] }).sweep();
    expect(result.removedPending).toBe(1);
    expect(deletedObjects).toEqual([]);
  });

  it("removes a leftover file and keeps the ones with a row", async () => {
    const kept = files(3, "u1/production");
    const result = await make({ keys: keysOf(kept), objects: [...kept, file("assets/u2/production/a2/orphan.png")] }).sweep();
    expect(result).toEqual({ removedPending: 0, removedOrphans: 1 });
    expect(deletedObjects).toEqual(["assets/u2/production/a2/orphan.png"]);
    expect(reported).toEqual([]);
  });

  it("keeps the files of other environments, and those whose path names none", async () => {
    const result = await make({
      keys: ["assets/u1/production/a1/known.png"],
      objects: [
        file("assets/u1/production/a1/known.png"),
        ...files(3, "u2/staging"),
        file("assets/u3/development/a1/x.png"),
        file("assets/u4/a5510000-0000-4000-8000-000000000001/x.png"),
        file("assets/production/a1/x.png"),
      ],
    }).sweep();
    expect(result.removedOrphans).toBe(0);
    expect(deletedObjects).toEqual([]);
    expect(reported).toEqual([]);
  });

  it("deletes nothing and reports when the list of rows is empty", async () => {
    const reconciler = make({ keys: [], objects: files(500, "u1/production") });
    for (let sweep = 0; sweep < 3; sweep++) expect((await reconciler.sweep()).removedOrphans).toBe(0);
    expect(deletedObjects).toEqual([]);
    expect(reported).toEqual(Array(3).fill("asset-reconciler.too-many-orphans"));
  });

  it("deletes nothing when more than a few percent of the files have no row", async () => {
    const kept = files(100, "u1/production");
    const sweepWith = (orphans: number) =>
      make({ keys: keysOf(kept), objects: [...kept, ...files(orphans, "u2/production")] }).sweep();
    expect((await sweepWith(6)).removedOrphans).toBe(0);
    expect(reported).toEqual(["asset-reconciler.too-many-orphans"]);
    expect((await sweepWith(5)).removedOrphans).toBe(5);
  });

  it("counts recent files after a restore: they are kept, and reported when there are many", async () => {
    const kept = files(2, "u1/production");
    const recent = (count: number) => files(count, "u2/production").map(({ key }) => file(key, UPLOAD_GRACE_MS + 1));
    const sweepWith = (count: number) => make({ keys: keysOf(kept), objects: [...kept, ...recent(count)] }).sweep();
    await sweepWith(FEW_ORPHANS);
    expect(reported).toEqual([]);
    await sweepWith(FEW_ORPHANS + 1);
    expect(reported).toEqual(["asset-reconciler.too-many-orphans"]);
    expect(deletedObjects).toEqual([]);
  });

  it("doesn't count an upload that landed after the rows were read", async () => {
    const result = await make({
      objects: [file("assets/u1/production/a1/fresh.png", 0), { key: "assets/u1/production/a2/no-date.png", size: 1 }],
    }).sweep();
    expect(result.removedOrphans).toBe(0);
    expect(reported).toEqual([]);
  });

  it("checks the live table: a key the list missed is not deleted", async () => {
    const known = file("assets/u3/production/c1/known.png");
    const result = await make({
      keys: [known.key],
      liveKeys: ["assets/u2/production/b1/still-there.png"],
      objects: [known, file("assets/u2/production/b1/still-there.png"), file("assets/u1/production/a1/orphan.png")],
    }).sweep();
    expect(result.removedOrphans).toBe(1);
    expect(deletedObjects).toEqual(["assets/u1/production/a1/orphan.png"]);
  });

  it("shares one in-flight sweep", async () => {
    const reconciler = make({});
    const [a, b] = [reconciler.sweep(), reconciler.sweep()];
    expect(a).toBe(b);
    await a;
  });

  it("finishes the row it is on when it is stopped, and leaves the rest", async () => {
    let stopped: Promise<void> | undefined;
    const reconciler = make({
      stale: [
        { id: "a1", user_id: "u1", key: "assets/u1/a1/x.png" },
        { id: "a2", user_id: "u1", key: "assets/u1/a2/y.png" },
      ],
      keys: ["assets/u1/production/a3/z.png"],
      objects: [file("assets/u2/production/b1/orphan.png")],
      deleteObject: async () => {
        stopped = reconciler.stop();
      },
    });
    expect(await reconciler.sweep()).toEqual({ removedPending: 1, removedOrphans: 0 });
    await stopped;
    expect(deletedRows).toEqual([["a1", "u1"]]);
  });
});
