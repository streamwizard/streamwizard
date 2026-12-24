import { afterAll, beforeAll, expect, it, setSystemTime } from "bun:test";
import { startApp, type AppProcess } from "@/app.fixture-process";

// The address the OBS plugin calls (crates/plugin-auth), on the whole app. What
// it does: modules/obs-plugin.

let app: AppProcess;

beforeAll(async () => {
  setSystemTime(); // the real clock: another test file may leave a frozen one
  app = await startApp();
}, 30_000);

afterAll(() => {
  app.stop();
});

it("/api/obs-plugin answers by itself: no website login, no browser access", async () => {
  const headers = { Origin: "http://localhost:3000", Authorization: "Bearer not-a-plugin-token" };
  for (const [method, path] of [
    ["GET", "/feeds"],
    ["POST", "/sessions"],
    ["POST", "/sessions/9f3c2a71e04b5d18/renew"],
    ["POST", "/sessions/9f3c2a71e04b5d18/end"],
  ] as const) {
    const res = await fetch(new URL(`/api/obs-plugin${path}`, app.url), { method, headers });
    // Behind the login of the "/api/*" routes this is a 503: that server doesn't exist here.
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid plugin token" });
    expect(res.headers.has("access-control-allow-origin")).toBe(false);
  }
});
