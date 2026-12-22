import { describe, expect, test } from "bun:test";
import { rewardNotice } from "./reward-notice";

const REWARDS = [
  { id: "r1", title: "Hydrate!", ours: true },
  { id: "r2", title: "Posture check", ours: false },
];

describe("the reward list couldn't load", () => {
  test("a picked reward is still set, never \"any reward\"", () => {
    for (const oursOnly of [true, false]) {
      expect(rewardNotice(null, "r1", oursOnly)).toBe("Couldn't load your rewards from Twitch. The reward you picked is still set.");
    }
  });

  test("with none picked, a trigger runs on any reward and a step has none yet", () => {
    expect(rewardNotice(null, "", false)).toBe("Couldn't load your rewards from Twitch. It runs on any reward for now.");
    expect(rewardNotice(null, "", true)).toBe("Couldn't load your rewards from Twitch. No reward is picked yet.");
  });
});

describe("the reward list loaded", () => {
  test("a reward deleted on Twitch says so", () => {
    expect(rewardNotice(REWARDS, "gone", false)).toContain("doesn't exist anymore, so nothing starts this workflow");
    expect(rewardNotice(REWARDS, "gone", true)).toContain("doesn't exist anymore");
    expect(rewardNotice([], "gone", true)).toContain("doesn't exist anymore");
  });

  test("a reward made elsewhere can start a workflow but not be changed by one", () => {
    expect(rewardNotice(REWARDS, "r2", false)).toBeNull();
    expect(rewardNotice(REWARDS, "r2", true)).toContain("didn't make \"Posture check\"");
  });

  test("nothing to say about a reward that's there, or when none is picked", () => {
    expect(rewardNotice(REWARDS, "r1", true)).toBeNull();
    expect(rewardNotice(REWARDS, "", true)).toBeNull();
    expect(rewardNotice(REWARDS, "", false)).toBeNull();
  });
});
