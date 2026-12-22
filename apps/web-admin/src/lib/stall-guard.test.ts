import { describe, expect, test } from "bun:test";
import { StalledError, untilStalled } from "./stall-guard";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const never = new Promise<never>(() => {});
const signal = () => new AbortController().signal;

describe("untilStalled", () => {
  test("resolves with what the job returns", async () => {
    expect(await untilStalled(async () => "done", { ms: 20, signal: signal() })).toBe("done");
  });

  test("gives up on a job that never answers, and tells the job to stop", async () => {
    let stop: AbortSignal | undefined;
    const job = untilStalled((_, handed) => ((stop = handed), never), { ms: 10, signal: signal() });
    await expect(job).rejects.toBeInstanceOf(StalledError);
    expect(stop?.aborted).toBe(true);
  });

  test("a slow job that keeps moving is left alone", async () => {
    const job = async (alive: () => void) => {
      for (let step = 0; step < 6; step += 1) {
        await wait(20);
        alive();
      }
      return "done";
    };
    expect(await untilStalled(job, { ms: 60, signal: signal() })).toBe("done");
  });

  test("stops right away when it is cancelled, before or during the job", async () => {
    const cancel = new AbortController();
    const job = untilStalled(() => never, { ms: 1000, signal: cancel.signal });
    cancel.abort(new Error("cancelled"));
    await expect(job).rejects.toThrow("cancelled");
    await expect(untilStalled(() => never, { ms: 1000, signal: cancel.signal })).rejects.toThrow("cancelled");
  });
});
