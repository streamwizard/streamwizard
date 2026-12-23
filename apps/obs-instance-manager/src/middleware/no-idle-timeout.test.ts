import { expect, test } from "bun:test";
import { Hono } from "hono";
import { noIdleTimeout } from "./no-idle-timeout";

// Stands in for the Bun server, which Hono passes as env.
function setup() {
  const timeouts: number[] = [];
  const server = { timeout: (_req: Request, seconds: number) => timeouts.push(seconds) };
  const app = new Hono();
  app.use("*", noIdleTimeout);
  app.all("*", (c) => c.text("ok"));
  return { timeouts, request: (method: string) => app.request("/instances/i-1/start", { method }, server) };
}

test("a call that changes an instance may take as long as it needs", async () => {
  const { timeouts, request } = setup();
  for (const method of ["POST", "PATCH", "DELETE"]) expect((await request(method)).status).toBe(200);
  expect(timeouts).toEqual([0, 0, 0]);
});

test("a read keeps the server's idle timeout", async () => {
  const { timeouts, request } = setup();
  await request("GET");
  expect(timeouts).toEqual([]);
});

test("works when the app is called without a server", async () => {
  const app = new Hono();
  app.use("*", noIdleTimeout);
  app.post("*", (c) => c.text("ok"));
  expect((await app.request("/instances", { method: "POST" })).status).toBe(200);
});
