import { afterAll, beforeEach, expect, mock, test } from "bun:test";

const SESSION_COOKIE = "sb-127-auth-token";
const session = JSON.stringify({
  access_token: "access",
  refresh_token: "refresh",
  token_type: "bearer",
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: "0c5e1c1a-6a0e-4b57-9a4e-2f3f8a0f6a11" },
});

const jar = new Map<string, string>();
const realHeaders = { ...(await import("next/headers")) };
mock.module("next/headers", () => ({
  ...realHeaders,
  cookies: async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    // Next removes a cookie by setting it empty with an expiry in the past.
    set: (name: string, value: string) => (value ? jar.set(name, value) : jar.delete(name)),
    delete: (name: string) => jar.delete(name),
  }),
}));

let authStatus = 204;
let requested: string[] = [];
const auth = Bun.serve({
  port: 0,
  fetch: (request) => {
    const url = new URL(request.url);
    requested.push(url.pathname + url.search);
    return authStatus === 204
      ? new Response(null, { status: 204 })
      : Response.json({ message: "no" }, { status: authStatus });
  },
});
const envBefore = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY };
process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${auth.port}`;
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";

const { endAllSessions, signOutBrowser } = await import("./sign-out");

beforeEach(() => {
  requested = [];
  jar.clear();
  jar.set("theme", "dark");
});
afterAll(() => {
  auth.stop(true);
  mock.module("next/headers", () => realHeaders);
  for (const [name, value] of [
    ["NEXT_PUBLIC_SUPABASE_URL", envBefore.url],
    ["NEXT_PUBLIC_SUPABASE_ANON_KEY", envBefore.key],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("a sign-out that works leaves no session cookie and no error", async () => {
  authStatus = 204;
  jar.set(SESSION_COOKIE, session);
  expect(await signOutBrowser()).toBeNull();
  expect([...jar.keys()]).toEqual(["theme"]);
});

test("the account's other sessions, such as the phone app's, go on", async () => {
  authStatus = 204;
  jar.set(SESSION_COOKIE, session);
  await signOutBrowser();
  expect(requested).toEqual(["/auth/v1/logout?scope=local"]);
});

test.each([500, 503, 429])("Auth answers %i: the browser is still signed out, and the caller hears why", async (status) => {
  authStatus = status;
  jar.set(SESSION_COOKIE, session);
  expect((await signOutBrowser())?.status).toBe(status);
  expect([...jar.keys()]).toEqual(["theme"]);
});

test("a session split over several cookies goes completely", async () => {
  authStatus = 500;
  jar.set(`${SESSION_COOKIE}.0`, session.slice(0, 100));
  jar.set(`${SESSION_COOKIE}.1`, session.slice(100));
  expect(await signOutBrowser()).not.toBeNull();
  expect([...jar.keys()]).toEqual(["theme"]);
});

test("signing out everywhere ends every session of the account, this browser's too", async () => {
  authStatus = 204;
  jar.set(SESSION_COOKIE, session);
  expect(await endAllSessions()).toBeNull();
  expect(requested).toEqual(["/auth/v1/logout?scope=global"]);
  expect([...jar.keys()]).toEqual(["theme"]);
});

test("when Auth can't end the sessions, this browser stays signed in to try again", async () => {
  authStatus = 500;
  jar.set(SESSION_COOKIE, session);
  expect((await endAllSessions())?.status).toBe(500);
  expect(jar.has(SESSION_COOKIE)).toBe(true);
});
