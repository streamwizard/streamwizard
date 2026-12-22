import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { UserIdentity } from "@repo/supabase/queries/users/identity";

const realSentry = await import("@repo/sentry");
const reports: string[] = [];
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (_: unknown, tag: string) => void reports.push(tag) }));

const user = (userId: string, over: Partial<UserIdentity> = {}): UserIdentity => ({
  userId,
  name: userId,
  email: `${userId}@example.com`,
  avatarUrl: null,
  twitch: null,
  discord: { userId: "123456789012345678", username: null },
  ...over,
});
let users: UserIdentity[];
let lookUpAdmins: () => string[];

const roles = await import("@repo/supabase/queries/auth/roles");
const identity = await import("@repo/supabase/queries/users/identity");
spyOn(roles, "listAdminIds").mockImplementation(async () => lookUpAdmins());
spyOn(identity, "getUserIdentities").mockImplementation(
  async (_client, ids) => new Map(users.filter((one) => ids.includes(one.userId)).map((one) => [one.userId, one])),
);
const { findMentions, loadMentionableAdmins } = await import("./mentionable-admins");

beforeEach(() => {
  reports.length = 0;
  users = [user("me"), user("lee"), user("kim", { discord: null }), user("visitor")];
  lookUpAdmins = () => users.map((one) => one.userId).filter((id) => id !== "visitor");
});
afterAll(() => mock.restore());

describe("loadMentionableAdmins", () => {
  test("the other admins, and who mentioning can't reach", async () => {
    expect(await loadMentionableAdmins("me")).toEqual([
      { id: "lee", name: "lee", avatarUrl: null, problem: null },
      { id: "kim", name: "kim", avatarUrl: null, problem: "no-discord" },
    ]);
  });

  test("an account with only an email address for a name isn't offered", async () => {
    users.push(user("new", { name: "new@example.com" }));
    expect((await loadMentionableAdmins("me")).map((one) => one.name)).toEqual(["lee", "kim"]);
  });

  test("a name two admins share says so, also when one of them is you", async () => {
    users.push(user("other", { name: "Lee" }), user("double", { name: "ME" }));
    expect((await loadMentionableAdmins("me")).filter((one) => one.problem === "shared-name").map((one) => one.id)).toEqual([
      "lee",
      "other",
      "double",
    ]);
  });
});

describe("findMentions", () => {
  test("admins by name, never yourself or someone who isn't an admin", async () => {
    expect(await findMentions("@lee @me @visitor @everyone", "me")).toEqual(["lee"]);
  });

  test("a failed lookup is reported and mentions nobody", async () => {
    lookUpAdmins = () => {
      throw new Error("no connection");
    };
    expect(await findMentions("@lee", "me")).toEqual([]);
    expect(reports).toEqual(["cms.comment-mentions"]);
    expect(await findMentions("no mention", "me")).toEqual([]);
    expect(reports).toHaveLength(1);
  });
});
