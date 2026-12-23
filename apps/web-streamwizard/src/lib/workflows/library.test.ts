import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { LibraryWorkflow } from "@repo/supabase/queries/workflows/shared";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { makeShared } from "@repo/workflows/library/shared-content";

const realAdmin = { ...(await import("@repo/supabase/next/admin")) };
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: {} }));

const START = { from: "trigger", kind: "next" } as const;
const content = makeShared(insertStep(definitionWithTrigger("twitch.raid"), START, "twitch.send_chat", { message: "Hi" }).definition);
const shared = (slug: string): LibraryWorkflow => ({
  ...{ id: slug, slug, name: slug, description: "Says hi.", publishedAt: "2026-10-01T10:00:00Z", maker: null },
  content: content as unknown as LibraryWorkflow["content"],
});
let library: LibraryWorkflow[];
const queries = await import("@repo/supabase/queries/workflows/shared");
spyOn(queries, "listLibraryWorkflows").mockImplementation(async () => library);
const lookup = spyOn(queries, "getLibraryWorkflow").mockImplementation(async (_client, slug) => library.find((row) => row.slug === slug) ?? null);

const entries = new Map<string, unknown>();
const scope = globalThis as { __incrementalCache?: unknown };
const before = scope.__incrementalCache;
scope.__incrementalCache = {
  generateSimpleCacheKey: async (key: string) => key,
  get: async (key: string) => (entries.has(key) ? { isStale: false, value: entries.get(key) } : null),
  set: async (key: string, value: unknown) => void entries.set(key, value),
};
const { loadLibraryPage } = await import("./library");
afterAll(() => {
  mock.restore();
  scope.__incrementalCache = before;
  mock.module("@repo/supabase/next/admin", () => realAdmin);
});
beforeEach(() => {
  library = [shared("say-hi")];
  entries.clear();
  lookup.mockClear();
});

test("an address that doesn't exist is looked up, and stores nothing", async () => {
  expect((await loadLibraryPage("say-hi"))?.name).toBe("say-hi");
  expect(lookup).not.toHaveBeenCalled();
  const stored = entries.size;
  for (let n = 0; n < 1000; n++) expect(await loadLibraryPage(`made-up-${n}`)).toBeNull();
  expect(lookup).toHaveBeenCalledTimes(1000);
  expect(entries.size).toBe(stored);
});

test("a workflow that isn't on the stored list yet is found", async () => {
  await loadLibraryPage("say-hi");
  library.push(shared("new-one"));
  expect((await loadLibraryPage("new-one"))?.name).toBe("new-one");
});
