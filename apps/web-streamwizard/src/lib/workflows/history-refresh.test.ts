import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createHistoryRefresh } from "./history-refresh";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function setup() {
  const refresh = jest.fn();
  return { refresh, history: createHistoryRefresh(refresh, 800) };
}

test("runs load nothing while the history is closed", () => {
  const { refresh, history } = setup();
  for (let i = 0; i < 20; i++) history.onRunMessage();
  jest.advanceTimersByTime(5000);
  expect(refresh).not.toHaveBeenCalled();
});

test("opening it loads once, with what ran meanwhile", () => {
  const { refresh, history } = setup();
  history.onRunMessage();
  history.setOpen(true);
  history.setOpen(true);
  jest.advanceTimersByTime(5000);
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("while it's open a burst of messages is one load at once and one after", () => {
  const { refresh, history } = setup();
  history.setOpen(true);
  jest.advanceTimersByTime(5000);
  for (let i = 0; i < 20; i++) history.onRunMessage();
  expect(refresh).toHaveBeenCalledTimes(2);
  jest.advanceTimersByTime(5000);
  expect(refresh).toHaveBeenCalledTimes(3);
});

test("closing it drops the load still waiting", () => {
  const { refresh, history } = setup();
  history.setOpen(true);
  history.onRunMessage();
  history.setOpen(false);
  jest.advanceTimersByTime(5000);
  expect(refresh).toHaveBeenCalledTimes(1);
});
