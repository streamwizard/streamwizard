import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { NextRequest, NextResponse } from "next/server";

let claims: Record<string, unknown> | null = null;
let admin = false;
let authDown = false;
let roleLookupFails = false;
let refreshedCookie = false;

mock.module("@repo/supabase/next/proxy", () => ({
  refreshSession: async () => {
    const response = NextResponse.next();
    if (refreshedCookie) response.cookies.set("sb-test-auth-token", "rotated");
    return { response, claims, authDown };
  },
}));
// Spread the real exports: bun shares module mocks across test files, and a
// later file can't add names to a module this one mocked first.
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: {} }));
// A copy, so the real functions can be put back for the test files after this one.
const realRoleQueries = { ...(await import("@repo/supabase/queries/auth/roles")) };
mock.module("@repo/supabase/queries/auth/roles", () => ({
  ...realRoleQueries,
  getAdminRoleId: async () => {
    if (roleLookupFails) throw new Error("connection refused");
    return admin ? "role-1" : null;
  },
}));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));

const { proxy, config } = await import("./proxy");
// Next's own matcher compiler, so the test sees exactly what the build does.
// Exported at runtime but missing from Next's type declarations.
const { getMiddlewareMatchers } = (await import("next/dist/build/analysis/get-page-static-info")) as unknown as {
  getMiddlewareMatchers: (matcher: unknown, config: { i18n: undefined; basePath: string }) => { regexp: string }[];
};

afterAll(() => {
  mock.module("@repo/supabase/queries/auth/roles", () => realRoleQueries);
});

/** What a session's token says once its authenticator code is verified: aal2, and when the code was entered. */
const verified = (sub: string, hoursAgo = 0) => ({
  sub,
  aal: "aal2",
  amr: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) - hoursAgo * 3600 }],
});

async function hit(path: string, headers: Record<string, string> = {}) {
  const res = await proxy(new NextRequest(`https://admin.test${path}`, { headers }));
  const location = res.headers.get("location");
  return location ? new URL(location).pathname : null;
}

// Stubbed so the test output stays clean and so Next's console patching
// (loaded by other test files) is never hit.
let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
});

/** A save from an open tab, the way Next's action caller sends it. */
const act = (path = "/content/post-1") =>
  proxy(new NextRequest(`https://admin.test${path}`, { method: "POST", headers: { "Next-Action": "7f00" }, body: "[]" }));

/** Where a page request is sent, query included. */
async function sentTo(path: string, headers: Record<string, string> = {}) {
  const location = (await proxy(new NextRequest(`https://admin.test${path}`, { headers }))).headers.get("location");
  const url = new URL(location!);
  expect(url.origin).toBe("https://admin.test");
  return { path: url.pathname, next: url.searchParams.get("next"), error: url.searchParams.get("error") };
}

beforeEach(() => {
  claims = null;
  admin = false;
  authDown = false;
  roleLookupFails = false;
  refreshedCookie = false;
});

describe("web-admin proxy gate", () => {

  test("anonymous page and RSC requests are redirected before render", async () => {
    expect(await hit("/users")).toBe("/login");
    expect(await hit("/users?_rsc=abc", { RSC: "1", "Next-Router-State-Tree": "%5B%5D" })).toBe("/login");
    expect(await hit("/")).toBe("/login");
  });

  test("non-admins go to /no-access", async () => {
    claims = verified("u1");
    expect(await hit("/overview")).toBe("/no-access");
  });

  test("single-factor admins must verify", async () => {
    claims = { sub: "u1", aal: "aal1", amr: [{ method: "oauth" }] };
    admin = true;
    expect(await hit("/overview")).toBe("/auth/verify");
  });

  test("strong admin sessions pass", async () => {
    claims = verified("u1");
    admin = true;
    expect(await hit("/overview")).toBeNull();
  });

  test("a code entered too long ago has to be entered again", async () => {
    claims = verified("u1", 13);
    admin = true;
    expect(await hit("/overview")).toBe("/auth/verify");
    claims = verified("u1", 11);
    expect(await hit("/overview")).toBeNull();
  });

  test("aal2 without a time for the code must verify", async () => {
    claims = { sub: "u1", aal: "aal2" };
    admin = true;
    expect(await hit("/overview")).toBe("/auth/verify");
  });

  test("passkey sign-in no longer counts as a second factor (SW-483)", async () => {
    claims = { sub: "u1", aal: "aal1", amr: [{ method: "passkey" }] };
    admin = true;
    expect(await hit("/users")).toBe("/auth/verify");
  });

  test("auth, login and api paths stay reachable", async () => {
    for (const path of ["/login", "/auth/verify", "/auth/setup", "/auth/callback", "/no-access", "/api/health", "/monitoring"]) {
      expect(await hit(path)).toBeNull();
    }
    expect(await hit("/loginx")).toBe("/login");
  });

  test("the matcher runs the proxy on every page, file-like paths included (SW-485)", () => {
    const [matcher] = getMiddlewareMatchers(config.matcher, { i18n: undefined, basePath: "" });
    expect(matcher).toBeDefined();
    const runsProxy = (path: string) => new RegExp(matcher!.regexp).test(path);
    // Dynamic routes accept these; skipping them skipped the admin gate.
    for (const path of ["/discord/tickets/12.css", "/discord/tickets/12.html", "/users/abc.png", "/vms/pve1.ico/101", "/overview", "/login"]) {
      expect(runsProxy(path)).toBe(true);
    }
    for (const path of ["/_next/static/chunks/app.js", "/_next/image", "/favicon.ico", "/icon.png", "/apple-icon.png"]) {
      expect(runsProxy(path)).toBe(false);
    }
  });
});

describe("a refused server action", () => {
  test("gets a plain-text answer instead of a redirect", async () => {
    const answers: [() => void, number, string][] = [
      [() => {}, 401, "signed out"],
      [() => void (claims = verified("u1")), 403, "admin access"],
      [() => ((claims = { sub: "u1", aal: "aal1" }), (admin = true)), 403, "authenticator app"],
      [() => ((claims = verified("u1", 13)), (admin = true)), 403, "authenticator app"],
      [() => ((claims = null), (authDown = true)), 503, "Can't check your sign-in"],
    ];
    for (const [arrange, status, words] of answers) {
      arrange();
      const response = await act();
      expect(response.status).toBe(status);
      expect(response.headers.get("location")).toBeNull();
      // Next only passes the body on when the type is exactly this, no charset.
      expect(response.headers.get("content-type")).toBe("text/plain");
      expect(await response.text()).toContain(words);
      expect(response.headers.get("x-middleware-next")).toBeNull();
    }
  });

  test("keeps the cookies the refresh rotated, and the security policy", async () => {
    refreshedCookie = true;
    const response = await act();
    expect(response.cookies.get("sb-test-auth-token")?.value).toBe("rotated");
    expect(response.headers.get("content-security-policy")).toContain("default-src");
  });

  test("a strong admin's action goes through", async () => {
    claims = verified("u1");
    admin = true;
    expect((await act()).headers.get("x-middleware-next")).toBe("1");
  });

  test("the action header doesn't open a page", async () => {
    const response = await proxy(new NextRequest("https://admin.test/users", { headers: { "Next-Action": "7f00" } }));
    expect(response.status).toBe(307);
    expect(response.headers.get("x-middleware-next")).toBeNull();
  });
});

describe("the page to come back to", () => {
  test("goes along to the login page, filters included", async () => {
    expect(await sentTo("/content/post-1")).toEqual({ path: "/login", next: "/content/post-1", error: "signin_required" });
    expect((await sentTo("/users?filter=paying&q=a%26b")).next).toBe("/users?filter=paying&q=a%26b");
  });

  test("goes along to the authenticator step", async () => {
    claims = { sub: "u1", aal: "aal1" };
    admin = true;
    expect(await sentTo("/content/post-1")).toEqual({ path: "/auth/verify", next: "/content/post-1", error: null });
  });

  test("goes along when the code has to be entered again", async () => {
    claims = verified("u1", 13);
    admin = true;
    expect(await sentTo("/content/post-1")).toEqual({ path: "/auth/verify", next: "/content/post-1", error: null });
  });

  test("leaves out the router's own parameter", async () => {
    expect((await sentTo("/users?_rsc=abc&q=x", { RSC: "1" })).next).toBe("/users?q=x");
    expect((await sentTo("/users?_rsc=abc", { RSC: "1" })).next).toBe("/users");
  });

  test("isn't kept for someone without access, or for a request that isn't a page view", async () => {
    claims = verified("u1");
    expect((await sentTo("/users")).next).toBeNull();
    claims = null;
    const posted = await proxy(new NextRequest("https://admin.test/users", { method: "POST" }));
    expect(new URL(posted.headers.get("location")!).searchParams.has("next")).toBe(false);
  });

  test("a path that a browser reads as another site is dropped", async () => {
    for (const path of ["//evil.example/x", "/%5Cevil.example", "/%2Fevil.example", "/%09/evil.example"]) {
      expect((await sentTo(path)).next).toBeNull();
    }
  });
});

describe("when Supabase doesn't answer", () => {
  const outages: [string, () => void][] = [
    ["auth", () => void (authDown = true)],
    ["the role lookup", () => ((claims = verified("u1")), (admin = true), (roleLookupFails = true))],
  ];

  test("a page is refused with a 503 that keeps the address, not sent to sign in", async () => {
    for (const [, arrange] of outages) {
      arrange();
      const response = await proxy(new NextRequest("https://admin.test/content/post-1"));
      expect(response.status).toBe(503);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-next")).toBeNull();
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
      expect(await response.text()).toContain("Can't check your sign-in right now");
    }
  });

  test("an auth outage doesn't clear the session cookies", async () => {
    refreshedCookie = true;
    authDown = true;
    expect((await proxy(new NextRequest("https://admin.test/users"))).cookies.getAll()).toEqual([]);
  });
});
