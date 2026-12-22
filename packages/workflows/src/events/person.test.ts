import { describe, expect, test } from "bun:test";
import { listSteps } from "../catalog/registry";
import { twitchCheer, twitchFollow, twitchRedemption, twitchSubscribe } from "../catalog/twitch";
import { waitValues } from "../waits/waits";
import { eventText } from "./person";
import type { NeutralEvent } from "./types";

describe("what they wrote", () => {
  test("a cheer's and a resub's message, as the values of Wait for something", () => {
    expect(waitValues(twitchCheer.sample).text).toBe("Cheer500 gg");
    expect(waitValues(twitchSubscribe.sample).text).toBe("Half a year!");
  });

  test("a redemption's text; nothing when they wrote nothing", () => {
    const redeemed = { ...twitchRedemption.sample, data: { ...twitchRedemption.sample.data, input: "Drink up" } } as NeutralEvent;
    expect(eventText(redeemed)).toBe("Drink up");
    expect(eventText(twitchRedemption.sample)).toBe("");
    expect(eventText(twitchFollow.sample)).toBe("");
  });

  test("every event a viewer can write something with has its text", () => {
    for (const trigger of listSteps({ kind: "trigger" })) {
      if (trigger.kind !== "trigger") continue;
      const data = trigger.sample.data as Record<string, unknown>;
      const wrote = data.text ?? data.message ?? data.input ?? "";
      expect([trigger.type, eventText(trigger.sample)]).toEqual([trigger.type, String(wrote)]);
    }
  });
});
