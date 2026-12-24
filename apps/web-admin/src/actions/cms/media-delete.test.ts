import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { R2Storage } from "@repo/storage";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";

// Deleting an image follows where it is used: free to go, only old versions,
// or still in a post.

const ID = "bbbbbbbb-0000-4000-8000-000000000003";
const KEY = `cms/2026/12/${ID}/shot.png`;

let places: string[][] = [];
let refusal: { message: string } | null = null;
let done: string[] = [];
let storageWorks = true;

const usage = () =>
  places.map((where, index) => ({
    asset_id: ID,
    used_by: `post-${index}`,
    type: "blog",
    title: "Post",
    status: "draft",
    deleted: false,
    places: where,
    sections: [],
    versions: 1,
  }));

const fakeClient = {
  from: () => ({
    select: () => ({
      eq: () => ({ maybeSingle: async () => ({ data: { id: ID, key: KEY, status: "ready" }, error: null }) }),
    }),
    delete: () => ({
      eq: async () => {
        done.push("row");
        return { error: null };
      },
    }),
  }),
  rpc: (name: string) => {
    if (name === "cms_delete_asset_from_versions") {
      if (!refusal) done.push("row, past the old versions");
      return Promise.resolve({ data: refusal ? null : KEY, error: refusal });
    }
    const query = { order: () => query, range: async () => ({ data: usage(), error: null }) };
    return query;
  },
};

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => ID }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: fakeClient }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const realSentry = await import("@repo/sentry");
let reports = 0;
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => void (reports += 1) }));
const cmsStorage = await import("@/lib/cms/media/storage");
await keepAdminLog();
const { deleteCmsAssetAction, deleteCmsAssetFromVersionsAction } = await import("./media");

beforeAll(() => {
  spyOn(cmsStorage, "requireCmsStorage").mockReturnValue({
    deleteObject: async (key: string) => {
      if (!storageWorks) throw new Error("storage is down");
      done.push(`file ${key}`);
    },
  } as unknown as R2Storage);
});
afterAll(() => {
  mock.restore();
});
beforeEach(() => {
  places = [];
  refusal = null;
  done = [];
  storageWorks = true;
  reports = 0;
});

describe("deleteCmsAssetAction", () => {
  test("deletes an unused image, the row first", async () => {
    expect(await deleteCmsAssetAction(ID)).toEqual({ error: null });
    expect(done).toEqual(["row", `file ${KEY}`]);
  });

  test("refuses an image in a post, and says when it's only in old versions", async () => {
    places = [["version"], ["live"]];
    expect((await deleteCmsAssetAction(ID)).error).toContain("still used by a post");
    places = [["version"]];
    expect((await deleteCmsAssetAction(ID)).error).toContain("Old versions of a post still have this image");
    expect(done).toEqual([]);
  });

  test("a file that stays behind is reported, not shown", async () => {
    storageWorks = false;
    expect(await deleteCmsAssetAction(ID)).toEqual({ error: null });
    expect([done, reports]).toEqual([["row"], 1]);
  });
});

describe("deleteCmsAssetFromVersionsAction", () => {
  test("deletes an image that only old versions use", async () => {
    places = [["version"]];
    expect(await deleteCmsAssetFromVersionsAction({ id: ID })).toEqual({ error: null });
    expect(done).toEqual(["row, past the old versions", `file ${KEY}`]);
  });

  test("keeps the file when a post uses it, also when that is news to the database only", async () => {
    places = [["version"], ["cover"]];
    expect((await deleteCmsAssetFromVersionsAction({ id: ID })).error).toContain("still used by a post");
    places = [["version"]];
    refusal = { message: "cms_invalid: this image is still used" };
    expect((await deleteCmsAssetFromVersionsAction({ id: ID })).error).toContain("this image is still used");
    expect(done).toEqual([]);
  });
});
