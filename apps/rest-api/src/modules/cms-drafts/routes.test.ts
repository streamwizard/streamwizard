import { beforeEach, describe, expect, test } from "bun:test";
import { createAgentKey } from "@repo/cms/agent/key";
import type { EditorRow } from "@repo/cms/draft/draft-row";
import { refusal, type CreateResult, type DraftStore } from "@/modules/cms-drafts/drafts";
import { createCmsDraftRoutes } from "@/modules/cms-drafts/routes";

// The API of an admin's AI agent, with the database answered from here. What
// the database itself refuses is in cms_agent_drafts.test.sql.

const POST = "aaaaaaaa-0000-4000-8000-000000000001";
const IMAGE = "bbbbbbbb-0000-4000-8000-000000000001";
const { key, hash } = createAgentKey();

const row = {
  id: POST,
  type: "guide",
  status: "published",
  review_state: "none",
  content_version: 7,
  lock_version: 9,
  deleted_at: null as string | null,
  title: "Set up OBS",
  slug: "set-up-obs",
  excerpt: null,
  summary: "Short.",
  seo_title: null,
  seo_description: null,
  canonical_url: "https://example.com/private",
  difficulty: "beginner",
  estimated_minutes: 5,
  prerequisites: [{ text: "OBS" }],
  body: { type: "doc", attrs: { v: 3 }, content: [] },
  sections: [{ id: "s1", position: 0, title: "One", anchor: "one", body: { type: "doc", content: [] } }],
  credits: [],
  categories: [],
  tags: [],
  related: [],
};

let created: Parameters<DraftStore["create"]>[];
let answer: CreateResult;
let loaded: Partial<typeof row> | null;
let works: boolean;
let listed: unknown[];

const store: DraftStore = {
  list: async (query) => {
    listed.push(query);
    const post = { ...row, updated_at: "2026-12-22T10:00:00Z", published: { snapshot_at: "x" }, stats: { views: 3 } };
    return { rows: [post as never], total: 1 };
  },
  load: async () => loaded && ({ ...row, ...loaded } as unknown as EditorRow),
  missingImages: async (ids) => ids.filter((id) => id !== IMAGE),
  slugUse: async () => null,
  links: async () => null,
  create: async (...call) => {
    created.push(call);
    return answer;
  },
};
const routes = createCmsDraftRoutes({
  store,
  find: async () => ({ id: "key-1", userId: "admin-1", name: "Claude", hash, works }),
  onUsed: () => {},
});

beforeEach(() => {
  created = [];
  listed = [];
  answer = { kind: "created", id: POST };
  loaded = {};
  works = true;
});

async function call(method: string, path: string, body?: unknown) {
  const response = await routes.request(path, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, headers: response.headers, body: (await response.json().catch(() => null)) as any };
}
const blog = { type: "blog", title: "OBS 32 is out", body: "## What's new\n\nA **lot**." };
const guide = {
  type: "guide",
  title: "Set up OBS",
  body: "Start here.",
  sections: [{ title: "Install", body: "- Download\n- Run" }],
  difficulty: "beginner",
  estimatedMinutes: 10,
  prerequisites: ["A PC"],
};

describe("what there is", () => {
  test("four endpoints, and none that changes, publishes or deletes a post", () => {
    const all = routes.routes.filter(({ method }) => method !== "ALL").map(({ method, path }) => `${method} ${path}`);
    expect([...new Set(all)].sort()).toEqual(["GET /", "GET /:id", "POST /", "POST /check"]);
  });

  test("a key that doesn't work gets into none of them", async () => {
    works = false;
    for (const [method, path] of [["GET", "/"], ["GET", `/${POST}`], ["POST", "/"], ["POST", "/check"]] as const)
      expect((await call(method, path, method === "POST" ? blog : undefined)).status).toBe(401);
    expect(created).toEqual([]);
    expect(listed).toEqual([]);
  });

  test("a key goes in the header, not in the address", async () => {
    expect((await routes.request(`/?key=${key}`)).status).toBe(401);
  });
});

describe("a new draft", () => {
  test("is stored for the key, cleaned and complete", async () => {
    const { status, body } = await call("POST", "/", guide);
    expect(status).toBe(201);
    expect(body).toEqual({ id: POST, status: "draft", reviewState: "requested" });
    const [keyId, type, { fields, sections }] = created[0]!;
    expect([keyId, type]).toEqual(["key-1", "guide"]);
    expect(fields).toMatchObject({
      title: "Set up OBS",
      slug: "set-up-obs",
      excerpt: null,
      body_text: "Start here.",
      difficulty: "beginner",
      estimated_minutes: 10,
      prerequisites: [{ text: "A PC" }],
    });
    expect(sections).toMatchObject([{ title: "Install", anchor: "install", body_text: "Download\nRun" }]);
  });

  test("never carries a column that decides where, when or to whom it shows", async () => {
    await call("POST", "/", blog);
    expect(Object.keys(created[0]![2].fields).sort()).toEqual([
      "body", "body_text", "difficulty", "estimated_minutes", "excerpt", "prerequisites", "reading_time_minutes",
      "seo_description", "seo_title", "slug", "summary", "title", "toc", "word_count",
    ]);
  });

  test("can't be published, scheduled, hidden or handed to someone, whatever is asked", async () => {
    const asked = {
      status: "published", publish: true, publishAt: "2027-01-01T00:00:00Z", publish_at: "2027-01-01T00:00:00Z",
      reviewState: "approved", noindex: true, commentsEnabled: false, canonicalUrl: "https://example.com",
      isFeatured: true, authorIds: [POST], id: POST, deletedAt: null,
    };
    for (const path of ["/", "/check"]) {
      const { status, body } = await call("POST", path, { ...blog, ...asked });
      expect(status).toBe(422);
      expect(body.problems).toEqual(
        Object.keys(asked).map((where) => ({ where, message: "An agent can't set this. Leave it out." })),
      );
    }
    for (const [method, path] of [
      ["POST", `/${POST}/publish`], ["POST", `/${POST}`], ["PUT", `/${POST}`], ["PATCH", `/${POST}`], ["DELETE", `/${POST}`],
    ] as const)
      expect((await call(method, path, { status: "published" })).status).toBe(404);
    expect(created).toEqual([]);
  });

  test("isn't stored while something is wrong with the text, and every problem is named", async () => {
    const { status, body } = await call("POST", "/", {
      ...guide,
      body: "Click <b>here</b>.",
      sections: [
        { title: "One", body: "[x](javascript:alert(1))" },
        { title: "Two", body: { type: "doc", content: [{ type: "iframe" }] } },
      ],
    });
    expect(status).toBe(422);
    expect(body.problems.map(({ where }: { where: string }) => where)).toEqual(["body", "sections.0.body", "sections.1.body"]);
    // One bad section is enough, also when the rest is fine.
    const one = await call("POST", "/", { ...guide, sections: [...guide.sections, { title: "Two", body: "<i>x</i>" }] });
    expect(one.body.problems.map(({ where }: { where: string }) => where)).toEqual(["sections.1.body"]);
    expect(created).toEqual([]);
  });

  test("has the limits a live post has", async () => {
    const where = async (change: object) =>
      (await call("POST", "/", { ...guide, ...change })).body.problems?.map((problem: { where: string }) => problem.where);
    expect(await where({ title: "" })).toEqual(["title"]);
    expect(await where({ title: "x".repeat(201) })).toEqual(["title"]);
    expect(await where({ title: "A <b>title</b>" })).toEqual(["title"]);
    expect(await where({ slug: "Not a slug" })).toEqual(["slug"]);
    expect(await where({ excerpt: "x".repeat(301), seoTitle: "a\u0000" })).toEqual(["excerpt", "seoTitle"]);
    expect(await where({ sections: Array(51).fill(guide.sections[0]) })).toEqual(["sections"]);
    expect(await where({ sections: [{ title: "", body: "a", anchor: "x" }] })).toEqual(["sections.0.title", "sections.0.anchor"]);
    expect(await where({ prerequisites: ["<i>x</i>"] })).toEqual(["prerequisites.0"]);
    expect(await where({ body: 4 })).toEqual(["body"]);
    expect(await where({ type: "challenge" })).toEqual(["type"]);
    expect((await call("POST", "/", { ...blog, sections: [] })).body.problems[0].where).toBe("sections");
    expect(created).toEqual([]);
  });

  test("only shows pictures that are in the media library", async () => {
    const image = (assetId: string) => ({ type: "doc", content: [{ type: "image", attrs: { assetId, alt: "Shot" } }] });
    expect((await call("POST", "/", { ...blog, body: image(IMAGE) })).status).toBe(201);
    const { status, body } = await call("POST", "/", { ...blog, body: image(POST) });
    expect(status).toBe(422);
    expect(body.problems).toEqual([{ where: "body", message: `There is no image ${POST} in the media library.` }]);
    expect(created).toHaveLength(1);
  });

  test("says when to come back after sixty writes, and refuses a key that stopped meanwhile", async () => {
    answer = { kind: "too_many_writes", retryAfterS: 90 };
    const late = await call("POST", "/", blog);
    expect([late.status, late.headers.get("retry-after")]).toEqual([429, "90"]);
    answer = { kind: "key_refused" };
    expect((await call("POST", "/", blog)).status).toBe(401);
  });

  test("has to be JSON, and not too large", async () => {
    expect((await call("POST", "/", "{ nope")).status).toBe(422);
    expect((await call("POST", "/", { ...blog, body: "a ".repeat(300_000) })).status).toBe(413);
    expect(created).toEqual([]);
  });
});

test("the database's refusals are told apart from its failures", () => {
  expect(refusal({ message: "cms_agent_key_refused" })).toEqual({ kind: "key_refused" });
  expect(refusal({ message: "cms_agent_too_many_writes", details: "1800" })).toEqual({ kind: "too_many_writes", retryAfterS: 1800 });
  expect(refusal({ message: "deadlock detected" })).toBeNull();
});

test("a check stores nothing and says what a person still has to do", async () => {
  const good = await call("POST", "/check", blog);
  expect(good.status).toBe(200);
  expect(good.body.problems).toEqual([]);
  expect(good.body.checks).toContainEqual({ severity: "error", message: "Pick a cover image." });
  const bad = await call("POST", "/check", { ...blog, body: "<b>x</b>" });
  expect(bad.status).toBe(200);
  expect(bad.body).toMatchObject({ problems: [{ where: "body" }], checks: [] });
  const tone = await call("POST", "/check", { ...blog, body: "A seamless setup!" });
  expect(JSON.stringify(tone.body.checks)).toContain("seamless");
  expect(created).toEqual([]);
});

describe("reading", () => {
  test("lists posts with what tells them apart", async () => {
    const { status, body } = await call("GET", "/?type=guide&status=published&page=2");
    expect(status).toBe(200);
    expect(listed).toEqual([{ type: "guide", status: "published", page: 2 }]);
    expect(body).toEqual({
      drafts: [
        {
          id: POST, type: "guide", status: "published", reviewState: "none", title: "Set up OBS", slug: "set-up-obs",
          onSite: true, updatedAt: "2026-12-22T10:00:00Z",
        },
      ],
      page: 2,
      total: 1,
    });
    expect((await call("GET", "/?trash=1")).status).toBe(400);
  });

  test("gives the text of one post and its version, and nothing about people or settings", async () => {
    const { status, body } = await call("GET", `/${POST}`);
    expect(status).toBe(200);
    expect(body).toEqual({
      id: POST, type: "guide", status: "published", reviewState: "none", contentVersion: 7,
      title: "Set up OBS", slug: "set-up-obs", excerpt: "", summary: "Short.", seoTitle: "", seoDescription: "",
      difficulty: "beginner", estimatedMinutes: 5, prerequisites: ["OBS"],
      body: { type: "doc", content: [] },
      sections: [{ id: "s1", title: "One", body: { type: "doc", content: [] } }],
    });
  });

  test("a post in the trash isn't there, nor is one that doesn't exist", async () => {
    loaded = { deleted_at: "2026-12-22T10:00:00Z" };
    expect((await call("GET", `/${POST}`)).status).toBe(404);
    loaded = null;
    expect((await call("GET", `/${POST}`)).status).toBe(404);
    expect((await call("GET", "/not-an-id")).status).toBe(404);
  });

  test("a text written by a newer deploy is left for later", async () => {
    loaded = { body: { type: "doc", attrs: { v: 999 }, content: [] } };
    expect((await call("GET", `/${POST}`)).status).toBe(503);
  });
});
