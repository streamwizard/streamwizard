import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import {
  answers,
  depsFor,
  fails,
  instance,
  page,
  reports,
  resetCloudObs,
  sent,
  signed,
  TOKEN,
  USER,
} from "./cloud-obs.fixture";

mock.module("@repo/supabase", () => ({ supabase: {} }));
const { openCloudObsSession, resetCloudObsSessionLimits } = await import("./cloud-obs-session");

// Each test has an hour of its own, so a report isn't held back by the one before it.
let hours = 0;
beforeEach(() => {
  resetCloudObs();
  resetCloudObsSessionLimits();
  setSystemTime(new Date(Date.parse("2026-12-24T00:00:00Z") + ++hours * 61 * 60_000));
});
afterEach(() => void setSystemTime());

const refused = <Reason extends string>(reason: Reason) => ({ ok: false as const, reason });
const ticket = (value: string) => answers(200, { ticket: value, expires_in: 30 });
const running = [instance("a", "running")];

test("the address of the instance's WebSocket with the node's ticket in it, never the token", async () => {
  expect(await openCloudObsSession(USER, depsFor(running, ticket("a+b/c=")))).toEqual({
    ok: true,
    wsUrl: "wss://a.example.test/obs/instances/a/ws?ticket=a%2Bb%2Fc%3D",
  });
  expect(signed).toEqual([{ nodeId: "node-a", userId: USER, scope: "obs:command", instanceId: "a", role: "user" }]);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.url).toBe("https://a.example.test/obs/instances/a/ws-ticket");
  expect(sent[0]!.init).toMatchObject({
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}` },
    redirect: "error",
  });
  expect(sent[0]!.init.signal).toBeInstanceOf(AbortSignal);
});

test.each([
  ["http://192.0.2.5:8030", "http://192.0.2.5:8030", "ws://192.0.2.5:8030"],
  ["https://node.example.test/base/", "https://node.example.test/base", "wss://node.example.test/base"],
  ["https://node.example.test/base?x=1#f", "https://node.example.test/base", "wss://node.example.test/base"],
  ["https://user:pass@node.example.test", "https://node.example.test", "wss://node.example.test"],
])("a node at %s", async (apiUrl, http, ws) => {
  const wsUrl = `${ws}/obs/instances/a/ws?ticket=t1`;
  const deps = depsFor([instance("a", "running", { apiUrl })], ticket("t1"));
  expect(await openCloudObsSession(USER, deps)).toEqual({ ok: true, wsUrl });
  expect(sent[0]!.url).toBe(`${http}/obs/instances/a/ws-ticket`);
});

test.each([[null], ["ftp://node.example.test"], ["javascript:alert(1)"], ["not a url"]])(
  "a node whose address is %p can't be reached, and gets no token",
  async (apiUrl) => {
    const deps = depsFor([instance("a", "running", { apiUrl })], ticket("t1"));
    expect(await openCloudObsSession(USER, deps)).toEqual(refused("obs_unreachable"));
    expect(signed).toEqual([]);
    expect(sent).toEqual([]);
  },
);

test("of several that run, the one that changed last", async () => {
  const instances = [
    instance("old", "running", { updatedAt: "2026-12-01T00:00:00Z" }),
    instance("new", "running", { updatedAt: "2026-12-02T00:00:00Z" }),
    instance("off", "stopped", { updatedAt: "2026-12-03T00:00:00Z" }),
  ];
  expect((await openCloudObsSession(USER, depsFor(instances, ticket("t1")))).ok).toBe(true);
  expect(signed[0]!.instanceId).toBe("new");
});

test("nothing is signed without an instance that runs and access", async () => {
  expect(await openCloudObsSession(USER, depsFor([], ticket("t1")))).toEqual(refused("no_instance"));
  expect(await openCloudObsSession("someone-else", depsFor(running, ticket("t1")))).toEqual(refused("no_instance"));
  const off = [instance("a", "stopped"), instance("b", "creating")];
  expect(await openCloudObsSession(USER, depsFor(off, ticket("t1")))).toEqual(refused("not_running"));
  const noAccess = depsFor(running, ticket("t1"), { mayControl: async () => false });
  expect(await openCloudObsSession(USER, noAccess)).toEqual(refused("plan_required"));
  for (const broken of [{ listInstances: fails }, { mayControl: fails }]) {
    expect(await openCloudObsSession(USER, depsFor(running, ticket("t1"), broken))).toEqual(refused("failed"));
  }
  expect(signed).toEqual([]);
  expect(sent).toEqual([]);
});

test("not_configured without a key to sign with, with one report", async () => {
  const deps = depsFor(running, ticket("t1"), { sign: () => Promise.reject(new Error("no key")) });
  for (let i = 0; i < 2; i++) expect(await openCloudObsSession(USER, deps)).toEqual(refused("not_configured"));
  expect(sent).toEqual([]);
  expect(reports.map(({ action }) => action)).toEqual(["live-sessions.cloud-obs-node"]);
});

test("what the node knows better: the instance is stopped, or asked for too often", async () => {
  const open = (node: ReturnType<typeof answers>) => openCloudObsSession(USER, depsFor(running, node));
  const wait = (retryAfterSeconds: number) => ({ ...refused("rate_limited"), retryAfterSeconds });
  const stopped = { error: "Instance is not running (status: stopped)" };
  expect(await open(answers(409, stopped))).toEqual(refused("not_running"));
  expect(await open(answers(429, {}, { "Retry-After": "7" }))).toEqual(wait(7));
  expect(await open(answers(429, {}, { "Retry-After": "86400" }))).toEqual(wait(60));
  expect(await open(answers(429, {}, { "Retry-After": "soon" }))).toEqual(wait(1));
  expect(await open(answers(429))).toEqual(wait(1));
  expect(reports).toEqual([]);
});

// The database just said that it runs, so "it isn't there" can't be passed on as the truth.
test.each([
  ["the node doesn't know the instance", answers(404, { error: "Instance not found" })],
  ["something in front of the node answers 404", page(404)],
  ["something in front of the node answers 409", page(409)],
])("obs_unreachable, with a report, when %s", async (_name, node) => {
  expect(await openCloudObsSession(USER, depsFor(running, node))).toEqual(refused("obs_unreachable"));
  expect(reports).toHaveLength(1);
});

test("an answer or a ticket that is far too long is refused, and not read to its end", async () => {
  const long = depsFor(running, ticket("t".repeat(201)));
  expect(await openCloudObsSession(USER, long)).toEqual(refused("obs_unreachable"));

  const KB = 1024;
  let sentKb = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(stream) {
      if (sentKb === 0) stream.enqueue(new TextEncoder().encode('{"ticket":"t","filler":"'));
      stream.enqueue(new Uint8Array(KB).fill(97));
      if (++sentKb < 4 * KB) return;
      stream.enqueue(new TextEncoder().encode('"}'));
      stream.close();
    },
  });
  const flood = depsFor(running, () => new Response(body));
  expect(await openCloudObsSession(USER, flood)).toEqual(refused("obs_unreachable"));
  expect(sentKb).toBeLessThan(100);
});

test("obs_unreachable for every other answer, and none", async () => {
  const down = (error: Error) => () => Promise.reject(error);
  for (const node of [
    ...[401, 403, 500, 502].map((status) => answers(status, { ticket: "t1" })),
    ...[{}, { ticket: "" }, { ticket: 42 }, null].map((body) => answers(200, body)),
    () => new Response("not json"),
    down(new DOMException("The operation timed out.", "TimeoutError")),
    down(new TypeError("fetch failed")),
  ]) {
    expect(await openCloudObsSession(USER, depsFor(running, node))).toEqual(refused("obs_unreachable"));
  }
});

test("neither the token nor the ticket gets into a report", async () => {
  const TICKET = "SECRET-TICKET";
  for (const node of [
    ticket(TICKET),
    answers(401, { ticket: TICKET, token: TOKEN }),
    answers(500, { ticket: TICKET, token: TOKEN }),
    answers(200, { tickets: [TICKET] }),
    () => Promise.reject(new TypeError(`fetch failed ${TOKEN} ${TICKET}`)),
  ]) {
    await openCloudObsSession(USER, depsFor(running, node));
  }
  expect(reports).toHaveLength(4);
  const seen = Bun.inspect(reports, { depth: 10 });
  expect(seen).not.toContain(TOKEN);
  expect(seen).not.toContain(TICKET);
});

test("30 a minute, and nothing is read or signed after that", async () => {
  const deps = depsFor(running, ticket("t1"));
  for (let i = 0; i < 30; i++) expect((await openCloudObsSession(USER, deps)).ok).toBe(true);
  resetCloudObs();
  expect(await openCloudObsSession(USER, { ...deps, listInstances: fails })).toEqual({
    ok: false,
    reason: "rate_limited",
    retryAfterSeconds: 60,
  });
  expect(signed).toEqual([]);
  expect(reports).toEqual([]);
  expect(await openCloudObsSession("someone-else", deps)).toEqual(refused("no_instance"));
});
