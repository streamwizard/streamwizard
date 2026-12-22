import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

// Publishing queues its refresh in the database first. The row may only go
// once the site has confirmed, and a failure must not queue a second one.

let deleted: unknown[] = [];
let inserted: unknown[] = [];
let answer: () => Response | Promise<Response>;

const fakeClient = {
  from: () => ({
    insert: async (row: unknown) => {
      inserted.push(row);
      return { error: null };
    },
    delete: () => ({
      eq: async (_column: string, id: unknown) => {
        deleted.push(id);
        return { error: null };
      },
    }),
  }),
};
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: fakeClient }));
const realEnv = await import("@/lib/env");
const env: { CMS_SITE_URL?: string; CMS_REVALIDATE_SECRET?: string } = { ...realEnv.env, CMS_REVALIDATE_SECRET: "test" };
mock.module("@/lib/env", () => ({ ...realEnv, env }));
const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => answer()) as unknown as typeof fetch);
const warnSpy = spyOn(console, "warn").mockImplementation(() => {});

const { revalidateCms } = await import("./revalidate");

afterAll(() => {
  fetchSpy.mockRestore();
  warnSpy.mockRestore();
  delete env.CMS_SITE_URL;
  mock.restore();
});

beforeEach(() => {
  deleted = [];
  inserted = [];
  env.CMS_SITE_URL = "https://site.test";
  answer = () => new Response("{}");
});

const refresh = (queuedId?: number | null) => revalidateCms(["cms:sitemap"], "immediate", { queuedId });

describe("revalidateCms", () => {
  test("deletes the queued refresh once the site confirms", async () => {
    expect(await refresh(12)).toBe(true);
    expect(deleted).toEqual([12]);
  });

  test("leaves it for the retry job when the site doesn't", async () => {
    answer = () => new Response("", { status: 503 });
    expect(await refresh(12)).toBe(false);
    answer = () => Promise.reject(new Error("no route"));
    expect(await refresh(12)).toBe(false);
    expect({ deleted, inserted }).toEqual({ deleted: [], inserted: [] });
  });

  test("leaves it when this app doesn't know the site", async () => {
    delete env.CMS_SITE_URL;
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
});
