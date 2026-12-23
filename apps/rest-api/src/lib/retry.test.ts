import { describe, expect, it } from "bun:test";
import { retry } from "./retry";

describe("retry", () => {
  const failing = (times: number) => {
    const state = { calls: 0 };
    const work = async () => {
      if (++state.calls <= times) throw new Error(`failure ${state.calls}`);
      return "ok";
    };
    return { state, work };
  };

  it("stops at the first success", async () => {
    const { state, work } = failing(1);
    expect(await retry(work, [0, 0, 0])).toBe("ok");
    expect(state.calls).toBe(2);
  });

  it("throws the last error once the delays are used up", async () => {
    const { state, work } = failing(10);
    await expect(retry(work, [0, 0])).rejects.toThrow("failure 3");
    expect(state.calls).toBe(3);
  });
});
