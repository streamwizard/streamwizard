import { describe, expect, test } from "bun:test";
import { runAdHandler } from "./ads";
import { twitchFailure } from "./errors";
import { shoutoutHandler } from "./shoutout";
import { ctx, httpError, scope, servicesWith } from "./test-kit";

const NOW = Date.parse("2026-12-21T20:00:00Z");
const reset = (seconds: number) => String(NOW / 1000 + seconds);

function waitSeconds(headers: Record<string, string>): number {
  const result = twitchFailure(httpError(429, { headers }), "Raid", () => NOW);
  return "retryAt" in result ? (result.retryAt.getTime() - NOW) / 1000 : Number.NaN;
}

describe("a 429 from Twitch", () => {
  test("waits for the reset only when the general limit is used up, else a minute", () => {
    expect(waitSeconds({ "ratelimit-remaining": "0", "ratelimit-reset": reset(25) })).toBe(25);
    expect(waitSeconds({ "ratelimit-remaining": "798", "ratelimit-reset": reset(1) })).toBe(60);
    expect(waitSeconds({ "ratelimit-reset": reset(1) })).toBe(60);
    expect(waitSeconds({ "ratelimit-remaining": "0" })).toBe(60);
    expect(waitSeconds({})).toBe(60);
  });

  test("a used-up general limit makes an ad and a shoutout wait, not skip", async () => {
    const dry = async () => Promise.reject(httpError(429, { headers: { "ratelimit-remaining": "0" } }));
    const services = servicesWith({ ads: { startCommercial: dry }, chat: { sendShoutout: dry } });
    expect(await runAdHandler.run({ config: { seconds: "60" }, scope, ctx, services })).toHaveProperty("retryAt");
    expect(await shoutoutHandler.run({ config: { userId: "67890" }, scope, ctx: { ...ctx, tries: 9 }, services })).toHaveProperty("retryAt");
  });
});
