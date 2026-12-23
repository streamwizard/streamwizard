import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { fakeCmsLinks, type CmsLinkTables } from "@repo/cms/publish/link-tables.fixture";

// Planning an update to a live post, moving it and cancelling it. The checks
// of a first publish are in publish.test.ts.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const POST = "bbbbbbbb-0000-4000-8000-000000000002";
const IMAGE = "cccccccc-0000-4000-8000-000000000003";
const VERSION = "dddddddd-0000-4000-8000-000000000004";

const live = {
  id: POST,
  type: "blog",
  status: "published",
  title: "Hello",
  slug: "hello",
  excerpt: "A short summary that says what the post is about, long enough to pass.",
  summary: "In short.",
  body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }] },
  cover_asset_id: IMAGE as string | null,
  lock_version: 4,
  deleted_at: null as string | null,
  planned_revision_id: null as string | null,
  prerequisites: [],
  sections: [],
  credits: [{ author_id: ACTOR, position: 0 }],
  categories: [],
  tags: [],
  related: [],
  published: { slug: "hello" },
};

let row = live;
let refusal: string | null = null;
let calls: { name: string; args: Record<string, unknown> }[] = [];
const links = fakeCmsLinks(
  (): CmsLinkTables => ({
    cms_content: [row],
    cms_content_published: [],
    cms_slug_redirects: [],
    cms_assets: [{ id: IMAGE, alt: "OBS", is_decorative: false }],
  }),
);
let events: { type: string; payload: unknown }[] = [];

const fakeClient = {
  from: links.from,
  rpc: async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (refusal) return { data: null, error: { message: refusal } };
    return { data: { lock_version: 5, publish_at: args.p_publish_at }, error: null };
  },
};
const realAssertAdmin = await import("@/lib/auth/assert-admin");
let admin = true;
mock.module("@/lib/auth/assert-admin", () => ({
  ...realAssertAdmin,
  assertAdmin: async () => {
    if (!admin) throw new Error("Forbidden");
    return ACTOR;
  },
}));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: fakeClient }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const realEvents = { ...(await import("@repo/supabase/queries/platform/events")) };
mock.module("@repo/supabase/queries/platform/events", () => ({
  ...realEvents,
  logPlatformEvent: async (_client: unknown, event: (typeof events)[number]) => void events.push(event),
}));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const { movePlannedUpdateAction, scheduleContentAction, unscheduleContentAction } = await import("./schedule");

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

beforeEach(() => {
  row = live;
  refusal = null;
  calls = [];
  events = [];
  admin = true;
});
afterAll(() => {
  mock.restore();
  mock.module("@repo/supabase/queries/platform/events", () => realEvents);
});

describe("an update to a live post", () => {
  test("is planned with the lock version of the draft, and logged as an update", async () => {
    const at = inHours(24);
    expect(await scheduleContentAction(POST, 4, at)).toEqual({ error: null, lockVersion: 5, url: null });
    expect(calls).toEqual([
      {
        name: "cms_schedule",
        args: { p_content_id: POST, p_actor: ACTOR, p_expected_lock_version: 4, p_publish_at: at },
      },
    ]);
    expect(events).toMatchObject([{ type: "content.scheduled", payload: { publish_at: at, update: true } }]);
  });

  test("has to pass the checks", async () => {
    row = { ...live, cover_asset_id: null };
    expect((await scheduleContentAction(POST, 4, inHours(24))).error).toContain("cover");
    expect(calls).toEqual([]);
  });

  test("needs something to update", async () => {
    refusal = "cms_invalid: there are no changes to schedule";
    expect(await scheduleContentAction(POST, 4, inHours(24))).toMatchObject({
      error: "There's nothing to schedule: your draft is what's on the site.",
      lockVersion: null,
    });
    expect(events).toEqual([]);
  });
});

describe("another time", () => {
  const planned = { ...live, planned_revision_id: VERSION };

  test("doesn't look at the draft, which isn't what goes live", async () => {
    row = { ...planned, title: "", cover_asset_id: null };
    const at = inHours(48);
    expect(await movePlannedUpdateAction(POST, 4, at)).toEqual({ error: null, lockVersion: 5, url: null });
    expect(calls.map((call) => call.name)).toEqual(["cms_move_planned_update"]);
    expect(calls[0]?.args.p_publish_at).toBe(at);
  });

  test.each([
    ["the past", () => movePlannedUpdateAction(POST, 4, inHours(-1))],
    ["something that isn't a time", () => movePlannedUpdateAction(POST, 4, "tomorrow")],
    ["a draft someone else changed", () => movePlannedUpdateAction(POST, 3, inHours(1))],
  ])("refuses %s", async (_name, act) => {
    row = planned;
    expect((await act()).error).not.toBeNull();
    expect(calls).toEqual([]);
  });

  test("says so when the update is gone", async () => {
    refusal = "cms_invalid: this post has no planned update";
    expect((await movePlannedUpdateAction(POST, 4, inHours(1))).error).toBe(
      "That planned update is gone. Reload the page to see what's live.",
    );
  });
});

test("cancelling keeps the post live and logs it as an update", async () => {
  row = { ...live, planned_revision_id: VERSION };
  expect(await unscheduleContentAction(POST, 4)).toEqual({ error: null, lockVersion: 5, url: null });
  expect(calls.map((call) => call.name)).toEqual(["cms_unschedule"]);
  expect(events).toMatchObject([{ type: "content.unscheduled", payload: { update: true } }]);
});

test("a first publish isn't logged as an update", async () => {
  row = { ...live, status: "draft" };
  await scheduleContentAction(POST, 4, inHours(24));
  expect(events).toMatchObject([{ type: "content.scheduled", payload: { update: false } }]);
});

test("only an admin can plan, move or cancel", async () => {
  admin = false;
  row = { ...live, planned_revision_id: VERSION };
  for (const act of [
    () => scheduleContentAction(POST, 4, inHours(1)),
    () => movePlannedUpdateAction(POST, 4, inHours(1)),
    () => unscheduleContentAction(POST, 4),
  ]) {
    expect((await act()).error).not.toBeNull();
  }
  expect(calls).toEqual([]);
});
