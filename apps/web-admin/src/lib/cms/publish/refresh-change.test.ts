import { afterAll, expect, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as site from "@/lib/cms/publish/revalidate";
import { refreshMerge } from "./refresh-change";

const report = spyOn(sentry, "reportError").mockImplementation(() => {});
const revalidate = spyOn(site, "revalidateCms").mockImplementation(async () => true);
afterAll(() => {
  report.mockRestore();
  revalidate.mockRestore();
});

test("a post of an unknown type stays queued, and the others are refreshed", async () => {
  const post = (id: string, type: string) => ({ id, type, category_ids: [], tag_ids: [], author_ids: [] });
  await refreshMerge(["cms:taxonomy"], [
    { before: post("a", "podcast"), after: post("a", "podcast"), refresh_id: 1 },
    { before: post("b", "guide"), after: post("b", "guide"), refresh_id: 2 },
  ]);
  const [tags, , options] = revalidate.mock.calls[0]!;
  expect(tags).toContain("cms:list:guide");
  expect(options?.queuedIds).toEqual([2]);
  expect(report.mock.calls.map(([error]) => String(error))).toEqual(['Error: Unknown content type: "podcast"']);
});
