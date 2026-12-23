import { describe, expect, test } from "bun:test";
import { createStepResults } from "./step-results";

const RUN = "11111111-1111-4111-8111-111111111111";

describe("step results", () => {
  test("a saved result is found again for the same step only", async () => {
    const kv = new Map<string, string>();
    const results = createStepResults({ get: async (k) => kv.get(k) ?? null, set: async (k, v) => kv.set(k, v) });
    await results.save(RUN, 2, { ok: true, outputs: { messageId: "m1" } });
    expect(await results.get(RUN, 2)).toEqual({ ok: true, outputs: { messageId: "m1" } });
    expect(await results.get(RUN, 3)).toBeNull();
  });

  test("a result that can't be saved doesn't fail the step, which would run it again", async () => {
    const results = createStepResults({ get: async () => null, set: async () => Promise.reject(new Error("redis blip")) });
    await expect(results.save(RUN, 2, { ok: true })).resolves.toBeUndefined();
  });
});
