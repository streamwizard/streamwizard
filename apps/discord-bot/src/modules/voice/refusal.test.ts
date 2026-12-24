import { describe, expect, test } from "bun:test";
import { DiscordAPIError, RateLimitError, type RateLimitData } from "discord.js";
import { readRefusal, REST_MS } from "./refusal";

const refused = (status: number, code: number, errors?: unknown) =>
  new DiscordAPIError({ code, message: "No", ...(errors ? { errors } : {}) } as ConstructorParameters<typeof DiscordAPIError>[0], code, status, "POST", "https://discord.test", {});

const limited = (times: Partial<RateLimitData>) =>
  new RateLimitError({
    global: false,
    hash: "",
    limit: 1,
    majorParameter: "1",
    method: "POST",
    retryAfter: 0,
    route: "/guilds/:id/channels",
    scope: "user",
    sublimitTimeout: 0,
    timeToReset: 0,
    url: "",
    ...times,
  });

const parentError = (reason: string) => ({ parent_id: { _errors: [{ code: reason, message: "No" }] } });

describe("readRefusal", () => {
  test.each([
    ["a missing permission", refused(403, 50013), "missing_permission"],
    ["a place the bot can't see", refused(403, 50001), "missing_permission"],
    ["a server with 500 channels", refused(400, 30013), "server_full"],
    ["a category with 50 channels", refused(400, 50035, parentError("CHANNEL_PARENT_MAX_CHANNELS")), "category_full"],
    ["a category that is gone", refused(400, 50035, parentError("CHANNEL_PARENT_INVALID")), "category_missing"],
  ] as const)("%s", (_what, error, code) => {
    const { problem, restMs } = readRefusal(error);
    expect(problem?.code).toBe(code);
    expect(restMs).toBe(REST_MS);
  });

  test("Discord's limit lasts as long as Discord says, and never shorter than any other refusal", () => {
    expect(readRefusal(limited({ retryAfter: 3_600_000 }))).toMatchObject({ problem: { code: "slowed_down" }, restMs: 3_600_000 });
    expect(readRefusal(limited({ sublimitTimeout: 600_000, retryAfter: 1_000 })).restMs).toBe(600_000);
    expect(readRefusal(limited({ retryAfter: 6_000 })).restMs).toBe(REST_MS);
  });

  test("a refusal nobody knows is an error, and Discord is still left alone for a while", () => {
    expect(readRefusal(refused(400, 50035))).toEqual({ problem: null, restMs: REST_MS });
  });

  test("trouble at Discord or in our own code says nothing about the next try", () => {
    expect(readRefusal(refused(503, 0))).toEqual({ problem: null, restMs: 0 });
    expect(readRefusal(new Error("database away"))).toEqual({ problem: null, restMs: 0 });
  });
});
