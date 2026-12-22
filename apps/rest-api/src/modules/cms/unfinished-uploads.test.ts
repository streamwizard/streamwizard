import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { FileToDelete } from "@/modules/cms/file-sweeper";

// Same process-wide mock shape as the other rest-api tests.
let reported: string[] = [];
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));
// Keeps the env schema (and R2 credentials) out of the test.
mock.module("@/lib/r2", () => ({ r2: null }));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const { MAX_FILES_PER_SWEEP } = await import("@/modules/cms/file-sweeper");
const { createUnfinishedUploadsSweeper } = await import("@/modules/cms/unfinished-uploads");

/** Keeps claimed rows until they're deleted, like cms_claim_unfinished_uploads. */
function harness(uploads: string[], overrides: { deleteObject?: (key: string) => Promise<void> } = {}) {
  const rows: FileToDelete[] = uploads.map((id) => ({ id, key: `cms/2026/10/${id}/shot.png` }));
  const steps: string[] = [];
  const claims: [string, number][] = [];
  const sweeper = createUnfinishedUploadsSweeper({
    claim: async (olderThan, limit) => {
      claims.push([olderThan, limit]);
      steps.push("claim");
      return rows.slice(0, limit);
    },
    deleteObject: async (key) => {
      await overrides.deleteObject?.(key);
      steps.push(`file ${key}`);
    },
    deleteRow: async (id) => {
      steps.push(`row ${id}`);
      rows.splice(rows.findIndex((row) => row.id === id), 1);
    },
  });
  return { sweeper, rows, steps, claims };
}

beforeEach(() => {
  reported = [];
});

describe("unfinished CMS uploads", () => {
  it("claims the upload, deletes its file, then its row", async () => {
    const { sweeper, steps, rows } = harness(["a1"]);
    expect(await sweeper.sweep()).toEqual({ removed: 1, failed: 0 });
    expect(steps).toEqual(["claim", "file cms/2026/10/a1/shot.png", "row a1"]);
    expect(rows).toEqual([]);
  });

  it("asks for uploads of over a day old, up to the cap", async () => {
    const { sweeper, claims } = harness([]);
    await sweeper.sweep();
    expect(claims).toEqual([["1 day", MAX_FILES_PER_SWEEP]]);
  });

  it("deletes nothing when the claim fails", async () => {
    const deleted: string[] = [];
    const sweeper = createUnfinishedUploadsSweeper({
      claim: async () => {
        throw new Error("database down");
      },
      deleteObject: async (key) => void deleted.push(key),
      deleteRow: async (id) => void deleted.push(id),
    });
    await expect(sweeper.sweep()).rejects.toThrow("database down");
    expect(deleted).toEqual([]);
  });

  it("keeps the row of a file it couldn't delete, and removes both on a later run", async () => {
    let storageUp = false;
    const { sweeper, rows } = harness(["a1"], {
      deleteObject: async () => {
        if (!storageUp) throw new Error("R2 unavailable");
      },
    });
    expect(await sweeper.sweep()).toEqual({ removed: 0, failed: 1 });
    expect(rows.map((row) => row.id)).toEqual(["a1"]);

    storageUp = true;
    expect(await sweeper.sweep()).toEqual({ removed: 1, failed: 0 });
    expect(rows).toEqual([]);
  });

  it("goes on after a failed file and reports once per run", async () => {
    const { sweeper, rows } = harness(["a1", "a2", "a3"], {
      deleteObject: async (key) => {
        if (!key.includes("/a3/")) throw new Error("R2 unavailable");
      },
    });
    expect(await sweeper.sweep()).toEqual({ removed: 1, failed: 2 });
    expect(rows.map((row) => row.id)).toEqual(["a1", "a2"]);
    expect(reported).toEqual(["cms-unfinished-uploads.remove"]);
  });

  it("finishes the file it is on when it is stopped, and leaves the rest claimed", async () => {
    let stopped: Promise<void> | undefined;
    const { sweeper, rows } = harness(["a1", "a2"], {
      deleteObject: async () => {
        stopped = sweeper.stop();
      },
    });
    expect(await sweeper.sweep()).toEqual({ removed: 1, failed: 0 });
    await stopped;
    expect(rows.map((row) => row.id)).toEqual(["a2"]);
  });

  it("shares one run", async () => {
    const { sweeper, claims } = harness(["a1"]);
    await Promise.all([sweeper.sweep(), sweeper.sweep()]);
    expect(claims).toHaveLength(1);
  });
});
