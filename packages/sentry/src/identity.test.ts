import { describe, expect, it } from "bun:test";
import { isIdentityKey, onlyUserId, reportedUser, stripIdentityKeys } from "./identity";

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

const USER_ID = "3f1c2b9e-5a77-4d0e-9a51-0c6b8d2f4e11";

describe("the user of an event", () => {
  it("is the StreamWizard user id and nothing else", () => {
    const user = { id: USER_ID, email: "someone@example.com", username: "someone", ip_address: "192.0.2.1" };
    expect(onlyUserId(user)).toEqual({ id: USER_ID });
  });

  it("is never a Twitch or Discord id", () => {
    expect(onlyUserId({ id: "123456789" })).toBeUndefined();
    expect(reportedUser({ userId: "1588262756438507655" })).toBeUndefined();
    expect(reportedUser({ broadcasterId: USER_ID })).toBeUndefined();
  });

  it("comes from the context of a reported error", () => {
    expect(reportedUser({ userId: USER_ID, streamId: "9" })).toEqual({ id: USER_ID });
    expect(reportedUser({ user_id: USER_ID })).toEqual({ id: USER_ID });
    expect(reportedUser({ streamId: "9" })).toBeUndefined();
    expect(reportedUser(undefined)).toBeUndefined();
  });
});
