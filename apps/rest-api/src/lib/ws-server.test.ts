import { beforeEach, expect, mock, test } from "bun:test";
import type { BroadcastResult } from "@repo/ws-client";

const SESSION = "5e550000-0000-4000-8000-000000000001";
let answer: BroadcastResult;
let asked: string[];
let reported: string[];

mock.module("@/env", () => ({ env: { WS_SERVER_URL: "ws://ws.test" } }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...realSentry,
  reportError: (_error: unknown, context: string) => void reported.push(context),
}));
const realWsClient = await import("@repo/ws-client");
mock.module("@repo/ws-client", () => ({
  ...realWsClient,
  resetIngestLatencyOnWs: async (sessionId: string) => {
    asked.push(sessionId);
    return answer;
  },
}));
const { resetIngestLatencyOnWsServer } = await import("./ws-server");

beforeEach(() => {
  asked = [];
  reported = [];
});

test("true when the node's socket got the reset", async () => {
  answer = { ok: true };
  expect(await resetIngestLatencyOnWsServer(SESSION)).toBe(true);
  expect(asked).toEqual([SESSION]);
});

test.each([404, 503])("a session that isn't running or a node that isn't connected (%i) isn't reported", async (status) => {
  answer = { ok: false, reason: "status", status };
  expect(await resetIngestLatencyOnWsServer(SESSION)).toBe(false);
  expect(reported).toEqual([]);
});

test("any other failure is reported", async () => {
  answer = { ok: false, reason: "status", status: 500 };
  expect(await resetIngestLatencyOnWsServer(SESSION)).toBe(false);
  answer = { ok: false, reason: "network", error: new Error("connection refused") };
  expect(await resetIngestLatencyOnWsServer(SESSION)).toBe(false);
  expect(reported).toEqual(["ws-server.push", "ws-server.push"]);
});
