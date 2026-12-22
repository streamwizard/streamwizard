import { describe, expect, test } from "bun:test";
import { getUserIdentities, identityAvatarUrl, identityDisplayName, type UserIdentity } from "./identity";
import { toPlatformEventIdentity } from "../platform/events";

const base: UserIdentity = {
  userId: "u1",
  name: "Test Streamer",
  email: "test@example.com",
  avatarUrl: "https://cdn.example/avatar.png",
  twitch: null,
  discord: null,
};

const withTwitch: UserIdentity = {
  ...base,
  twitch: {
    userId: "424242",
    username: "smoketester",
    profileImageUrl: "https://static-cdn.jtvnw.net/x.png",
    broadcasterType: "affiliate",
  },
  discord: { userId: "123456789012345678", username: "smoke" },
};

describe("identity mappers", () => {
  test("display name only without Twitch, and never the email fallback", () => {
    expect(identityDisplayName(base)).toBe("Test Streamer");
    expect(identityDisplayName({ ...base, name: "test@example.com" })).toBeNull();
    expect(identityDisplayName({ ...base, name: "  " })).toBeNull();
    expect(identityDisplayName(withTwitch)).toBeNull();
  });

  test("avatar prefers the Twitch picture", () => {
    expect(identityAvatarUrl(base)).toBe("https://cdn.example/avatar.png");
    expect(identityAvatarUrl(withTwitch)).toBe("https://static-cdn.jtvnw.net/x.png");
    expect(identityAvatarUrl({ ...base, avatarUrl: null })).toBeNull();
  });

  test("platform event identity carries no email", () => {
    const identity = toPlatformEventIdentity(withTwitch);
    expect(identity).toEqual({
      display_name: null,
      avatar_url: "https://static-cdn.jtvnw.net/x.png",
      twitch_username: "smoketester",
      twitch_user_id: "424242",
      discord_user_id: "123456789012345678",
    });
    expect(JSON.stringify(identity)).not.toContain("@");
    expect(toPlatformEventIdentity(null)).toEqual({
      display_name: null,
      avatar_url: null,
      twitch_username: null,
      twitch_user_id: null,
      discord_user_id: null,
    });
  });
});

describe("getUserIdentities", () => {
  test("joins each user to their own links and leaves out who doesn't exist", async () => {
    const tables: Record<string, unknown[]> = {
      users: [
        { id: "u1", name: "Test Streamer", email: "test@example.com", avatar_url: null },
        { id: "u2", name: "Second", email: "second@example.com", avatar_url: null },
      ],
      integrations_twitch: [
        { user_id: "u2", twitch_user_id: "7", twitch_username: "second", profile_image_url: null, broadcaster_type: null },
      ],
      integrations_discord: [],
    };
    const asked: string[][] = [];
    const client = {
      from: (table: string) => ({
        select: () => ({
          in: async (_column: string, ids: string[]) => {
            asked.push(ids);
            return { data: tables[table], error: null };
          },
        }),
      }),
    } as unknown as Parameters<typeof getUserIdentities>[0];
    const people = await getUserIdentities(client, ["u1", "u2", "u1", "gone"]);
    expect(asked).toEqual([
      ["u1", "u2", "gone"],
      ["u1", "u2", "gone"],
      ["u1", "u2", "gone"],
    ]);
    expect([...people.keys()]).toEqual(["u1", "u2"]);
    expect(people.get("u1")!.twitch).toBeNull();
    expect(people.get("u2")!.twitch!.username).toBe("second");
  });
});
