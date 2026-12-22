import { expect, it, mock } from "bun:test";

// Same process-wide mock shape as the other rest-api tests. How a sweep runs is
// tested in unfinished-uploads.test.ts.
mock.module("@repo/sentry", () => ({ reportError: () => {} }));
mock.module("@/lib/r2", () => ({ r2: null }));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const { MAX_FILES_PER_SWEEP } = await import("@/modules/cms/file-sweeper");
const { createReplacedFilesSweeper } = await import("@/modules/cms/replaced-files");

it("deletes files that were replaced over 30 days ago, then forgets them", async () => {
  const steps: unknown[] = [];
  const sweeper = createReplacedFilesSweeper({
    claim: async (olderThan, limit) => {
      steps.push([olderThan, limit]);
      return [{ id: "upload-1", key: "cms/2026/10/a1/old.png" }];
    },
    deleteObject: async (key) => void steps.push(key),
    deleteRow: async (id) => void steps.push(id),
  });
  expect(await sweeper.sweep()).toEqual({ removed: 1, failed: 0 });
  expect(steps).toEqual([["30 days", MAX_FILES_PER_SWEEP], "cms/2026/10/a1/old.png", "upload-1"]);
});
