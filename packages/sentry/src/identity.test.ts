import { describe, expect, it } from "bun:test";
import { isIdentityKey, stripIdentityKeys } from "./identity";

describe("isIdentityKey", () => {
  it("matches Twitch, Discord and contact keys in any casing", () => {
    for (const key of ["broadcasterId", "broadcaster_user_id", "twitchUserId", "user_login", "email", "tag", "displayName"]) {
      expect(isIdentityKey(key)).toBe(true);
    }
  });

  it("keeps internal ids and technical detail", () => {
    for (const key of ["userId", "user_id", "streamId", "guildId", "type", "context"]) {
      expect(isIdentityKey(key)).toBe(false);
    }
  });
});

describe("stripIdentityKeys", () => {
  it("drops identity keys and keeps the rest", () => {
    expect(stripIdentityKeys({ broadcasterId: "123", userId: "uuid", streamId: "9" })).toEqual({ userId: "uuid", streamId: "9" });
  });

  it("returns the same object when nothing is dropped", () => {
    const extra = { userId: "uuid" };
    expect(stripIdentityKeys(extra)).toBe(extra);
    expect(stripIdentityKeys(undefined)).toBeUndefined();
  });
});
