import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

// The lookup behind the take-down dialogs. A failure has to look like one:
// "nothing links here" would be the wrong thing to tell someone.

const POST = "eeeeeeee-0000-4000-8000-000000000001";
const GUIDE = "eeeeeeee-0000-4000-8000-000000000002";

type Answer = { data: unknown; error: unknown };
let post: Answer;
let rows: Answer;
let rpcs: unknown[] = [];
let reports: unknown[] = [];

/** Answers the post's own row and the one function the action may call. */
const fakeClient = {
  from: () => {
    const query = { select: () => query, eq: () => query, abortSignal: () => query, maybeSingle: async () => post };
    return query;
  },
  rpc: (name: string, args: unknown) => {
    rpcs.push({ name, args });
    return { abortSignal: async () => rows };
  },
};

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => "admin" }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: fakeClient }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (error: unknown) => void reports.push(error) }));

spyOn(await import("@/lib/cms/publish/site-host"), "siteHost").mockImplementation(() => "site.test");
const { checkLinksAction, linkedFromAction } = await import("./links");

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  rpcs = [];
  reports = [];
  post = { data: { type: "guide", slug: "set-up-obs", published: { slug: "set-up-obs" }, old: [] }, error: null };
  rows = { data: [], error: null };
});

describe("linkedFromAction", () => {
  test("lists the posts, and asks with the site's own addresses", async () => {
    rows.data = [{ content_id: GUIDE, type: "guide", title: "Alerts", status: "published", live_link: true, draft_link: true }];
    expect(await linkedFromAction(POST)).toEqual({
      error: null,
      linked: {
        live: true,
        posts: [{ id: GUIDE, type: "guide", title: "Alerts", status: "published", place: "live" }],
        pinned: [],
      },
    });
    expect(rpcs).toEqual([
      {
        name: "cms_linked_from",
        args: {
          p_content_id: POST,
          p_base_paths: { blog: "/blog", guide: "/guides", challenge: "/minecraft-challenges" },
          p_site_host: "site.test",
        },
      },
    ]);
  });

  test("knows a renamed guide is linked by hand under its old slug", async () => {
    post.data = {
      type: "guide",
      slug: "srt-or-srtla",
      published: { slug: "srt-or-srtla" },
      old: [{ old_slug: "srt-vs-srtla-vs-rtmp" }],
    };
    expect((await linkedFromAction(POST)).linked?.pinned).toEqual(["the Cloud OBS page", "the docs"]);
  });

  test("a failed lookup is an answer of its own", async () => {
    rows = { data: null, error: new Error("canceling statement due to statement timeout") };
    expect(await linkedFromAction(POST)).toEqual({ error: "Couldn't check which posts link here.", linked: null });
    expect(reports).toHaveLength(1);
  });

  test("a bad id never reaches the database", async () => {
    expect((await linkedFromAction("nope")).linked).toBeNull();
    expect(rpcs).toEqual([]);
  });
});

describe("checkLinksAction", () => {
  test("a bad list never reaches the database, and says the check failed", async () => {
    const tooMany = Array.from({ length: 501 }, () => "/blog/a");
    for (const hrefs of [["x".repeat(2049)], tooMany]) {
      expect(await checkLinksAction(hrefs)).toMatchObject({ error: expect.any(String), targets: null });
    }
  });

  test("links that aren't ours need no lookup", async () => {
    expect(await checkLinksAction(["https://other.test/blog/a", "/pricing"])).toEqual({ error: null, targets: {} });
  });
});
