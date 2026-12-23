import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { R2Storage } from "@repo/storage";
import { png } from "@/lib/cms/media/image-file/__fixtures__/images";

// Replacing an image: the new file passes the same check as any upload, is
// complete before a post points at it, and every live page is refreshed. The
// swap itself is one database function, with its own pgTAP test.

const ID = "bbbbbbbb-0000-4000-8000-000000000001";
const UPLOAD = "bbbbbbbb-0000-4000-8000-000000000002";
const POST = "cccccccc-0000-4000-8000-000000000001";
const NEW_KEY = `cms/2026/12/${UPLOAD}/new.png`;

let upload: Record<string, unknown> | null;
let swapError: { message: string } | null = null;
let live: { footprint: unknown; refresh_id: number }[] = [];
let stored: Uint8Array<ArrayBuffer>;
let storageWorks = true;
/** Whether the upload is still waiting when it is thrown away. */
let waiting = true;
let done: string[] = [];
let calls: unknown[] = [];

const image = { id: ID, key: "cms/old.png", mime_type: "image/png", size_bytes: 1, alt: "The settings", status: "ready" };

const fakeClient = {
  from: () => ({
    select: () => ({
      eq: (_: string, id: string) => ({
        maybeSingle: async () => ({ data: id === UPLOAD ? upload : image, error: null }),
      }),
    }),
    update: ({ status }: { status: string }) => {
      done.push(`row ${status}`);
      const query = { eq: () => query, select: () => ({ maybeSingle: async () => ({ data: waiting ? { id: UPLOAD } : null, error: null }) }) };
      return query;
    },
    delete: () => {
      done.push("row deleted");
      const query = { eq: () => query, error: null };
      return query;
    },
  }),
  rpc: async (name: string, args: unknown) => {
    // Checked in a test, not here: this client stays in place for the files that run after this one.
    calls.push([name, args]);
    done.push("swapped");
    return { data: swapError ? null : live, error: swapError };
  },
};

const fakeStorage: Pick<R2Storage, "headObject" | "getObject" | "putObject" | "deleteObject"> = {
  headObject: async () => (stored.length ? { size: stored.length, contentType: "image/png" } : null),
  getObject: async () => stored,
  putObject: async (key) => {
    if (!storageWorks) throw new Error("storage is down");
    done.push(`kept ${key}`);
  },
  deleteObject: async (key) => {
    if (!storageWorks) throw new Error("storage is down");
    done.push(`deleted ${key}`);
  },
};

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => ID }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: fakeClient }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const cmsStorage = await import("@/lib/cms/media/storage");
const revalidate = await import("@/lib/cms/publish/revalidate");
const { replaceCmsImageAction } = await import("./replace-image");

let refreshed: { tags: string[]; mode: string | undefined; queuedId: number | null | undefined }[] = [];

beforeAll(() => {
  spyOn(cmsStorage, "requireCmsStorage").mockReturnValue(fakeStorage as R2Storage);
  spyOn(revalidate, "revalidateCms").mockImplementation(async (tags, mode, options) => {
    refreshed.push({ tags, mode, queuedId: options?.queuedId });
    return true;
  });
});
afterAll(() => {
  mock.restore();
});
beforeEach(() => {
  stored = png();
  upload = { id: UPLOAD, key: NEW_KEY, status: "pending", mime_type: "image/png", size_bytes: stored.length, width: 4, height: 3 };
  swapError = null;
  live = [];
  storageWorks = true;
  waiting = true;
  done = [];
  calls = [];
  refreshed = [];
});

const replace = () => replaceCmsImageAction({ id: ID, uploadId: UPLOAD });

describe("replaceCmsImageAction", () => {
  test("swaps the file only once it is checked and stored for good", async () => {
    expect(await replace()).toMatchObject({ error: null, asset: { id: ID, alt: "The settings" } });
    expect(done).toEqual([`kept ${NEW_KEY}`, "swapped"]);
    expect(calls).toEqual([["cms_replace_asset", { p_asset_id: ID, p_upload_id: UPLOAD }]]);
  });

  test("refreshes the pages of every live post, and avatars", async () => {
    live = [{ footprint: { id: POST, type: "blog", category_ids: [], tag_ids: [], author_ids: [] }, refresh_id: 7 }];
    await replace();
    expect(refreshed).toEqual([
      { tags: ["cms:taxonomy"], mode: "immediate", queuedId: undefined },
      { tags: ["cms:list:all", "cms:sitemap", `cms:content:${POST}`, "cms:list:blog"], mode: "immediate", queuedId: 7 },
    ]);
  });

  test("leaves a post of a type it doesn't know to the queue, and still swaps the image", async () => {
    live = [{ footprint: { id: POST, type: "podcast" }, refresh_id: 7 }];
    expect((await replace()).error).toBeNull();
    expect(refreshed.map((one) => one.queuedId)).toEqual([undefined]);
  });

  test("leaves an image in very many posts to the queue after the first ones", async () => {
    const footprint = { id: POST, type: "blog", category_ids: [], tag_ids: [], author_ids: [] };
    live = Array.from({ length: 50 }, (_, index) => ({ footprint, refresh_id: index }));
    await replace();
    expect(refreshed).toHaveLength(21);
  });

  test("a bad file is thrown away and never swapped in", async () => {
    upload = { ...upload, width: 5 };
    expect(await replace()).toEqual({ error: "The uploaded file didn't match what was announced. Try again.", asset: null });
    expect(done).toEqual(["row removing", `deleted ${NEW_KEY}`, "row deleted"]);
  });

  test("a bad file that can't be deleted keeps its row, for the clean-up", async () => {
    upload = { ...upload, width: 5 };
    storageWorks = false;
    expect((await replace()).error).toContain("didn't match");
    expect(done).toEqual(["row removing"]);
  });

  test("a file that was taken into use at the same moment isn't deleted", async () => {
    upload = { ...upload, width: 5 };
    waiting = false;
    expect((await replace()).error).toContain("didn't match");
    expect(done).toEqual(["row removing"]);
  });

  test("a file that never arrived changes nothing", async () => {
    stored = new Uint8Array(0);
    expect((await replace()).error).toBe("The upload didn't arrive. Try again.");
    expect(done).toEqual([]);
  });

  test("a second time after a lost answer goes to the database, without touching the file", async () => {
    upload = null;
    expect((await replace()).error).toBeNull();
    expect(done).toEqual(["swapped"]);
  });

  test("says when the image or the upload is gone", async () => {
    swapError = { message: "cms_not_found" };
    expect((await replace()).error).toContain("doesn't exist anymore");
    expect(refreshed).toEqual([]);
    upload = { ...upload, status: "removing" };
    done = [];
    expect((await replace()).error).toContain("doesn't exist anymore");
    expect(done).toEqual([]);
  });
});
