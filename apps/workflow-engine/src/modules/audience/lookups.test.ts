import { expect, test } from "bun:test";
import type { TwitchApi } from "@repo/twitch-api";
import { createAudienceLookups } from "./lookups";

test("a follow check that failed isn't remembered; an answer is", async () => {
  const answers = [new Error("503"), { followed_at: "2026-01-01T00:00:00Z" }];
  const getFollowInfo = async () => {
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next ?? null;
  };
  const lookups = createAudienceLookups(() => ({ followers: { getFollowInfo } }) as unknown as TwitchApi)("12345");
  await expect(lookups.followedAt("67890")).rejects.toThrow("503");
  expect(await lookups.followedAt("67890")).toEqual(new Date("2026-01-01T00:00:00Z"));
  expect(await lookups.followedAt("67890")).toEqual(new Date("2026-01-01T00:00:00Z"));
});
