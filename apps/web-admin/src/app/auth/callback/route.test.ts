import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { NextRequest, type NextResponse } from "next/server";

let exchange: { data: { session: object | null }; error: object | null };

const realServer = await import("@repo/supabase/next/server");
mock.module("@repo/supabase/next/server", () => ({
  ...realServer,
  createRouteHandlerClient: (_request: unknown, response: NextResponse) => ({
    auth: {
      exchangeCodeForSession: async () => {
        response.cookies.set("sb-test-auth-token", "session");
        return exchange;
      },
    },
  }),
}));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));

const { GET } = await import("./route");

const callback = (query: string, returnTo?: string) =>
  GET(
    new NextRequest(`https://admin.test/auth/callback${query}`, {
      headers: returnTo === undefined ? {} : { cookie: `admin-return-to=${encodeURIComponent(returnTo)}` },
    }),
  );

// Stubbed so the test output stays clean and so Next's console patching
// (loaded by other test files) is never hit.
let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
});

describe("GET /auth/callback", () => {
  beforeEach(() => {
    exchange = { data: { session: {} }, error: null };
  });

  test("goes back to the page the sign-in started from, once", async () => {
    const response = await callback("?code=abc", "/content/post-1?tab=seo");
    expect(response.headers.get("location")).toBe("/content/post-1?tab=seo");
    expect(response.cookies.get("sb-test-auth-token")?.value).toBe("session");
    expect(response.cookies.get("admin-return-to")).toMatchObject({ value: "", maxAge: 0, path: "/auth/callback" });
  });

  test("goes to the default page without a usable path", async () => {
    for (const value of [undefined, "", "//evil.example", "/\\evil.example", "https://evil.example", "/%2Fevil.example", "/login", "/auth/callback"]) {
      expect((await callback("?code=abc", value)).headers.get("location")).toBe("/ws");
    }
  });

  test("never takes the path from the address", async () => {
    expect((await callback("?code=abc&next=/users")).headers.get("location")).toBe("/ws");
  });

  test("a failed sign-in keeps the page for the next try", async () => {
    expect((await callback("?error=access_denied", "/users")).headers.get("location")).toBe("/login?error=oauth_failed&next=%2Fusers");
    expect((await callback("", "//evil.example")).headers.get("location")).toBe("/login?error=oauth_failed");
    exchange = { data: { session: null }, error: { status: 400, code: "bad_code" } };
    expect((await callback("?code=abc", "/users")).headers.get("location")).toBe("/login?error=oauth_failed&next=%2Fusers");
    exchange = { data: { session: null }, error: null };
    expect((await callback("?code=abc", "/users")).headers.get("location")).toBe("/login?error=session_failed&next=%2Fusers");
  });
});
