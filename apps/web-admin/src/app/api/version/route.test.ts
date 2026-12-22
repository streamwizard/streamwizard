import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { AdminSession } from "@/lib/auth/admin-session";

const ADMIN = { userId: "admin-1" } as AdminSession;
let session: AdminSession | null = null;

// Not mock.module: that would stay in place for the test file of admin-session itself.
const lookup = spyOn(await import("@/lib/auth/admin-session"), "getAdminSession").mockImplementation(async () =>
  session ? { session, redirect: null } : { session: null, redirect: "/login?error=signin_required" },
);
afterAll(() => lookup.mockRestore());

const realEnv = await import("@/lib/env");
mock.module("@/lib/env", () => ({ ...realEnv, env: { ...realEnv.env, APP_BUILD_ID: "build-2" } }));

const { GET } = await import("./route");

describe("GET /api/version", () => {
  beforeEach(() => {
    session = null;
  });

  test("refuses anyone who isn't an admin, without naming the build", async () => {
    const response = await GET();
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("build-2");
  });

  test("tells an admin which build answers", async () => {
    session = ADMIN;
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: "build-2" });
  });
});
