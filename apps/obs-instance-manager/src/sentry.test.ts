import { afterAll, beforeAll, expect, test } from "bun:test";
import { flushSentry } from "@repo/sentry";

// The real SDK against a server on this machine that plays Sentry.

const envelopes: string[] = [];
const sentry = Bun.serve({
  port: 0,
  fetch: async (request) => {
    const body = new Uint8Array(await request.arrayBuffer());
    envelopes.push(new TextDecoder().decode(request.headers.get("content-encoding") === "gzip" ? Bun.gunzipSync(body) : body));
    return Response.json({});
  },
});
const before = { APP_ENV: process.env.APP_ENV, NODE_ENV: process.env.NODE_ENV, SENTRY_DSN: process.env.SENTRY_DSN };
delete process.env.SENTRY_DSN;
const { startSentry } = await import("./sentry");
const { log } = await import("./utils/logger");
const DSN = `http://key@127.0.0.1:${sentry.port}/1`;

/** The error events that reached Sentry. */
async function sent() {
  await flushSentry();
  return envelopes
    .flatMap((envelope) => envelope.split("\n"))
    .flatMap((line) => (line.includes('"event_id"') && line.includes('"level"') ? [JSON.parse(line)] : []));
}

beforeAll(() => {
  process.env.APP_ENV = "";
  process.env.NODE_ENV = "";
});
afterAll(async () => {
  for (const [key, value] of Object.entries(before)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await sentry.stop(true);
});

test("stays off without a DSN, and with an environment it doesn't know, and says why", async () => {
  expect(startSentry({})).toContain("SENTRY_DSN");
  expect(startSentry({ SENTRY_DSN: DSN })).toContain("production, staging, development");
  log("error", "nobody hears this");
  expect(await sent()).toEqual([]);
});

test("a logged error arrives with the node and the environment; a warning doesn't", async () => {
  process.env.APP_ENV = "staging";
  expect(startSentry({ SENTRY_DSN: DSN, NODE_ID: "node-1" })).toBeNull();
  log("warn", "image pull failed, using local cached image");
  log("error", "instance crashed", { instanceId: "i-1", exitCode: 139 });
  expect(await sent()).toMatchObject([
    {
      message: "instance crashed",
      level: "error",
      environment: "staging",
      tags: { service: "obs-instance-manager", node_id: "node-1" },
      extra: { instanceId: "i-1", exitCode: 139 },
    },
  ]);
});
