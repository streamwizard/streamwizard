import { afterAll, afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const env: { ALERT_WORKER_HEALTH_URL?: string } = {};
mock.module("@/lib/env", () => ({ env }));
const { getAlertWorkerStatus } = await import("@/lib/monitor/alert-worker");
const { LastCheckCard } = await import("./last-check-card");

let answer: () => Response;
const worker = Bun.serve({ port: 0, fetch: () => answer() });
beforeEach(() => void setSystemTime(new Date("2026-12-24T12:10:00.000Z")));
afterAll(() => worker.stop(true));
afterEach(() => {
  env.ALERT_WORKER_HEALTH_URL = undefined;
  setSystemTime();
});

/** What the page shows for an answer of the worker. */
async function shown(status: number, body: unknown): Promise<string> {
  env.ALERT_WORKER_HEALTH_URL = `${worker.url.origin}/health`;
  answer = () => Response.json(body, { status });
  return renderToStaticMarkup(<LastCheckCard status={await getAlertWorkerStatus()} />);
}

test("shows how long ago the rules were checked", async () => {
  const html = await shown(200, { ok: true, commit: "abc", lastPassAt: "2026-12-24T12:09:48.000Z", lastPassOk: true });
  expect(html).toContain("12s ago");
  expect(html).not.toMatch(/text-(red|amber)/);
});

test("a check that failed is a warning", async () => {
  const html = await shown(200, { ok: true, lastPassAt: "2026-12-24T12:09:48.000Z", lastPassOk: false });
  expect(html).toContain("That check failed");
  expect(html).toContain("text-amber");
});

test("a stuck worker answers 503, and its last check still shows", async () => {
  const html = await shown(503, { ok: false, lastPassAt: "2026-12-24T12:03:00.000Z", lastPassOk: true });
  expect(html).toContain("7m ago");
  expect(html).toContain("alert-worker is stuck");
  expect(html).toContain("text-red");
});

test("a worker that just started has no check yet", async () => {
  expect(await shown(200, { ok: true, lastPassAt: null, lastPassOk: null })).toContain("None yet");
});

test("no answer, or a strange one, says so instead of failing the page", async () => {
  expect(await shown(502, { error: "Bad Gateway" })).toContain("No answer");
});

test("without an address the card says what to set", async () => {
  expect(await getAlertWorkerStatus()).toBe("not_configured");
  expect(renderToStaticMarkup(<LastCheckCard status="not_configured" />)).toContain("ALERT_WORKER_HEALTH_URL");
});
