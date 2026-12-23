import { beforeEach, expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase/types/supabase";
import { linkDoc, readyRow } from "@repo/cms/publish/post.fixture";
import { loadReadyDrafts, newOwnChecks, type OwnChecks } from "./ready-drafts";

type Row = Record<string, unknown> & { id: string };

let drafts: Row[] = [];
let count: number | null = null;
let live: Row[] = [];
let alt = "OBS";
let down: string | null = null;
let textsRead: string[] = [];
let checks: OwnChecks;

const answer = async (url: string | URL | Request) => {
  const { pathname, searchParams } = new URL(String(url));
  const table = pathname.split("/").at(-1)!;
  if (table === down) return Response.json({ message: `${table} is down` }, { status: 400 });
  const rows = () => {
    if (table === "cms_assets") return [{ id: readyRow().cover_asset_id, alt, is_decorative: false }];
    if (table === "cms_content_published") return live.filter(({ slug }) => searchParams.get("slug")?.includes(String(slug)));
    if (table !== "cms_content") return [];
    if (searchParams.get("order")) return drafts;
    if (!searchParams.has("id")) return [];
    const asked = drafts.filter(({ id }) => searchParams.get("id")?.includes(id));
    textsRead.push(...asked.map(({ id }) => id));
    return asked;
  };
  const found = rows();
  return Response.json(found, { headers: { "content-range": `0-0/${count ?? found.length}` } });
};
const client = createClient<Database>("http://localhost", "test", {
  global: { fetch: answer as typeof fetch },
  auth: { persistSession: false },
});

const draft = (id: string, more: Record<string, unknown> = {}): Row =>
  ({ ...readyRow({ id, slug: id, title: id, review_state: "none", reviewed_at: null, draft_saved_at: null }), ...more }) as Row;
const load = () => loadReadyDrafts(client, "site.test", checks);
const ready = async () => (await load()).drafts.map(({ id }) => id);

beforeEach(() => {
  drafts = [];
  count = null;
  live = [];
  alt = "OBS";
  down = null;
  textsRead = [];
  checks = newOwnChecks();
});

test("has the drafts the publish dialog lets through, and no other", async () => {
  drafts = [
    draft("ready"),
    draft("no-title", { title: "  " }),
    draft("no-link", { body: linkDoc(["gone", "https://site.test/blog/nowhere"]) }),
    draft("taken"),
    draft("newer", { body: { type: "doc", attrs: { v: 99 }, content: [] } }),
    draft("untitled-0a1b2c3d"),
  ];
  live = [{ id: "other", slug: "taken", title: "Live" }];
  expect(await ready()).toEqual(["ready"]);
});

test("counts what is only worth a look", async () => {
  drafts = [draft("a", { summary: "" }), draft("b")];
  expect((await load()).drafts.map(({ id, warnings }) => [id, warnings])).toEqual([["a", 1], ["b", 0]]);
});

test("reads a text again only when the post changed, and looks up the rest every time", async () => {
  drafts = [draft("a"), draft("b", { excerpt: " " })];
  expect(await ready()).toEqual(["a"]);
  expect(textsRead).toEqual(["a", "b"]);

  textsRead = [];
  drafts[1] = draft("b", { updated_at: "2026-12-22T10:00:00+00:00" });
  expect(await ready()).toEqual(["a", "b"]);
  expect(textsRead).toEqual(["b"]);

  textsRead = [];
  live = [{ id: "other", slug: "a", title: "Live" }];
  expect(await ready()).toEqual(["b"]);
  alt = "";
  expect(await ready()).toEqual([]);
  expect(textsRead).toEqual([]);
});

test.each(["cms_content", "cms_content_published", "cms_assets", "cms_slug_redirects"])(
  "doesn't call anything ready when %s can't be read",
  async (table) => {
    drafts = [draft("a", { body: linkDoc(["other", "/blog/other"]) })];
    down = table;
    await expect(load()).rejects.toMatchObject({ message: `${table} is down` });
  },
);

test("says how many drafts it didn't look at", async () => {
  drafts = [draft("a"), draft("b")];
  count = 7;
  expect(await load()).toMatchObject({ checked: 2, unchecked: 5 });
});
