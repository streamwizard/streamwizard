import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

// The database queues the refresh together with the change to an author. The
// action does the same refresh right away, and none when nothing changed.

const ID = "bbbbbbbb-0000-4000-8000-000000000001";

let answers: { data: unknown; error: unknown }[] = [];
let rpcs: { name: string; args: Record<string, unknown> }[] = [];

const fakeClient = {
  rpc: async (name: string, args: Record<string, unknown>) => {
    rpcs.push({ name, args });
    return answers.shift();
  },
};

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => ID }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: fakeClient }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));

const refresh = spyOn(await import("@/lib/cms/publish/revalidate"), "revalidateCms").mockResolvedValue(true);
const { createAuthorAction, saveAuthorAction, setAuthorDeletedAction } = await import("./authors");

afterAll(() => {
  mock.restore();
});
beforeEach(() => {
  rpcs = [];
  refresh.mockClear();
});

const INPUT = { name: "Sam", slug: "sam", roleTitle: "", bio: "", avatarAssetId: null, userId: null, socialLinks: {} };
const TAGS = ["cms:taxonomy", `cms:author:${ID}`];
const TAKEN = { data: null, error: { code: "23505", message: 'violates unique constraint "cms_authors_slug_key"' } };
const NOT_FOUND = { data: null, error: { code: "P0001", message: "cms_not_found" } };
const GONE = { error: "That author doesn't exist anymore. Go back to the list." };

describe("authors", () => {
  test("saving refreshes what the database queued, the way it queued it", async () => {
    answers = [
      { data: { id: ID, refresh_id: 7, mode: "stale" }, error: null },
      { data: { id: ID, refresh_id: 8, mode: "immediate" }, error: null },
    ];
    expect(await saveAuthorAction(ID, INPUT)).toEqual({ error: null });
    expect(await saveAuthorAction(ID, INPUT)).toEqual({ error: null });
    expect(rpcs[0]).toMatchObject({ name: "cms_save_author", args: { p_id: ID, p_slug: "sam", p_cache_tags: TAGS } });
    expect(refresh.mock.calls).toEqual([
      [TAGS, "stale", { queuedIds: [7] }],
      [TAGS, "immediate", { queuedIds: [8] }],
    ]);
  });

  test("a new author is refreshed too, under the first free slug", async () => {
    answers = [TAKEN, { data: { id: ID, refresh_id: 7, mode: "immediate" }, error: null }];
    expect(await createAuthorAction("Sam")).toEqual({ error: null, id: ID });
    expect(rpcs.map(({ args }) => args.p_slug)).toEqual(["sam", "sam-2"]);
    expect(rpcs[1]!.args.p_cache_tags).toEqual(["cms:taxonomy"]);
    expect(refresh.mock.calls).toEqual([[["cms:taxonomy"], "immediate", { queuedIds: [7] }]]);
  });

  test("deleting is immediate, and so is bringing back", async () => {
    answers = [{ data: 7, error: null }, { data: 8, error: null }];
    expect(await setAuthorDeletedAction(ID, true)).toEqual({ error: null });
    expect(await setAuthorDeletedAction(ID, false)).toEqual({ error: null });
    expect(rpcs.map(({ args }) => [args.p_deleted, args.p_cache_tags])).toEqual([[true, TAGS], [false, TAGS]]);
    expect(refresh.mock.calls).toEqual([
      [TAGS, "immediate", { queuedIds: [7] }],
      [TAGS, "immediate", { queuedIds: [8] }],
    ]);
  });

  test("nothing changed, taken or gone: no refresh", async () => {
    answers = [{ data: { id: ID, refresh_id: null }, error: null }, { data: null, error: null }, TAKEN, NOT_FOUND, NOT_FOUND];
    expect(await saveAuthorAction(ID, INPUT)).toEqual({ error: null });
    expect(await setAuthorDeletedAction(ID, true)).toEqual({ error: null });
    expect(await saveAuthorAction(ID, INPUT)).toEqual({ error: 'Another author already uses the slug "sam".' });
    expect(await saveAuthorAction(ID, INPUT)).toEqual(GONE);
    expect(await setAuthorDeletedAction(ID, true)).toEqual(GONE);
    expect(refresh).not.toHaveBeenCalled();
  });
});
