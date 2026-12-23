import { beforeEach, describe, expect, test } from "bun:test";
import { createAgentKey } from "@repo/cms/agent/key";
import { withPostIds } from "@repo/cms";
import type { EditorRow } from "@repo/cms/draft/draft-row";
import { createRefusal, refusal, type CreateResult, type DraftStore } from "@/modules/cms-drafts/drafts";
import { proposalRefusal, type ProposeResult, type StoredProposal } from "@/modules/cms-drafts/proposals";
import { createCmsDraftRoutes } from "@/modules/cms-drafts/routes";

// The API of an admin's AI agent, with the database answered from here. What
// the database itself refuses is in cms_agent_drafts.test.sql.

const POST = "aaaaaaaa-0000-4000-8000-000000000001";
const PROPOSAL = "cccccccc-0000-4000-8000-000000000001";
const SECTION = "dddddddd-0000-4000-8000-000000000001";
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
  sections: [{ id: SECTION, position: 0, title: "One", anchor: "one", body: { type: "doc", content: [] } }],
  credits: [],
  categories: [],
  tags: [],
  related: [],
};

let created: Parameters<DraftStore["create"]>[];
let answer: CreateResult;
let proposed: StoredProposal[];
let proposeAnswer: ProposeResult;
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
  withPostIds: async (_type, draft) => withPostIds(draft, { "/guides/set-up-obs": { postId: POST } }),
  create: async (...call) => {
    created.push(call);
    return answer;
  },
  propose: async (_keyId, proposal) => {
    proposed.push(proposal);
    return proposeAnswer;
  },
};
const routes = createCmsDraftRoutes({
  store,
  find: async () => ({ id: "key-1", userId: "admin-1", name: "Claude", hash, works }),
  onUsed: () => {},
});

beforeEach(() => {
  created = [];
  proposed = [];
  proposeAnswer = { kind: "created", id: PROPOSAL };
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
/** The attributes of every link in the first paragraph. */
const linksOf = (body: unknown) => (body as any).content[0].content.flatMap((node: any) => node.marks?.map((mark: any) => mark.attrs) ?? []);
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
  test("five endpoints, and none that changes, publishes or deletes a post", () => {
    const all = routes.routes.filter(({ method }) => method !== "ALL").map(({ method, path }) => `${method} ${path}`);
    expect([...new Set(all)].sort()).toEqual(["GET /", "GET /:id", "POST /", "POST /:id/proposals", "POST /check"]);
  });

  test("a key that doesn't work gets into none of them", async () => {
    works = false;
    for (const [method, path] of [["GET", "/"], ["GET", `/${POST}`], ["POST", "/"], ["POST", "/check"], ["POST", `/${POST}/proposals`]] as const)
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

  test("gets the id of the post in a link to one, and none the agent wrote itself", async () => {
    const link = (href: string) => ({ type: "text", text: "this", marks: [{ type: "link", attrs: { href, postId: SECTION } }] });
    const content = [{ type: "paragraph", content: [link("/guides/set-up-obs"), link("/blog/other")] }];
    expect((await call("POST", "/", { ...blog, body: { type: "doc", content } })).status).toBe(201);
    expect(linksOf(created[0]![2].fields.body)).toEqual([{ href: "/guides/set-up-obs", postId: POST }, { href: "/blog/other" }]);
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

  test("says when fifty drafts of the key wait for a read", async () => {
    answer = { kind: "too_many_drafts" };
    const { status, body } = await call("POST", "/", blog);
    expect(status).toBe(409);
    expect(body.error).toBe("50 drafts from this key wait for a read. An admin has to read some first.");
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
  expect(refusal({ message: "cms_agent_too_many_drafts" })).toBeNull();
  expect(createRefusal({ message: "cms_agent_too_many_drafts" })).toEqual({ kind: "too_many_drafts" });
  expect(createRefusal({ message: "cms_agent_key_refused" })).toEqual({ kind: "key_refused" });
  expect(createRefusal({ message: "deadlock detected" })).toBeNull();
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

describe("a proposed change", () => {
  const propose = (change: object, version = 7) => call("POST", `/${POST}/proposals`, { contentVersion: version, ...change });
  const paragraph = (text: string) => [{ type: "paragraph", content: [{ type: "text", text }] }];

  test("is stored next to the post, with the text it was made on", async () => {
    const { status, body } = await propose({ title: "Set up OBS 32", body: "Start **here**.", note: "New version" });
    expect([status, body]).toEqual([201, { id: PROPOSAL, status: "open" }]);
    expect(proposed).toHaveLength(1);
    const { base, proposed: text, ...rest } = proposed[0]!;
    expect(rest).toEqual({ contentId: POST, contentVersion: 7, note: "New version" });
    expect(base).toMatchObject({ title: "Set up OBS", summary: "Short.", prerequisites: ["OBS"], body: { content: [] } });
    expect(text).toMatchObject({ title: "Set up OBS 32", summary: "Short.", prerequisites: ["OBS"] });
    expect(text.sections).toEqual(base.sections);
    expect(JSON.stringify(text.body)).toContain('"bold"');
    // Nothing but text, so taking it over can't carry a setting along.
    for (const side of [base, text])
      expect(Object.keys(side).sort()).toEqual([
        "body", "excerpt", "prerequisites", "sections", "seoDescription", "seoTitle", "summary", "title",
      ]);
    expect(created).toEqual([]);
  });

  test("can't set anything but text, on a live post either", async () => {
    const asked = { status: "published", publishAt: "2027-01-01T00:00:00Z", slug: "other", noindex: true, difficulty: "advanced" };
    const { status, body } = await propose({ title: "x", ...asked });
    expect(status).toBe(422);
    expect(body.problems.map(({ where }: { where: string }) => where)).toEqual(Object.keys(asked));
    expect(proposed).toEqual([]);
  });

  test("keeps the sections it names, adds the ones without an id, and drops the rest", async () => {
    await propose({ sections: [{ title: "New", body: "Text" }, { id: SECTION, title: "Renamed" }] });
    expect(proposed[0]!.proposed.sections).toMatchObject([
      { title: "New", anchor: null, body: { content: paragraph("Text") } },
      { id: SECTION, title: "Renamed", anchor: "one", body: { content: [] } },
    ]);
    await propose({ sections: [] });
    expect(proposed[1]!.proposed.sections).toEqual([]);
  });

  test("names every problem, and stores nothing", async () => {
    const where = async (change: object) => (await propose(change)).body.problems?.map((one: { where: string }) => one.where);
    expect(await where({ body: "<b>x</b>", sections: [{ id: SECTION, body: "[x](javascript:alert(1))" }] })).toEqual([
      "body", "sections.0.body",
    ]);
    expect(await where({ sections: [{ id: POST }] })).toEqual(["sections.0.id"]);
    expect(await where({ sections: [{ id: SECTION }, { id: SECTION }] })).toEqual(["sections.1.id"]);
    expect(await where({ sections: [{ title: "No text" }] })).toEqual(["sections.0"]);
    expect(await where({ body: { type: "doc", content: [{ type: "image", attrs: { assetId: POST, alt: "x" } }] } })).toEqual(["body"]);
    expect(await where({ title: "Set up OBS" })).toEqual([""]);
    expect(await where({ title: "x".repeat(201), note: "x".repeat(301) })).toEqual(["note", "title"]);
    loaded = { type: "blog", sections: [] };
    expect(await where({ sections: [], prerequisites: ["x"] })).toEqual(["sections", "prerequisites"]);
    expect(proposed).toEqual([]);
  });

  test("leaves a picture that is in the post already alone, also when its file is gone", async () => {
    const image = { type: "doc", content: [{ type: "image", attrs: { assetId: POST, alt: "Shot" } }] };
    loaded = { body: image as never };
    expect((await propose({ body: { ...image, content: [...image.content, ...paragraph("More")] } })).status).toBe(201);
  });

  test("keeps the id a link in the post has, whatever the agent makes of it", async () => {
    const text = (postId?: string) => {
      const mark = { type: "link", attrs: { href: "/blog/news", ...(postId && { postId }) } };
      return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "this", marks: [mark] }] }] };
    };
    loaded = { body: text(POST) as never };
    // The same text as Markdown, and with another id: nothing changed.
    expect((await propose({ body: "[this](/blog/news)" })).body.problems[0].message).toBe("This is what the post says already.");
    expect((await propose({ body: text(SECTION) })).status).toBe(422);
    expect((await propose({ body: "[that](/blog/news) and [more](/blog/more)" })).status).toBe(201);
    expect(linksOf(proposed[0]!.proposed.body)).toEqual([{ href: "/blog/news", postId: POST }, { href: "/blog/more" }]);
  });

  test("on an older text has to be made again", async () => {
    expect((await propose({ title: "x" }, 6)).status).toBe(409);
    expect(proposed).toEqual([]);
    proposeAnswer = { kind: "changed" };
    expect((await propose({ title: "x" })).status).toBe(409);
  });

  test("needs a post that is there and that can be read", async () => {
    for (const [post, status] of [
      [null, 404], [{ deleted_at: "2026-12-22T10:00:00Z" }, 404], [{ body: { type: "doc", attrs: { v: 999 }, content: [] } }, 503],
    ] as const) {
      loaded = post as typeof loaded;
      expect((await propose({ title: "x" })).status).toBe(status);
    }
    expect((await call("POST", "/nope/proposals", { contentVersion: 7, title: "x" })).status).toBe(404);
    expect(proposed).toEqual([]);
  });

  test("passes on what the database refuses", async () => {
    const refused = (message: string, details?: string) => proposalRefusal({ message, details });
    expect(refused("cms_agent_too_many_proposals")).toEqual({ kind: "too_many_proposals" });
    expect(refused("cms_conflict")).toEqual({ kind: "changed" });
    expect(refused("cms_not_found")).toEqual({ kind: "not_found" });
    expect(refused("cms_agent_key_refused")).toEqual({ kind: "key_refused" });
    expect(refused("deadlock detected")).toBeNull();
    for (const [answer, status] of [
      [{ kind: "too_many_proposals" }, 409], [{ kind: "key_refused" }, 401], [{ kind: "too_many_writes", retryAfterS: 9 }, 429],
    ] as const) {
      proposeAnswer = answer;
      expect((await propose({ title: "x" })).status).toBe(status);
    }
  });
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
      sections: [{ id: SECTION, title: "One", body: { type: "doc", content: [] } }],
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
