import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

let session: { userId: string } | null = null;

const adminSession = await import("@/lib/auth/admin-session");
const realEnv = await import("@/lib/env");
mock.module("@/lib/env", () => ({ ...realEnv, env: { ...realEnv.env, APP_BUILD_ID: "build-2" } }));

const { GET } = await import("./route");

describe("GET /api/version", () => {
  beforeAll(() => {
    spyOn(adminSession, "getAdminSession").mockImplementation(
      async () => ({ session }) as Awaited<ReturnType<typeof adminSession.getAdminSession>>,
    );
  });

  afterAll(() => {
    mock.restore();
  });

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
