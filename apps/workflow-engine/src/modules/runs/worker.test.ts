import { beforeEach, describe, expect, mock, test } from "bun:test";
import { harness, IDS, job } from "./test-kit";

const reported: { context: string; extra?: Record<string, unknown> }[] = [];
mock.module("@repo/sentry", () => ({
  ...require("@repo/sentry"),
  reportError: (_error: unknown, context: string, extra?: Record<string, unknown>) => void reported.push({ context, extra }),
}));

const { closeGivenUp } = await import("./worker");

const dbAway = new Error("db away");
/** A job as BullMQ hands it to "failed": `finishedOn` is only set once it gets no more tries. */
const failedJob = (data: unknown, finishedOn?: number) => ({ id: "j1", data, finishedOn });

describe("a step job that failed", () => {
  beforeEach(() => void reported.splice(0));

  test("ends its run and is reported when it gets no more tries", async () => {
    const h = harness();
    await closeGivenUp(h.executor, failedJob(job("act", 2), Date.now()), dbAway);
    expect(h.finished).toEqual([{ status: "failed", error: "This run stopped unexpectedly." }]);
    expect(h.notified).toEqual(["finished"]);
    expect(h.counted).toEqual(["ran failed"]);
    expect(reported).toEqual([{ context: "steps.gave_up", extra: { runId: IDS.run, nodeId: "act" } }]);
  });

  test("does nothing while another try follows", async () => {
    const h = harness();
    await closeGivenUp(h.executor, failedJob(job("act", 2)), dbAway);
    expect(h.finished).toEqual([]);
    expect(reported).toEqual([]);
  });

  test("a run that can't be closed either is reported too", async () => {
    const giveUp = async () => {
      throw dbAway;
    };
    await closeGivenUp({ giveUp }, failedJob(job("act", 2), Date.now()), dbAway);
    expect(reported.map((report) => report.context)).toEqual(["steps.gave_up", "steps.close_run"]);
  });
});
