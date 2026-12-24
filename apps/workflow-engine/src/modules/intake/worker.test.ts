import { beforeEach, describe, expect, mock, test } from "bun:test";
import { twitchRaid } from "@repo/workflows/catalog/twitch";
import { IDS } from "@/modules/runs/test-kit";

const reported: { context: string; extra?: Record<string, unknown> }[] = [];
mock.module("@repo/sentry", () => ({
  ...require("@repo/sentry"),
  reportError: (_error: unknown, context: string, extra?: Record<string, unknown>) => void reported.push({ context, extra }),
}));

const { reportGivenUp } = await import("./worker");

const dbAway = new Error("db away");
/** A job as BullMQ hands it to "failed": `finishedOn` is only set once it gets no more tries. */
const failedJob = (finishedOn?: number, data: unknown = { event: twitchRaid.sample, userId: IDS.user }) => ({ id: "j1", data, finishedOn });

describe("an event job that failed", () => {
  beforeEach(() => void reported.splice(0));

  test("is reported when it gets no more tries", () => {
    reportGivenUp(failedJob(Date.now()), dbAway);
    expect(reported).toEqual([{ context: "intake.gave_up", extra: { userId: IDS.user, event: "stream.raid" } }]);
  });

  test("is not reported while another try follows", () => {
    reportGivenUp(failedJob(), dbAway);
    expect(reported).toEqual([]);
  });

  test("is reported by its job id when nothing else in it can be read", () => {
    reportGivenUp(failedJob(Date.now(), {}), dbAway);
    expect(reported).toEqual([{ context: "intake.gave_up", extra: { jobId: "j1" } }]);
  });
});
