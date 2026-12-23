import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

// getAdminSession gates every web-admin layout and, through assertAdmin, every
// server action: the admin role plus a TOTP-verified (aal2) session whose code
// is recent. Each refused state has its own redirect.

type Factor = { id: string; factor_type: string; status: string };

let claims: Record<string, unknown> | null;
let claimsError: { name: string; message: string; status?: number } | null;
let userError: { name: string; message: string; status?: number } | null;
let roleLookupFails: boolean;
let user: { id: string; email?: string; factors?: Factor[] } | null;
let admins: Set<string>;
let adminLookups: string[];

const realServer = await import("@repo/supabase/next/server");
mock.module("@repo/supabase/next/server", () => ({
  ...realServer,
  createClient: async () => ({
    auth: {
      getClaims: async () => ({ data: claims ? { claims } : null, error: claimsError }),
      getUser: async () => ({ data: { user }, error: user ? null : (userError ?? { name: "AuthSessionMissingError", message: "Auth session missing!" }) }),
    },
  }),
}));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: {} }));
// A copy, so the real functions can be put back for the test files after this one.
const realRoleQueries = { ...(await import("@repo/supabase/queries/auth/roles")) };
mock.module("@repo/supabase/queries/auth/roles", () => ({
  ...realRoleQueries,
  getAdminRoleId: async (_client: unknown, userId: string) => {
    adminLookups.push(userId);
    if (roleLookupFails) throw new Error("connection refused");
    return admins.has(userId) ? "role-1" : null;
  },
}));

const { getAdminSession } = await import("@/lib/auth/admin-session");

afterAll(() => {
  mock.module("@repo/supabase/queries/auth/roles", () => realRoleQueries);
});

// Other test files mock "@/lib/assert-admin" for the whole run (bun shares
// module mocks across files); the query string loads this file's real module.
const realAssertAdminSpecifier = "./assert-admin?real";
const { assertAdmin } = (await import(realAssertAdminSpecifier)) as typeof import("@/lib/auth/assert-admin");

const TOTP: Factor = { id: "f1", factor_type: "totp", status: "verified" };

/** What a session's token says once its authenticator code is verified: aal2, and when the code was entered. */
const verified = (sub: string, hoursAgo = 0) => ({
  sub,
  aal: "aal2",
  amr: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) - hoursAgo * 3600 }],
});

// The gate logs real auth errors. Stubbed so the test output stays clean and
// so Next's console patching (loaded by other test files) is never hit.
let warn: ReturnType<typeof spyOn>;

afterEach(() => {
  warn.mockRestore();
});

beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
  claims = verified("admin-1");
  claimsError = null;
  userError = null;
  roleLookupFails = false;
  user = { id: "admin-1", email: "admin@test.local", factors: [TOTP] };
  admins = new Set(["admin-1"]);
  adminLookups = [];
});

describe("getAdminSession", () => {
  test("an admin with a TOTP-verified session gets a session", async () => {
    const result = await getAdminSession();
    expect(result.redirect).toBeNull();
    expect(result.session).toMatchObject({ userId: "admin-1", email: "admin@test.local", strong: true });
    expect(await assertAdmin()).toBe("admin-1");
  });

  test("signed out goes to the login page", async () => {
    claims = null;
    user = null;
    expect(await getAdminSession()).toEqual({ session: null, redirect: "/login?error=signin_required" });
    expect(adminLookups).toEqual([]);
    await expect(assertAdmin()).rejects.toThrow("Not signed in");
    expect(warn).not.toHaveBeenCalled();
  });

  test("a claims error goes to the login page", async () => {
    claims = null;
    claimsError = { name: "AuthApiError", message: "invalid JWT" };
    expect((await getAdminSession()).redirect).toBe("/login?error=signin_required");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test("claims without a user (revoked session) go to the login page", async () => {
    user = null;
    expect((await getAdminSession()).redirect).toBe("/login?error=signin_required");
    expect(adminLookups).toEqual([]);
  });

  test("a signed-in user without the admin role gets no access, even at aal2", async () => {
    claims = verified("user-2");
    user = { id: "user-2", factors: [TOTP] };
    expect(await getAdminSession()).toEqual({ session: null, redirect: "/no-access" });
    await expect(assertAdmin()).rejects.toThrow("Not authorized");
  });

  test("the admin lookup uses the user from getUser, not the claims", async () => {
    claims = verified("admin-1");
    user = { id: "user-2", factors: [TOTP] };
    expect((await getAdminSession()).redirect).toBe("/no-access");
    expect(adminLookups).toEqual(["user-2"]);
  });

  test("an admin at aal1 with a TOTP factor is sent to verify it", async () => {
    claims = { sub: "admin-1", aal: "aal1" };
    expect(await getAdminSession()).toEqual({ session: null, redirect: "/auth/verify" });
    await expect(assertAdmin()).rejects.toThrow("Verification required");
  });

  test("an admin whose code was entered too long ago is sent to enter a new one", async () => {
    claims = verified("admin-1", 13);
    expect(await getAdminSession()).toEqual({ session: null, redirect: "/auth/verify" });
    await expect(assertAdmin()).rejects.toThrow("Verification required");

    claims = verified("admin-1", 11);
    expect((await getAdminSession()).redirect).toBeNull();
  });

  test("aal2 claims that don't say when the code was entered are not a strong session", async () => {
    claims = { sub: "admin-1", aal: "aal2" };
    expect(await getAdminSession()).toEqual({ session: null, redirect: "/auth/verify" });
    await expect(assertAdmin()).rejects.toThrow("Verification required");
  });

  test("an admin at aal1 without a TOTP factor is sent to set one up", async () => {
    claims = { sub: "admin-1", aal: "aal1" };
    user = { id: "admin-1", factors: [] };
    expect(await getAdminSession()).toEqual({ session: null, redirect: "/auth/setup" });
  });

  test("an unverified TOTP factor does not count as having one", async () => {
    claims = { sub: "admin-1", aal: "aal1" };
    user = { id: "admin-1", factors: [{ id: "f2", factor_type: "totp", status: "unverified" }] };
    expect((await getAdminSession()).redirect).toBe("/auth/setup");
  });

  test("a passkey sign-in at aal1 is not a strong session (SW-483)", async () => {
    claims = { sub: "admin-1", aal: "aal1", amr: [{ method: "passkey", timestamp: 1 }] };
    expect((await getAdminSession()).redirect).toBe("/auth/verify");
  });

  test("Supabase Auth not answering is refused, but not called signed out", async () => {
    const down = { name: "AuthRetryableFetchError", message: "fetch failed", status: 503 };
    claims = null;
    claimsError = down;
    expect(await getAdminSession()).toEqual({ session: null, redirect: "/login?error=auth_unavailable" });
    await expect(assertAdmin()).rejects.toThrow("Can't check your sign-in right now");

    // The token checks out locally, but Auth can't confirm the user.
    claims = verified("admin-1");
    claimsError = null;
    user = null;
    userError = down;
    expect(await getAdminSession()).toEqual({ session: null, redirect: "/login?error=auth_unavailable" });
    expect(adminLookups).toEqual([]);
  });

  test("a failed role lookup is refused, but not called no access", async () => {
    roleLookupFails = true;
    expect(await getAdminSession()).toEqual({ session: null, redirect: "/login?error=auth_unavailable" });
    await expect(assertAdmin()).rejects.toThrow("Can't check your sign-in right now");
  });

  test("claims without an aal are not a strong session", async () => {
    claims = { sub: "admin-1" };
    expect((await getAdminSession()).redirect).toBe("/auth/verify");
  });
});
