import { describe, expect, test } from "bun:test";
import { AUDIENCE_LIMITS, AudienceSchema } from "@repo/workflows/audience/schema";
import { readAudience, toggleRole, wholeUpTo } from "./audience-value";

const blocked = { id: "1", login: "troll" };
const allowed = { id: "2", login: "friend" };

describe("reading a stored audience", () => {
  test("a number over the limit becomes the limit and the rest stays", () => {
    const stored = { roles: ["follower"], minFollowDays: 4000, minSubMonths: 241, allowUsers: [allowed], blockUsers: [blocked], allowSharedChat: true };
    expect(readAudience(stored)).toEqual({
      roles: ["follower"],
      minSubTier: "1",
      minSubMonths: 240,
      minFollowDays: 3650,
      allowUsers: [allowed],
      blockUsers: [blocked],
      allowSharedChat: true,
    });
  });

  test("one broken part leaves the blocked list alone", () => {
    for (const broken of [{ roles: [] }, { roles: "vip" }, { minSubTier: "9" }, { minFollowDays: "x" }, { allowUsers: [{ id: "not an id" }] }, { allowSharedChat: "yes" }]) {
      expect(readAudience({ roles: ["vip"], blockUsers: [blocked], ...broken }).blockUsers).toEqual([blocked]);
    }
    expect(readAudience({ blockUsers: [blocked, { id: "not an id" }] }).blockUsers).toEqual([blocked]);
    const long = Array.from({ length: AUDIENCE_LIMITS.listedUsers + 1 }, (_, i) => ({ id: String(i + 1), login: `v${i}` }));
    expect(readAudience({ blockUsers: long }).blockUsers).toEqual(long);
  });

  test("roles that can't be read never open it to everyone", () => {
    expect(readAudience({ roles: ["vip", "gone"] }).roles).toEqual(["vip"]);
    expect(readAudience({ roles: ["gone"] }).roles).toEqual([]);
  });

  test("nothing stored yet reads as the defaults", () => {
    expect(readAudience(undefined)).toEqual(AudienceSchema.parse({}));
  });
});

test("typed numbers stay whole and within what the schema takes", () => {
  expect(wholeUpTo("4000", AUDIENCE_LIMITS.followDays)).toBe(3650);
  expect(wholeUpTo("241", AUDIENCE_LIMITS.subMonths)).toBe(240);
  expect(wholeUpTo("12.7", 240)).toBe(12);
  expect(wholeUpTo("-3", 240)).toBe(0);
  expect(wholeUpTo("", 240)).toBe(0);
  const { subMonths, followDays } = AUDIENCE_LIMITS;
  expect(AudienceSchema.safeParse({ minSubMonths: subMonths, minFollowDays: followDays }).success).toBe(true);
  expect(AudienceSchema.safeParse({ minSubMonths: subMonths + 1 }).success).toBe(false);
  expect(AudienceSchema.safeParse({ minFollowDays: followDays + 1 }).success).toBe(false);
});

test("unticking the last role never opens it to everyone", () => {
  expect(toggleRole(["vip"], "vip", false)).toEqual([]);
  expect(toggleRole(["everyone"], "everyone", false)).toEqual([]);
  expect(toggleRole(["everyone"], "vip", true)).toEqual(["vip"]);
  expect(toggleRole(["vip", "moderator"], "everyone", true)).toEqual(["everyone"]);
});
