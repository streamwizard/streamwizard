import { describe, expect, test } from "bun:test";
import { getStep } from "../catalog/registry";
import type { TriggerDef } from "../catalog/types";
import { describeEvent } from "./describe";

function sample(type: string) {
  return (getStep(type) as TriggerDef).sample;
}

describe("describeEvent", () => {
  test("says who raided and with how many", () => {
    expect(describeEvent(sample("twitch.raid"))).toMatch(/^Raid from .+ with \d+ viewers?$/);
  });

  test("names an anonymous cheer as someone", () => {
    const event = sample("twitch.cheer");
    if (event.type !== "stream.cheer") throw new Error("expected a cheer sample");
    expect(describeEvent({ ...event, data: { ...event.data, user: null, bits: 1 } })).toBe("Someone cheered 1 bit");
  });

  test("says which camera came back, and after how long", () => {
    expect(describeEvent(sample("camera.back"))).toBe("Camera 1 came back after 42 seconds");
    expect(describeEvent(sample("camera.bitrate_low"))).toBe("Camera 1 dropped to 850 kbps");
  });

  test("cuts long chat messages", () => {
    const event = sample("twitch.chat_message");
    if (event.type !== "stream.chat_message") throw new Error("expected a chat sample");
    const line = describeEvent({ ...event, data: { ...event.data, text: "x".repeat(300) } });
    expect(line.length).toBeLessThan(120);
  });
});
