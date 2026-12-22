import { describe, expect, test } from "bun:test";
import type { AxiosInstance } from "axios";
import { TwitchFollowersClient } from "./followers";

/** The client with a fake Helix behind it. */
class FakeHelix extends TwitchFollowersClient {
  constructor(private readonly reply: () => Promise<{ data: unknown }>) {
    super("12345");
  }
  protected override clientApi(): AxiosInstance {
    return { get: this.reply } as unknown as AxiosInstance;
  }
}

describe("getFollowInfo", () => {
  test("the follow date, or null when they don't follow", async () => {
    const row = { user_id: "67890", followed_at: "2026-01-01T00:00:00Z" };
    expect(await new FakeHelix(async () => ({ data: { data: [row] } })).getFollowInfo("67890")).toMatchObject({ followed_at: row.followed_at });
    expect(await new FakeHelix(async () => ({ data: { data: [] } })).getFollowInfo("67890")).toBeNull();
  });

  test("a failed request throws: it isn't the answer 'not following'", async () => {
    await expect(new FakeHelix(async () => Promise.reject(new Error("503"))).getFollowInfo("67890")).rejects.toThrow("503");
  });
});
