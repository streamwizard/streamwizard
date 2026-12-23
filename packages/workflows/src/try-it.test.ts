import { describe, expect, test } from "bun:test";
import { twitchChatMessage, twitchGiftSub, twitchRaid } from "./catalog/twitch";
import { splitChatCommand } from "./events/types";
import { tryItEvent } from "./messages";
import { applySampleValues, sampleValues, TryItValuesSchema } from "./try-it";

const streamer = { id: "122604941", login: "jochemwhite", name: "Jochemwhite" };

describe("sampleValues", () => {
  test("the trigger's visible outputs with the sample's values, no usernames or ids", () => {
    const gift = sampleValues(twitchGiftSub, twitchGiftSub.sample).map((v) => [v.key, v.value]);
    expect(gift).toEqual([
      ["gifter.name", "SampleViewer"],
      ["count", 5],
      ["tier", "1"],
      ["cumulativeTotal", 25],
    ]);
  });
});

describe("applySampleValues", () => {
  test("edited values replace the sample's, a name brings its username along", () => {
    const result = applySampleValues(twitchGiftSub, twitchGiftSub.sample, { "gifter.name": "Jochemwhite", tier: "3", count: 50 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.event.data).toMatchObject({ gifter: { name: "Jochemwhite", login: "jochemwhite", id: "67890" }, tier: "3", count: 50 });
  });

  test("on top of the streamer swap, which still applies to what wasn't edited", () => {
    const base = tryItEvent(twitchRaid.sample, {}, streamer);
    const result = applySampleValues(twitchRaid, base, { viewers: 120 });
    expect(result.ok && result.event.data).toMatchObject({ from: streamer, viewers: 120 });
  });

  test("unknown keys, wrong types, hidden outputs and values the event can't hold are refused", () => {
    const refuse = (values: Record<string, string | number | boolean>) => applySampleValues(twitchGiftSub, twitchGiftSub.sample, values).ok;
    expect(refuse({ "gifter.id": "1" })).toBe(false);
    expect(refuse({ nope: "x" })).toBe(false);
    expect(refuse({ count: "50" })).toBe(false);
    expect(refuse({ tier: "4" })).toBe(false);
  });

  test("a chat message's command, the text after it and the whole text stay one message", () => {
    const base = tryItEvent(twitchChatMessage.sample, { command: "!so" }, streamer);
    expect(base.data).toMatchObject({ text: "!so", command: "!so", args: "" });
    const withArgs = applySampleValues(twitchChatMessage, base, { args: "jochemwhite" });
    expect(withArgs.ok && withArgs.event.data).toMatchObject({ text: "!so jochemwhite", command: "!so", args: "jochemwhite" });
    const typed = applySampleValues(twitchChatMessage, base, { text: "!hype go go" });
    expect(typed.ok && typed.event.data).toMatchObject({ command: "!hype", args: "go go" });
    expect(splitChatCommand("hello there")).toEqual({ command: "", args: "" });
  });

  test("the wire schema caps text length and the number of values", () => {
    expect(TryItValuesSchema.safeParse({ tier: "3", count: 2 }).success).toBe(true);
    expect(TryItValuesSchema.safeParse({ tier: "x".repeat(201) }).success).toBe(false);
    expect(TryItValuesSchema.safeParse({ count: Number.NaN }).success).toBe(false);
    expect(TryItValuesSchema.safeParse(Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, 1]))).success).toBe(false);
  });
});
