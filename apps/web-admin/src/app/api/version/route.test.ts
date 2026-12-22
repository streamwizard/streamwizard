import { beforeEach, describe, expect, mock, test } from "bun:test";

let session: { userId: string } | null = null;

const realAdminSession = await import("@/lib/auth/admin-session");
mock.module("@/lib/auth/admin-session", () => ({ ...realAdminSession, getAdminSession: async () => ({ session }) }));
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
    session = { userId: "admin-1" };
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: "build-2" });
  });
});
