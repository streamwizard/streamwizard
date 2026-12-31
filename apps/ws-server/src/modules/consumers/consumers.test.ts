import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";

// Spread the real exports: bun shares module mocks across test files.
const realSentry = await import("@repo/sentry");
const reportError = mock((_error: unknown, _context: string, _extra?: Record<string, unknown>) => {});
mock.module("@repo/sentry", () => ({ ...realSentry, reportError }));

const { addConsumer, consumers, removeConsumer, reportDoubleConsumers } = await import("./consumers");
const { startKeepalive } = await import("@/modules/connections/keepalive");
const { getBotSockets, monitors, removeBotSocket } = await import("@/modules/monitor/broadcast");
const { rooms } = await import("@/modules/rooms/rooms");

const MINUTE = 60_000;

function connect(connectedAt: number, extra: { source?: string; dryRun?: boolean } = {}) {
  const ws = { data: { role: "consumer", source: "obs-auto-switcher", connectedAt, ...extra }, ping: () => {} } as never;
  addConsumer(ws);
  return ws;
}

beforeEach(() => reportError.mockClear());
afterEach(() => {
  consumers.clear();
  reportDoubleConsumers(0);
});

test("two auto switchers that both act are reported once, until one is gone", () => {
  connect(0);
  const second = connect(MINUTE);
  reportDoubleConsumers(3 * MINUTE);
  expect(reportError).not.toHaveBeenCalled();
  reportDoubleConsumers(4 * MINUTE);
  reportDoubleConsumers(5 * MINUTE);
  expect(reportError).toHaveBeenCalledTimes(1);
  expect(reportError.mock.calls[0]![2]).toEqual({ source: "obs-auto-switcher", count: 2 });

  removeConsumer(second);
  reportDoubleConsumers(6 * MINUTE);
  connect(6 * MINUTE);
  reportDoubleConsumers(10 * MINUTE);
  expect(reportError).toHaveBeenCalledTimes(2);
});

test("one that acts next to one in test mode, or to another service, is fine", () => {
  connect(0);
  connect(0, { dryRun: true });
  connect(0, { source: "rest-api" });
  reportDoubleConsumers(10 * MINUTE);
  expect(reportError).not.toHaveBeenCalled();
});

test("services that can run in several copies are not reported", () => {
  for (const source of ["streamwizard-bot", "workflow-engine"]) {
    connect(0, { source });
    connect(0, { source });
  }
  reportDoubleConsumers(10 * MINUTE);
  expect(reportError).not.toHaveBeenCalled();
});

test("the ping round looks for it", () => {
  // Every test file shares these lists, and another one can leave its fake sockets in them.
  rooms.clear();
  monitors.clear();
  for (const bot of getBotSockets().values()) removeBotSocket(bot);
  connect(0);
  connect(0);
  const interval = spyOn(globalThis, "setInterval").mockReturnValue(0 as never);
  startKeepalive();
  (interval.mock.calls[0]![0] as () => void)();
  interval.mockRestore();
  expect(reportError).toHaveBeenCalledTimes(1);
});
