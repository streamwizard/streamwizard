import { afterEach, expect, setSystemTime, test } from "bun:test";
import { startHealthServer } from "./health-server";

const START = new Date("2026-12-24T12:00:00.000Z");
let server: ReturnType<typeof startHealthServer>;
const start = () => {
  setSystemTime(START);
  server = startHealthServer(0, 15);
};
afterEach(() => {
  server.stop();
  setSystemTime();
});
const health = async () => {
  const response = await fetch(`http://127.0.0.1:${server.port}/health`);
  return { status: response.status, body: await response.json() };
};
const later = (seconds: number) => setSystemTime(new Date(START.getTime() + seconds * 1000));

test("says when the last check finished, and whether it worked", async () => {
  start();
  expect(await health()).toMatchObject({ status: 200, body: { ok: true, lastPassAt: null, lastPassOk: null } });
  later(10);
  server.markPassFinished(true);
  expect(await health()).toMatchObject({ body: { ok: true, lastPassAt: "2026-12-24T12:00:10.000Z", lastPassOk: true } });
  later(25);
  server.markPassFinished(false);
  // A check that failed is still a loop that goes round.
  expect(await health()).toMatchObject({ status: 200, body: { ok: true, lastPassAt: "2026-12-24T12:00:25.000Z", lastPassOk: false } });
});

test("is unhealthy once no check finished for five minutes, also when the first one never did", async () => {
  start();
  later(299);
  expect((await health()).status).toBe(200);
  later(300);
  expect(await health()).toMatchObject({ status: 503, body: { ok: false, lastPassAt: null } });
});
