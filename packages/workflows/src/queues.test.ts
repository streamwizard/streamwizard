import { describe, expect, test } from "bun:test";
import { EventJobSchema, eventJobId, StepJobSchema, stepJobId } from "./queues";
import { twitchRaid } from "./catalog/twitch";

const userId = "11111111-1111-4111-8111-111111111111";

describe("queues", () => {
  test("job ids never contain ':' and are stable", () => {
    expect(eventJobId({ provider: "twitch", id: "abc:def/1" })).toBe("evt_twitch_abc-def-1");
    expect(stepJobId("22222222-2222-4222-8222-222222222222", 3)).toBe("step_22222222-2222-4222-8222-222222222222_3");
  });

  test("an event job parses with defaults; junk is refused", () => {
    const job = EventJobSchema.parse({ event: twitchRaid.sample, userId });
    expect(job.chainDepth).toBe(0);
    expect(job.test).toBe(false);
    expect(EventJobSchema.safeParse({ event: { type: "stream.raid" }, userId }).success).toBe(false);
    expect(EventJobSchema.safeParse({ event: twitchRaid.sample, userId: "nope" }).success).toBe(false);
  });

  test("step outputs are bounded", () => {
    const base = {
      runId: userId,
      workflowId: userId,
      userId,
      version: 1,
      trigger: "twitch.raid",
      nodeId: "n1",
      seq: 1,
      chainDepth: 0,
      test: false,
      event: twitchRaid.sample,
    };
    expect(StepJobSchema.safeParse({ ...base, outputs: { a: { b: "x" } } }).success).toBe(true);
    expect(StepJobSchema.safeParse({ ...base, outputs: { a: { b: "x".repeat(2000) } } }).success).toBe(false);
    expect(StepJobSchema.safeParse({ ...base, outputs: { a: { b: { nested: true } } } }).success).toBe(false);
  });
});
