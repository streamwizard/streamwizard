import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { env } from "@/lib/env";

// Which kind of link each action makes, and what the Share dialog gets to see.
// The database side (who may extend what) is in the query module's own test.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const POST = "bbbbbbbb-0000-4000-8000-000000000002";
const LINK = "cccccccc-0000-4000-8000-000000000003";

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => ACTOR }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: {}, createAdminClient: () => ({}) }));

const row = {
  id: LINK,
  label: null as string | null,
  created_by: ACTOR as string | null,
  expires_at: "2026-12-23T12:00:00+00:00",
  created_at: "2026-12-22T12:00:00+00:00",
  last_opened_at: null as string | null,
};
let extendAnswer: unknown;
const queries = await import("@repo/supabase/queries/cms/preview");
const insert = spyOn(queries, "insertCmsPreviewToken").mockImplementation((async (_client: unknown, input: { label: string }) => ({
  data: { ...row, label: input.label },
  error: null,
})) as never);
const extend = spyOn(queries, "extendCmsEditorPreviewToken").mockImplementation((async () => extendAnswer) as never);
const list = spyOn(queries, "listActiveCmsPreviewTokens").mockImplementation((async () => ({
  data: [{ ...row, label: "Review by Sam", last_opened_at: "2026-12-22T13:00:00+00:00" }, { ...row, created_by: null }],
  error: null,
})) as never);
const people = await import("@/lib/cms/people");
spyOn(people, "loadCmsPeople").mockImplementation(async () => (id) => (id ? { name: "Alex", avatarUrl: null } : null));

const { createEditorPreviewLinkAction, createPreviewLinkAction, extendEditorPreviewLinkAction, listPreviewLinksAction } =
  await import("./preview");

const site = env.NEXT_PUBLIC_BASE_URL;
beforeEach(() => {
  Object.assign(env, { NEXT_PUBLIC_BASE_URL: "https://site.example" });
  insert.mockClear();
  extend.mockClear();
});
afterAll(() => {
  Object.assign(env, { NEXT_PUBLIC_BASE_URL: site });
  for (const spy of [insert, extend, list]) spy.mockRestore();
  mock.restore();
});

const inserted = () => insert.mock.calls[0]![1];
const hoursLeft = () => (Date.parse(inserted().expiresAt) - Date.now()) / 3_600_000;

describe("preview links", () => {
  test("the editor's own link is for the editor and works for an hour", async () => {
    const result = await createEditorPreviewLinkAction(POST);
    expect(result).toEqual({
      error: null,
      url: expect.stringMatching(/^https:\/\/site\.example\/preview\/[\w-]{43}$/),
      id: LINK,
    });
    expect(inserted()).toMatchObject({ contentId: POST, createdBy: ACTOR, purpose: "editor", label: null });
    expect(hoursLeft()).toBeCloseTo(1, 2);
  });

  test("a shared link keeps what it's for and how long it works", async () => {
    const result = await createPreviewLinkAction(POST, 168, "  Review by Sam ");
    expect(result.link).toEqual({
      id: LINK,
      label: "Review by Sam",
      madeBy: "Alex",
      expiresAt: row.expires_at,
      lastOpenedAt: null,
    });
    expect(inserted()).toMatchObject({ createdBy: ACTOR, purpose: "share", label: "Review by Sam" });
    expect(hoursLeft()).toBeCloseTo(168, 2);
  });

  test("no label is fine, a long one isn't", async () => {
    expect((await createPreviewLinkAction(POST, 24, "   ")).link?.label).toBeNull();
    insert.mockClear();
    const long = await createPreviewLinkAction(POST, 24, "x".repeat(81));
    expect(long).toEqual({ error: "Say what it's for in up to 80 characters.", url: null, link: null });
    expect(insert).not.toHaveBeenCalled();
  });

  test("the list says who made each link and when it was last opened", async () => {
    const { links } = await listPreviewLinksAction(POST);
    expect(links.map(({ label, madeBy, lastOpenedAt }) => ({ label, madeBy, lastOpenedAt }))).toEqual([
      { label: "Review by Sam", madeBy: "Alex", lastOpenedAt: "2026-12-22T13:00:00+00:00" },
      { label: null, madeBy: null, lastOpenedAt: null },
    ]);
  });

  test("extending asks for another hour as the signed-in admin, and says when the link is gone", async () => {
    extendAnswer = { data: { id: LINK }, error: null };
    expect(await extendEditorPreviewLinkAction(POST, LINK)).toEqual({ error: null, extended: true });
    const input = extend.mock.calls[0]![1];
    expect(input).toMatchObject({ id: LINK, contentId: POST, createdBy: ACTOR });
    expect((Date.parse(input.expiresAt) - Date.now()) / 3_600_000).toBeCloseTo(1, 2);

    extendAnswer = { data: null, error: null };
    expect(await extendEditorPreviewLinkAction(POST, LINK)).toEqual({ error: null, extended: false });
  });
});
