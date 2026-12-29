import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { EnvContext, RuleOverrides } from "../types";

const metrics = await import("@repo/metrics");
const failures = spyOn(metrics, "queryTwitchFailures");
const lowest = spyOn(metrics, "queryTwitchLowestRemaining");
const { twitchRules } = await import("./twitch");
afterAll(() => mock.restore());
beforeEach(() => {
  failures.mockResolvedValue({ calls: 0, failed: 0 });
  lowest.mockResolvedValue([]);
});

const breaches = (id: string, overrides: RuleOverrides = {}) => twitchRules(overrides).find((rule) => rule.id === id)!.evaluate({} as EnvContext);

describe("twitch.rate_limit_low", () => {
  const levels = async (bucket: string, remaining: number, overrides?: RuleOverrides) => {
    lowest.mockResolvedValue([{ bucket, remaining }]);
    return (await breaches("twitch.rate_limit_low", overrides)).map((breach) => breach.severity);
  };

  test("warns when the shared limit runs low, and is critical when it is nearly empty", async () => {
    expect(await levels("twitch-app", 100)).toEqual([]);
    expect(await levels("twitch-app", 99)).toEqual(["warn"]);
    expect(await levels("twitch-app", 19)).toEqual(["crit"]);
  });

  test("one streamer's own limit is never critical", async () => {
    expect(await levels("twitch-client", 0)).toEqual(["warn"]);
  });

  test("goes by the limits an admin set", async () => {
    expect(await levels("twitch-app", 150, { "twitch.rate_limit_low": { warn: 200 } })).toEqual(["warn"]);
  });

  test("no calls means nothing is used up", async () => {
    expect(await breaches("twitch.rate_limit_low")).toEqual([]);
  });
});

describe("twitch.error_rate", () => {
  test("warns when more than a fifth of the calls failed", async () => {
    failures.mockResolvedValue({ calls: 100, failed: 20 });
    expect(await breaches("twitch.error_rate")).toEqual([]);
    failures.mockResolvedValue({ calls: 100, failed: 21 });
    expect(await breaches("twitch.error_rate")).toMatchObject([{ entityId: "", severity: "warn", value: 21 }]);
  });

  test("a few calls say too little", async () => {
    failures.mockResolvedValue({ calls: 19, failed: 19 });
    expect(await breaches("twitch.error_rate")).toEqual([]);
  });
});
