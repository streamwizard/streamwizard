import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { NextRequest } from "next/server";

/** A token Supabase Auth has to check itself (HS256, no key id). */
const token = (expiresIn: number) => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: "user-1", exp: Math.floor(Date.now() / 1000) + expiresIn })}.c2ln`;
};
const session = (expiresIn: number) =>
  JSON.stringify({
    access_token: token(expiresIn),
    refresh_token: "refresh",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    user: { id: "user-1" },
  });

let answer: () => Response;
const auth = Bun.serve({ port: 0, fetch: () => answer() });
const envBefore = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY };
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
afterAll(() => {
  auth.stop(true);
  process.env.NEXT_PUBLIC_SUPABASE_URL = envBefore.url;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = envBefore.key;
});

const { updateSession } = await import("./proxy");

// The client logs a failed refresh itself.
let log: ReturnType<typeof spyOn>;
beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${auth.port}`;
  answer = () => Response.json({ id: "user-1" });
  log = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  log.mockRestore();
});

/** Asks for a page, signed in with a session that is good for this many seconds, or signed out. */
async function visit(expiresIn: number | null, path = "/dashboard/clips?page=2") {
  const cookie = expiresIn === null ? null : `sb-127-auth-token=${encodeURIComponent(session(expiresIn))}`;
  const request = new NextRequest(`https://app.test${path}`, { headers: cookie ? { cookie } : {} });
  const response = await updateSession(request);
  return {
    location: response.headers.get("location"),
    setCookies: response.headers.getSetCookie(),
    cookieKept: response.headers.get("x-middleware-request-cookie") === cookie,
  };
}

test("signed in: the page renders", async () => {
  expect((await visit(3600)).location).toBeNull();
});

test("signed out: to the login page, with the way back", async () => {
  expect((await visit(null)).location).toBe("https://app.test/login?next=%2Fdashboard%2Fclips%3Fpage%3D2");
});

test("a session Supabase Auth refuses: to the login page", async () => {
  answer = () => Response.json({ code: 403, error_code: "bad_jwt", msg: "invalid JWT" }, { status: 403 });
  expect((await visit(3600)).location).toContain("/login");
});

test.each([500, 429])("Supabase Auth answers %i: no login page, and the session stays", async (status) => {
  answer = () => Response.json({ code: status, msg: "no" }, { status });
  for (const expiresIn of [3600, -60]) {
    expect(await visit(expiresIn)).toEqual({ location: null, setCookies: [], cookieKept: true });
  }
});

test("Supabase Auth is stopped: no login page for a session, still the login page without one", async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
  expect(await visit(3600)).toEqual({ location: null, setCookies: [], cookieKept: true });
  expect((await visit(null)).location).toContain("/login");
});
