import { afterAll, beforeAll, expect, it, setSystemTime } from "bun:test";
import { startApp, type AppProcess } from "@/app.fixture-process";

// The address the phone app calls for its account (AccountApi.kt), on the whole
// app. What it does: modules/accounts/routes.test.ts.

let app: AppProcess;

beforeAll(async () => {
  setSystemTime(); // the real clock: another test file may leave a frozen one
  app = await startApp();
}, 30_000);

afterAll(() => {
  app.stop();
});

it.each(["GET", "DELETE"])("%s /api/account exists, and starts with the login", async (method) => {
  const res = await fetch(new URL("/api/account", app.url), { method });
  // The login server doesn't exist here. An address the app doesn't have is a 404.
  expect(res.status).toBe(503);
});
