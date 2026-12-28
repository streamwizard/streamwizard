import { describe, expect, test } from "bun:test";
import { StepError } from "../types";
import { channelInfoHandler } from "./channel-info";
import { pollHandler } from "./poll";
import { predictionHandler } from "./prediction";
import { BROADCASTER, ctx, httpError, scope, servicesWith } from "./test-kit";
import { timeoutHandler } from "./timeout";

describe("poll and prediction steps", () => {
  test("a poll starts with its question filled in and cut to Twitch's 60 characters, and gives its id", async () => {
    const calls: unknown[] = [];
    const services = servicesWith({ polls: { createPoll: async (p: unknown) => (calls.push(p), { id: "poll-1" }) } });
    const title = `Did {{ event.from.name }} bring snacks? ${"x".repeat(80)}`;
    const result = await pollHandler.run({ config: { title, choices: ["Yes", "No"], seconds: 60 }, scope, ctx, services });
    expect(result).toMatchObject({ ok: true, outputs: { pollId: "poll-1" } });
    expect(calls[0]).toMatchObject({ choices: ["Yes", "No"], durationSeconds: 60 });
    expect((calls[0] as { title: string }).title).toStartWith("Did SampleViewer bring snacks?");
    expect((calls[0] as { title: string }).title.length).toBeLessThanOrEqual(60);
  });

  test("a 403 is the Affiliate rule, with its explanation", async () => {
    const services = servicesWith({ predictions: { createPrediction: async () => Promise.reject(httpError(403)) } });
    const run = predictionHandler.run({ config: { title: "Win?", outcomes: ["Yes", "No"], seconds: 120 }, scope, ctx, services });
    await expect(run).rejects.toBeInstanceOf(StepError);
    await expect(run).rejects.toMatchObject({ note: "twitch_affiliate", retryable: false });
  });
});

describe("timeout step", () => {
  const config = { userId: "{{ event.from.id }}", seconds: 600, reason: "" };

  test("times out the person from the event for the set time", async () => {
    const calls: unknown[] = [];
    const services = servicesWith({ moderation: { timeoutUser: async (p: unknown) => (calls.push(p), {}) } });
    const result = await timeoutHandler.run({ config, scope, ctx, services });
    expect(result).toMatchObject({ ok: true });
    expect(calls).toEqual([{ userId: "67890", durationSeconds: 600, reason: undefined }]);
  });

  test("never the streamer", async () => {
    const self = { event: { from: { id: BROADCASTER } }, steps: {} };
    const result = await timeoutHandler.run({ config, scope: self, ctx, services: servicesWith({}) });
    expect(result).toEqual({ skip: "You can't time yourself out." });
  });
});

describe("title and category step", () => {
  const categories = [
    { id: "1", name: "Minecraft Dungeons" },
    { id: "2", name: "Minecraft" },
  ];

  test("the exact category name wins over Twitch's first match", async () => {
    const updates: unknown[] = [];
    const services = servicesWith({
      search: { searchCategories: async () => categories },
      channels: { updateChannelInfo: async (_id: string, p: unknown) => void updates.push(p) },
    });
    const result = await channelInfoHandler.run({ config: { title: "Building", category: "minecraft" }, scope, ctx, services });
    expect(updates).toEqual([{ title: "Building", game_id: "2" }]);
    expect(result).toMatchObject({ ok: true, outputs: { title: "Building", category: "Minecraft" } });
  });

  test("an unknown category alone is a skip that names it", async () => {
    const services = servicesWith({ search: { searchCategories: async () => [] }, channels: { updateChannelInfo: async () => {} } });
    const result = await channelInfoHandler.run({ config: { title: "", category: "Nope Game" }, scope, ctx, services });
    expect(result).toEqual({ skip: "There's no Twitch category called Nope Game." });
  });
});
