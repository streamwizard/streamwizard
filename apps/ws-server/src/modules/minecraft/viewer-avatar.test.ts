import { describe, expect, test } from "bun:test";
import { createAvatarLookup } from "./viewer-avatar";

const URL = "https://static-cdn.jtvnw.net/jtv_user_pictures/abc-profile_image-300x300.png";

describe("viewer avatar lookup", () => {
  test("caches per user, and drops URLs off the Twitch CDN", async () => {
    let calls = 0;
    const lookup = createAvatarLookup(async (id) => {
      calls++;
      return id === "1" ? URL : "https://evil.example/x.png";
    });
    expect(await lookup("1")).toBe(URL);
    expect(await lookup("1")).toBe(URL);
    expect(await lookup("2")).toBeUndefined();
    expect(await lookup("2")).toBeUndefined();
    expect(calls).toBe(2);
  });

  test("a slow or failing lookup gives no picture", async () => {
    const slow = createAvatarLookup(() => new Promise((r) => setTimeout(() => r(URL), 50)), 5);
    expect(await slow("1")).toBeUndefined();
    const failing = createAvatarLookup(async () => {
      throw new Error("helix down");
    });
    expect(await failing("1")).toBeUndefined();
  });
});
