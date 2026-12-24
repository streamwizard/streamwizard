import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import { TWITCH_SCOPE_SETS } from "@repo/schemas/twitch-scopes";
import { TwitchApi } from "@repo/twitch-api";
import { loadChannelRewards } from "./rewards";

const channels = Object.getPrototypeOf(new TwitchApi("77").channels) as TwitchApi["channels"];
const getRewards = spyOn(channels, "getCustomRewards");
const report = spyOn(sentry, "reportError");
const answered = (status: number) => Object.assign(new Error("Twitch"), { isAxiosError: true, response: { status } });

beforeEach(() => {
  getRewards.mockReset();
  report.mockReset();
  report.mockReturnValue(undefined);
});
afterAll(() => {
  getRewards.mockRestore();
  report.mockRestore();
});

describe("loadChannelRewards", () => {
  test("gives the rewards, and nothing else Twitch says about them", async () => {
    getRewards.mockResolvedValue([{ id: "a", title: "Hydrate", cost: 500 }] as never);
    expect(await loadChannelRewards("77", [...TWITCH_SCOPE_SETS.base])).toEqual({ status: "ready", rewards: [{ id: "a", title: "Hydrate" }] });
  });

  test("without the permission Twitch isn't asked", async () => {
    expect(await loadChannelRewards("77", ["user:read:chat"])).toEqual({ status: "needs_twitch" });
    expect(getRewards).not.toHaveBeenCalled();
  });

  test("when we don't know what they allowed, Twitch says it", async () => {
    getRewards.mockResolvedValue([]);
    expect(await loadChannelRewards("77", null)).toEqual({ status: "ready", rewards: [] });
  });

  test.each([
    [401, "needs_twitch"],
    [403, "not_affiliate"],
  ] as const)("a %d is an answer we know, and no report", async (status, expected) => {
    getRewards.mockRejectedValue(answered(status));
    expect(await loadChannelRewards("77", null)).toEqual({ status: expected });
    expect(report).not.toHaveBeenCalled();
  });

  test("no answer isn't called a missing permission or no rewards", async () => {
    for (const error of [answered(503), new Error("socket hang up")]) {
      getRewards.mockRejectedValue(error);
      expect(await loadChannelRewards("77", null)).toEqual({ status: "not_answering" });
    }
    expect(report).toHaveBeenCalledTimes(2);
  });
});
