import { describe, expect, test } from "bun:test";
import { twitchRedemption } from "@repo/workflows/catalog/twitch";
import { StepError } from "../types";
import { redemptionStatusHandler, rewardStateHandler } from "./rewards";
import { ctx, httpError, scope, servicesWith } from "./test-kit";

describe("reward steps", () => {
  test("on, off, pause and unpause send the matching change", async () => {
    const patches: unknown[] = [];
    const services = servicesWith({ channels: { updateCustomReward: async (_id: string, p: unknown) => void patches.push(p) } });
    for (const state of ["on", "off", "pause", "resume"] as const) await rewardStateHandler.run({ config: { rewardId: "r1", state }, scope, ctx, services });
    expect(patches).toEqual([{ is_enabled: true }, { is_enabled: false }, { is_paused: true }, { is_paused: false }]);
  });

  test("a reward StreamWizard didn't make fails with the explanation", async () => {
    const services = servicesWith({ channels: { updateCustomReward: async () => Promise.reject(httpError(403)) } });
    const run = rewardStateHandler.run({ config: { rewardId: "r1", state: "on" }, scope, ctx, services });
    await expect(run).rejects.toBeInstanceOf(StepError);
    await expect(run).rejects.toMatchObject({ note: "reward_not_ours" });
  });

  test("completes or refunds the redemption that started the run; other triggers skip", async () => {
    const calls: unknown[] = [];
    const services = servicesWith({ channels: { setRedemptionStatus: async (...args: unknown[]) => void calls.push(args) } });
    const data = twitchRedemption.sample.data as { redemptionId: string; reward: { id: string } };
    const redeemed = { event: data, steps: {} };
    await redemptionStatusHandler.run({ config: { status: "refund" }, scope: redeemed, ctx, services });
    expect(calls).toEqual([[data.reward.id, data.redemptionId, "CANCELED"]]);
    expect(await redemptionStatusHandler.run({ config: { status: "complete" }, scope, ctx, services })).toMatchObject({ skip: expect.stringContaining("redemption trigger") });
  });
});
