import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

// Publishing queues its refresh in the database first. The row may only go
// once the site has confirmed, and a failure must not queue a second one.

let deleted: unknown[] = [];
let inserted: unknown[] = [];
let queueError: { message: string } | null = null;
let counted: string[] = [];
let answer: () => Response | Promise<Response>;

const fakeClient = {
  from: () => ({
    insert: async (row: unknown) => {
      inserted.push(row);
      return { error: queueError };
    },
    delete: () => ({
      in: async (_column: string, ids: unknown[]) => {
        deleted.push(...ids);
        return { error: null };
      },
    }),
  }),
};
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: fakeClient }));
const realEnv = await import("@/lib/env");
const env: { NEXT_PUBLIC_BASE_URL?: string; CMS_REVALIDATE_SECRET?: string } = { ...realEnv.env, CMS_REVALIDATE_SECRET: "test" };
mock.module("@/lib/env", () => ({ ...realEnv, env }));
const realMetrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({ ...realMetrics, trackCmsEvent: (event: string) => void counted.push(event) }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => answer()) as unknown as typeof fetch);
const warnSpy = spyOn(console, "warn").mockImplementation(() => {});

const { revalidateCms } = await import("./revalidate");

afterAll(() => {
  fetchSpy.mockRestore();
  warnSpy.mockRestore();
  delete env.NEXT_PUBLIC_BASE_URL;
  mock.restore();
});

beforeEach(() => {
  deleted = [];
  inserted = [];
  queueError = null;
  counted = [];
  env.NEXT_PUBLIC_BASE_URL = "https://site.test";
  answer = () => new Response("{}");
});

const refresh = (queuedId?: number | null) => revalidateCms(["cms:sitemap"], "immediate", { queuedId });

describe("revalidateCms", () => {
  test("deletes the queued refresh once the site confirms", async () => {
    expect(await refresh(12)).toBe(true);
    expect(deleted).toEqual([12]);
  });

  test("deletes every refresh one request covered, or none", async () => {
    await revalidateCms(["cms:taxonomy"], "immediate", { queuedIds: [3, 4] });
    expect(deleted).toEqual([3, 4]);
    answer = () => new Response("", { status: 503 });
    await revalidateCms(["cms:taxonomy"], "immediate", { queuedIds: [5, 6] });
    expect({ deleted, inserted }).toEqual({ deleted: [3, 4], inserted: [] });
  });

  test("leaves it for the retry job when the site doesn't", async () => {
    answer = () => new Response("", { status: 503 });
    expect(await refresh(12)).toBe(false);
    answer = () => Promise.reject(new Error("no route"));
    expect(await refresh(12)).toBe(false);
    expect({ deleted, inserted }).toEqual({ deleted: [], inserted: [] });
  });

  test("leaves it when this app doesn't know the site", async () => {
    delete env.NEXT_PUBLIC_BASE_URL;
    await refresh(12);
    expect(deleted).toEqual([]);
  });

  test("queues one itself when the database didn't", async () => {
    answer = () => new Response("", { status: 503 });
    await refresh();
    await refresh(null);
    expect(inserted).toHaveLength(2);
    expect(inserted[0]).toMatchObject({ tags: ["cms:sitemap"], mode: "immediate" });
  });
  test("counts a missed refresh only when it can't be tried again either", async () => {
    answer = () => new Response("", { status: 503 });
    await refresh();
    expect(counted).toEqual([]);
    queueError = { message: "down" };
    await refresh();
    expect(counted).toEqual(["refresh_missed"]);
  });
});
