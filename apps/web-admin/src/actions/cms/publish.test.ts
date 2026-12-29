import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { fakeCmsLinks, type CmsLinkTables } from "@repo/cms/publish/link-tables.fixture";

// The link check runs again on the server, for publishing and for scheduling.
// And what the site is asked to tell search engines once a post has moved.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const POST = "bbbbbbbb-0000-4000-8000-000000000002";
const IMAGE = "cccccccc-0000-4000-8000-000000000003";
const MOVED_ON = "reached the database";

let tables: CmsLinkTables;
let failLinks = false;
let rpcs: string[] = [];
let args: Record<string, unknown> = {};
/** What the database function answers. By default the tests only look at whether it was reached. */
let answer: unknown = null;

const link = (href: string) => ({
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "alerts", marks: [{ type: "link", attrs: { href } }] }] },
  ],
});
const cover = { id: IMAGE, alt: "OBS", is_decorative: false };
const row = {
  id: POST,
  type: "blog",
  status: "draft",
  title: "Hello",
  slug: "hello",
  excerpt: "A short summary that says what the post is about, long enough to pass.",
  summary: "In short.",
  body: link("/blog/other"),
  cover_asset_id: IMAGE,
  lock_version: 4,
  deleted_at: null,
  prerequisites: [],
  sections: [],
  credits: [{ author_id: ACTOR, position: 0 }],
  categories: [],
  tags: [],
  related: [],
  published: null,
};

// Only the link check asks for a list of slugs, so the error fails that check and nothing else.
const links = fakeCmsLinks(() => ({ ...tables, error: failLinks ? new Error("timeout") : undefined }));
const fakeClient = {
  from: links.from,
  rpc: async (name: string, given: Record<string, unknown>) => {
    rpcs.push(name);
    args = given;
    return answer ? { data: answer, error: null } : { data: null, error: new Error(MOVED_ON) };
  },
};

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => ACTOR }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: fakeClient }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const realEnv = await import("@/lib/env");
const env: { NEXT_PUBLIC_BASE_URL?: string; CMS_REVALIDATE_SECRET?: string } = { ...realEnv.env, CMS_REVALIDATE_SECRET: "test" };
mock.module("@/lib/env", () => ({ ...realEnv, env }));
let sent: { tags: string[]; indexNow?: string[] }[] = [];
const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (_url: unknown, init: RequestInit) => {
  sent.push(JSON.parse(String(init.body)));
  return new Response("{}");
}) as unknown as typeof fetch);
const { publishContentAction, unpublishContentAction } = await import("./publish");
const { scheduleContentAction } = await import("./schedule");
const { trashContentAction } = await import("./content");
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();
const moves = [
  ["publish", "cms_publish", () => publishContentAction(POST, 4)],
  ["schedule", "cms_schedule", () => scheduleContentAction(POST, 4, inAnHour())],
] as const;

afterAll(() => {
  fetchSpy.mockRestore();
  delete env.NEXT_PUBLIC_BASE_URL;
  mock.restore();
});

beforeEach(() => {
  rpcs = [];
  failLinks = false;
  answer = null;
  sent = [];
  delete env.NEXT_PUBLIC_BASE_URL;
  tables = { cms_content: [row], cms_content_published: [], cms_slug_redirects: [], cms_assets: [cover] };
});

describe.each(moves)("%s", (_name, rpc, move) => {
  test("stops at a link to a post that doesn't exist", async () => {
    expect((await move()).error).toContain('The link "alerts" goes to a post that doesn\'t exist: /blog/other.');
    expect(rpcs).toEqual([]);
  });

  test("goes on with a link to a draft", async () => {
    tables.cms_content.push({ ...row, id: "x", slug: "other", title: "Other" });
    await move();
    expect(rpcs).toEqual([rpc]);
  });

  test("goes on when the links can't be checked", async () => {
    failLinks = true;
    await move();
    expect(rpcs).toEqual([rpc]);
  });

  test("doesn't blame the cover when it can't be looked up", async () => {
    tables.cms_content.push({ ...row, id: "x", slug: "other" });
    tables.broken = "cms_assets";
    const { error } = await move();
    expect(error).toContain("ry again?");
    expect(error).not.toContain("alt text");
    expect(rpcs).toEqual([]);
  });
});

test("a small fix is one of a live post, never a first publish", async () => {
  tables.cms_content = [{ ...row, status: "published", body: { type: "doc", content: [] }, published: { slug: "hello" } }];
  await publishContentAction(POST, 4, true);
  expect(args).toMatchObject({ p_content_id: POST, p_expected_lock_version: 4, p_minor_edit: true });
  await publishContentAction(POST, 4);
  expect(args).toMatchObject({ p_minor_edit: false });
  tables.cms_content = [{ ...row, body: { type: "doc", content: [] } }];
  await publishContentAction(POST, 4, true);
  expect([rpcs.length, args.p_minor_edit]).toEqual([3, false]);
});

describe("search engines", () => {
  const side = (slug: string, noindex = false) => ({ id: POST, type: "blog", slug, noindex });
  const live = { ...row, status: "published", body: { type: "doc", content: [] }, published: { slug: "hello" } };
  const draft = { ...live, status: "draft", published: null };
  const moved = [
    ["publishing", draft, () => publishContentAction(POST, 4), null, side("hello"), ["/blog/hello", "/blog"]],
    ["a new address", live, () => publishContentAction(POST, 4), side("hi"), side("hello"), ["/blog/hi", "/blog", "/blog/hello"]],
    ["unpublishing", live, () => unpublishContentAction(POST, 4, "draft"), side("hello"), null, ["/blog/hello", "/blog"]],
    ["trashing a live post", live, () => trashContentAction(POST, 4), side("hello"), null, ["/blog/hello", "/blog"]],
    ["trashing a draft", draft, () => trashContentAction(POST, 4), null, null, null],
    ["publishing with noindex", draft, () => publishContentAction(POST, 4), null, side("hello", true), undefined],
    ["adding noindex", live, () => publishContentAction(POST, 4), side("hello"), side("hello", true), ["/blog/hello", "/blog"]],
    ["unpublishing with noindex", live, () => unpublishContentAction(POST, 4, "archived"), side("hello", true), null, undefined],
    ["trashing with noindex", live, () => trashContentAction(POST, 4), side("hello", true), null, undefined],
  ] as const;

  /** What the site hears: the pages, undefined for none, null when it isn't called at all. */
  test.each(moved)("%s", async (_name, stored, move, before, after, paths) => {
    env.NEXT_PUBLIC_BASE_URL = "https://site.test";
    tables.cms_content = [stored];
    answer = { before, after, lock_version: 5, first_publish: false };
    expect(await move()).toMatchObject({ error: null });
    expect(sent.map((request) => request.indexNow)).toEqual(paths === null ? [] : [paths && [...paths]]);
  });
});

describe("an answer of the database this version can't read", () => {
  const live = { ...row, status: "published", body: { type: "doc", content: [] }, published: { slug: "hello" } };
  const moves = [
    ["publish", live, () => publishContentAction(POST, 4)],
    ["unpublish", live, () => unpublishContentAction(POST, 4, "draft")],
    ["schedule", { ...live, status: "draft", published: null }, () => scheduleContentAction(POST, 4, inAnHour())],
    ["trash", live, () => trashContentAction(POST, 4)],
  ] as const;

  test.each(moves)("%s never says that nothing changed", async (_name, stored, move) => {
    tables.cms_content = [stored];
    answer = { lock_version: "5", refresh_id: "12" };
    expect((await move()).error).toBe("It's done, but this page is out of date now. Reload it to go on.");
  });
});
