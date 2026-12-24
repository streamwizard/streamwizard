import { beforeEach, expect, spyOn, test } from "bun:test";
import * as metrics from "@repo/metrics";
import { Hono, type MiddlewareHandler } from "hono";
import { trackLiveFailures } from "./api-errors";

const USER = "0e0e0000-0000-4000-8000-000000000001";
const track = spyOn(metrics, "trackLiveApiError").mockImplementation(() => {});
beforeEach(() => void track.mockClear());

/** Stands in for supabaseAuth(): the user is known only after this ran. */
const signIn: MiddlewareHandler = async (c, next) => {
  if (c.req.header("Authorization") !== "Bearer user") return c.json({ error: "Unauthorized" }, 401);
  c.set("user", { id: USER });
  await next();
};

const app = new Hono();
app.onError((_error, c) => c.json({ error: "Internal server error" }, 500));
app.use("*", trackLiveFailures("create"), signIn);
app.get("/ok", (c) => c.json({ ok: true }));
app.get("/no-key", (c) => {
  c.set("liveFailReason", "no_key");
  return c.json({ error: "No key" }, 422);
});
app.get("/throws", () => {
  throw new Error("database down");
});
app.get("/status/:status", (c) => c.body(null, Number(c.req.param("status")) as 400));

const call = (path: string, signedIn = true) =>
  app.request(path, { headers: signedIn ? { Authorization: "Bearer user" } : {} });

test("a refused call counts once, with the route's reason", async () => {
  expect((await call("/no-key")).status).toBe(422);
  expect(track.mock.calls).toEqual([[{ userId: USER, action: "create", reason: "no_key", status: 422 }]]);
});

test.each([
  [400, "bad_request"],
  [401, "unauthorized"],
  [404, "not_found"],
  [413, "too_large"],
  [426, "old_client"],
  [429, "rate_limited"],
  [500, "failed"],
  [503, "failed"],
])("a %i without a reason counts as %s", async (status, reason) => {
  await call(`/status/${status}`);
  expect(track.mock.calls).toEqual([[{ userId: USER, action: "create", reason, status }]]);
});

test("a handler that throws counts as failed", async () => {
  expect((await call("/throws")).status).toBe(500);
  expect(track.mock.calls).toEqual([[{ userId: USER, action: "create", reason: "failed", status: 500 }]]);
});

test("a call that worked, and one of nobody signed in, count nothing", async () => {
  expect((await call("/ok")).status).toBe(200);
  expect((await call("/no-key", false)).status).toBe(401);
  expect(track).not.toHaveBeenCalled();
});
