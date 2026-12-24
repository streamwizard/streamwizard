import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import { reportThrottled } from "./report-throttled";

const report = spyOn(sentry, "reportError").mockImplementation(() => {});

afterEach(() => {
  setSystemTime();
  report.mockClear();
});

test("the same failure of an action is reported once an hour, whoever has it", () => {
  setSystemTime(new Date("2026-12-24T10:00:00Z"));
  const down = new Error("connection refused");
  reportThrottled(down, "test.create", { userId: "user-1" });
  reportThrottled(down, "test.create", { userId: "user-2" });
  expect(report.mock.calls).toEqual([[down, "test.create", { userId: "user-1" }]]);

  setSystemTime(new Date("2026-12-24T11:00:00Z"));
  reportThrottled(down, "test.create", { userId: "user-2" });
  expect(report).toHaveBeenCalledTimes(2);
});

test("another failure, and another action, are reported right away", () => {
  reportThrottled(new Error("permission denied"), "test.renew");
  reportThrottled(new Error("connection refused"), "test.renew");
  reportThrottled(new Error("connection refused"), "test.end");
  expect(report).toHaveBeenCalledTimes(3);
});

test("database errors that differ only in their code are different failures", () => {
  // What a query with secrets in it throws: the code is all it says.
  const databaseError = (code: string) => Object.assign(new Error(`Database error ${code}`), { code });
  const timeout = databaseError("57014");
  const missingColumn = databaseError("42703");
  for (const error of [timeout, missingColumn, databaseError("57014")]) reportThrottled(error, "test.lookup");
  expect(report.mock.calls.map(([error]) => error)).toEqual([timeout, missingColumn]);
});

test("a thrown value that isn't an error is reported too", () => {
  for (const thrown of [null, undefined, "no answer"]) reportThrottled(thrown, "test.thrown");
  expect(report).toHaveBeenCalledTimes(3);
});
