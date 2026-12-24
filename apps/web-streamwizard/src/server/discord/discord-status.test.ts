import { afterAll, describe, expect, it, mock } from "bun:test";

const realSentry = { ...(await import("@repo/sentry")) };
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
afterAll(() => {
  mock.module("@repo/sentry", () => realSentry);
});

const { getDiscordStatus } = await import("./discord-status");

const deps = (roleIds: () => Promise<string[] | null>) => ({
  getDiscordUserId: async () => "d1",
  getVerifiedRoleId: async () => "role-verified",
  getMemberRoleIds: roleIds,
});

describe("getDiscordStatus", () => {
  it("is verified when the member has the Verified Member role", async () => {
    expect(await getDiscordStatus(deps(async () => ["role-verified"]), "u1")).toBe("verified");
  });

  it("reads a Discord outage as not a member yet instead of throwing", async () => {
    const down = deps(async () => {
      throw new Error("Discord is down");
    });
    expect(await getDiscordStatus(down, "u1")).toBe("not_member");
  });
});
