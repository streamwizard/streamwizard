import { afterAll, beforeAll, expect, it, setSystemTime } from "bun:test";
import { startApp, type AppProcess } from "@/app.fixture-process";

// The addresses under /api/live that the phone app and the dashboard call, on
// the whole app. What they do: modules/live-sessions.

let app: AppProcess;

beforeAll(async () => {
  setSystemTime(); // the real clock: another test file may leave a frozen one
  app = await startApp();
}, 30_000);

afterAll(() => {
  app.stop();
});

const statusOf = async (method: string, path: string) => (await fetch(new URL(path, app.url), { method })).status;

it.each([
  ["GET", "/api/live/regions"],
  ["GET", "/api/live/keys"],
  ["POST", "/api/live/sessions"],
  ["POST", "/api/live/sessions/0123456789abcdef/renew"],
  ["POST", "/api/live/sessions/0123456789abcdef/end"],
  ["GET", "/api/live/cloud-obs"],
  ["POST", "/api/live/cloud-obs/start"],
  ["POST", "/api/live/cloud-obs/session"],
  ["POST", "/api/live/ingest-sessions/reset-latency"],
])("%s %s exists, and starts with the login", async (method, path) => {
  // The login server doesn't exist here. An address the app doesn't have is a 404.
  expect(await statusOf(method, path)).toBe(503);
  expect(await statusOf(method, `${path}/nothing`)).toBe(404);
});
