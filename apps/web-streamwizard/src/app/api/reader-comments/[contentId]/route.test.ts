import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";

// Whose eyes the comments are read with. What each of them may see is decided
// by read_reader_comments (pgTAP: reader_comments.test.sql).

const OPEN = "eeeeeeee-0000-4000-8000-000000000001";
const CLOSED = "eeeeeeee-0000-4000-8000-000000000002";

let cookie: boolean;
let user: string | null;
let failing: boolean;
let asked: string[];

const comment = (state: string) => ({
  id: "c1",
  name: "lee",
  team: false,
  body: "Hi",
  posted_at: "2026-12-22T10:00:00Z",
  state,
  mine: state !== "visible",
  user_id: "u1",
});
const client = (who: string) => ({
  auth: { getClaims: async () => ({ data: user ? { claims: { sub: user } } : null, error: null }) },
  from: () => ({ select: async () => ({ data: [{ content_id: OPEN }], error: null }) }),
  rpc: async (_: string, args: { p_content_id: string; p_page: number }) => {
    asked.push(`${who} ${args.p_page}`);
    if (failing) return { data: null, error: { message: "relation secret" } };
    const viewer = who === "reader" ? { name: "lee", blocked: false } : null;
    return { data: { open: true, has_more: false, viewer, comments: [comment(viewer ? "waiting" : "visible")] }, error: null };
  },
});

const real = {
  auth: { ...(await import("@/lib/auth")) },
  server: { ...(await import("@repo/supabase/next/server")) },
  admin: { ...(await import("@repo/supabase/next/admin")) },
  sentry: { ...(await import("@repo/sentry")) },
};
mock.module("@/lib/auth", () => ({ ...real.auth, hasSessionCookie: async () => cookie }));
mock.module("@repo/supabase/next/server", () => ({ ...real.server, createClient: async () => client("reader") }));
mock.module("@repo/supabase/next/admin", () => ({ ...real.admin, supabaseAdmin: client("everyone") }));
mock.module("@repo/sentry", () => ({ ...real.sentry, reportError: () => {} }));
afterAll(() => {
  mock.module("@/lib/auth", () => real.auth);
  mock.module("@repo/supabase/next/server", () => real.server);
  mock.module("@repo/supabase/next/admin", () => real.admin);
  mock.module("@repo/sentry", () => real.sentry);
});
const { GET } = await import("./route");

const get = async (id: string, query = "") => {
  const response = await GET(new NextRequest(`https://site.example/api/reader-comments/${id}${query}`), {
    params: Promise.resolve({ contentId: id }),
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
};

beforeEach(() => {
  cookie = false;
  user = null;
  failing = false;
  asked = [];
});

test("visitors share what everyone may see", async () => {
  const first = await get(OPEN);
  await get(OPEN.toUpperCase());
  expect(asked).toEqual(["everyone 1"]);
  expect(first.body).toMatchObject({ viewer: null, comments: [{ state: "visible", mine: false }] });
  expect(JSON.stringify(first.body)).not.toContain("u1");
});

test("a signed-in reader is read with their own session, every time", async () => {
  cookie = true;
  user = "u1";
  const own = await get(OPEN, "?page=2");
  await get(OPEN, "?page=2");
  expect(asked).toEqual(["reader 2", "reader 2"]);
  expect(own.body).toMatchObject({ viewer: { name: "lee" }, comments: [{ state: "waiting", mine: true }] });
  expect(JSON.stringify(own.body)).not.toContain("u1");
  // And what was theirs doesn't turn up for a visitor.
  cookie = false;
  expect((await get(OPEN, "?page=2")).body.comments[0].state).toBe("visible");
});

test("a cookie whose session ended gets what a visitor gets", async () => {
  cookie = true;
  expect((await get(OPEN, "?page=3")).body.viewer).toBeNull();
  expect(asked).toEqual(["everyone 3"]);
});

test("no answer is kept by a browser or a proxy", async () => {
  for (const id of [OPEN, CLOSED, "x"]) expect((await get(id, "?page=4")).headers.get("cache-control")).toBe("private, no-store");
});

test("a post whose comments are closed, or an id that isn't one, reaches no query", async () => {
  cookie = true;
  user = "u1";
  expect(await get(CLOSED)).toMatchObject({ status: 200, body: { open: false, comments: [] } });
  for (const [id, query] of [["x", ""], [OPEN, "?page=0"], [OPEN, "?page=51"], [OPEN, "?page=1.5"], [OPEN, "?page=x"]] as const) {
    expect((await get(id, query)).status).toBe(400);
  }
  expect(asked).toEqual([]);
});

test("a failure is a 503 without the reason", async () => {
  failing = true;
  cookie = true;
  user = "u1";
  const failed = await get(OPEN);
  expect(failed.status).toBe(503);
  expect(JSON.stringify(failed.body)).not.toContain("secret");
});
