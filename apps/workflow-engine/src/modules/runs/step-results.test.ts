import { describe, expect, test } from "bun:test";
import { memoryStore } from "@/modules/limits/test-kit";
import type { StepResult } from "@/modules/steps/types";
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

  test("a saved result keeps the way out the step took, and a list of roles", async () => {
    const results = createStepResults(memoryStore());
    const result: StepResult = { ok: true, outputs: { roles: [{ id: "1100000000000000001", name: "Subs" }] }, way: "path:done" };
    await results.save(RUN, 2, result);
    expect(await results.get(RUN, 2)).toEqual(result);
  });

  test("a result that can't be saved doesn't fail the step, which would run it again", async () => {
    const results = createStepResults({ get: async () => null, set: async () => Promise.reject(new Error("redis blip")) });
    await expect(results.save(RUN, 2, { ok: true })).resolves.toBeUndefined();
  });
});
