import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { fakeCmsLinks, type CmsLinkTables } from "@/lib/cms/publish/link-tables.fixture";

// The link check runs again on the server, for publishing and for scheduling.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const POST = "bbbbbbbb-0000-4000-8000-000000000002";
const IMAGE = "cccccccc-0000-4000-8000-000000000003";
const MOVED_ON = "reached the database";

let tables: CmsLinkTables;
let failLinks = false;
let rpcs: string[] = [];

const link = (href: string) => ({
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "alerts", marks: [{ type: "link", attrs: { href } }] }] },
  ],
});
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
  from: (table: string) => {
    if (table === "cms_assets") {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: { id: IMAGE, alt: "OBS", is_decorative: false }, error: null }),
      };
      return query;
    }
    return links.from(table as keyof Omit<CmsLinkTables, "error">);
  },
  rpc: async (name: string) => {
    rpcs.push(name);
    return { data: null, error: new Error(MOVED_ON) };
  },
};

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => ACTOR }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: fakeClient }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const { publishContentAction, scheduleContentAction } = await import("./publish");
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();
const moves = [
  ["publish", "cms_publish", () => publishContentAction(POST, 4)],
  ["schedule", "cms_schedule", () => scheduleContentAction(POST, 4, inAnHour())],
] as const;

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  rpcs = [];
  failLinks = false;
  tables = { cms_content: [row], cms_content_published: [], cms_slug_redirects: [] };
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
});
