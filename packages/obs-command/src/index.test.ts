import { afterEach, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import type { ObsCommand } from "@repo/obs-node-contract/command";

const instance = { id: "i-1", node_id: "n-1", status: "running", apiUrl: "https://node.test/" };
let found: (typeof instance | null)[] = [];
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/supabase/crypto", () => ({ decryptToken: () => "key" }));
mock.module("@repo/supabase/queries/obs-nodes/instances", () => ({
  getRunningInstanceWithNodeUrl: async () => ({ data: found.length > 1 ? found.shift() : found[0], error: null }),
}));
mock.module("@repo/supabase/queries/obs-nodes/node-api-keys", () => ({
  getNodeCommandKeyEncrypted: async () => ({ key_ciphertext: "a", key_iv: "b", key_tag: "c" }),
}));

const { BUDGET_MARGIN_MS, ObsNotRunningError, ObsRequestNotAllowedError, resetInstanceCache, sendObsCommands } = await import("./index");
const COMMANDS: ObsCommand[] = [{ request: "GetSceneList" }];
const DONE = { results: [{ ok: true }] };
const moved = { ...instance, id: "i-2" };
const realFetch = globalThis.fetch;
type Next = number | object | (() => Promise<Response>);
let calls: { url: string; auth: string | null; body: { commands: ObsCommand[]; budget_ms: number } }[] = [];

/** The node's answers in turn, the last one again and again: a status, a body, or something that takes time. */
function answer(...answers: Next[]) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(init.body as string) });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    const res = typeof next === "function" ? next() : typeof next === "number" ? new Response("no", { status: next }) : Response.json(next);
    const aborted = new Promise<never>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    return Promise.race([res, aborted]);
  }) as unknown as typeof fetch;
}
const after = (ms: number, status: number, body: object = {}) => () => Bun.sleep(ms).then(() => Response.json(body, { status }));
const send = (deadlineMs = 2_000) => sendObsCommands("u", COMMANDS, { deadlineMs });
const sentTo = () => calls.map((c) => c.url.split("/")[5]);

beforeEach(() => {
  setSystemTime();
  calls = [];
  found = [instance];
  resetInstanceCache();
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("sends the batch to the user's own node with its key", async () => {
  answer({ results: [{ ok: true, response: { scenes: [] } }] });
  expect(await send()).toEqual([{ ok: true, response: { scenes: [] } }]);
  expect(calls).toEqual([
    { url: "https://node.test/obs/instances/i-1/command", auth: "Bearer key", body: { commands: COMMANDS, budget_ms: expect.any(Number) } },
  ]);
});

test("keeps OBS's status when it refused a request", async () => {
  answer({ results: [{ ok: false, error: "not found", code: 600 }] });
  expect(await send()).toEqual([{ ok: false, error: "not found", code: 600 }]);
});

test("says when nothing is running, whether the database or the node knows", async () => {
  found = [null];
  await expect(send()).rejects.toBeInstanceOf(ObsNotRunningError);
  found = [instance];
  answer(409);
  await expect(send()).rejects.toBeInstanceOf(ObsNotRunningError);
});

test("says when the node doesn't know a request", async () => {
  answer(400);
  await expect(send()).rejects.toBeInstanceOf(ObsRequestNotAllowedError);
});

test.each([
  [404, "obs_not_running"],
  [409, "obs_not_running"],
  [400, "request_not_allowed"],
  [502, "obs_unreachable"],
  [504, "node_busy"],
  [401, "node_error"],
  [500, "node_error"],
])("the node's %p is %p", async (status, reason) => {
  answer(status);
  await expect(send()).rejects.toMatchObject({ reason });
  expect(calls).toHaveLength(1);
});

test.each([{ results: [] }, { nothing: true }, () => Promise.resolve(new Response("not json"))])(
  "an answer that can't be read is an error",
  async (unreadable) => {
    answer(unreadable);
    await expect(send()).rejects.toMatchObject({ reason: "node_error", mayHaveRun: true });
  },
);

describe("the time limit", () => {
  test("is the caller's, for both sends together", async () => {
    answer(after(500, 200, DONE));
    await expect(send(50)).rejects.toMatchObject({ reason: "node_timeout" });

    calls = [];
    resetInstanceCache();
    found = [instance, moved];
    answer(after(100, 409), after(100, 200, DONE));
    await expect(send(150)).rejects.toMatchObject({ reason: "node_timeout" });
    expect(sentTo()).toEqual(["i-1", "i-2"]);
  });

  test("tells the node how long it may take, the second send less", async () => {
    found = [instance, moved];
    answer(after(300, 409), DONE);
    await send(2_000);
    const [first, second] = calls.map((c) => c.body.budget_ms) as [number, number];
    expect(first).toBeLessThanOrEqual(2_000 - BUDGET_MARGIN_MS);
    expect(first).toBeGreaterThan(1_500);
    expect(second).toBeLessThanOrEqual(first - 250);
  });

  test.each([
    [100_000, 5_000],
    [200, 1],
  ])("with %p ms to go the node hears %p", async (deadlineMs, budget) => {
    answer(DONE);
    await send(deadlineMs);
    expect(calls[0]?.body.budget_ms).toBe(budget);
  });
});

describe("trying once more", () => {
  const refused = () => Promise.reject(Object.assign(new Error("refused"), { code: "ConnectionRefused" }));
  const lost = () => Promise.reject(Object.assign(new Error("closed"), { code: "ECONNRESET" }));

  test.each<[string, Next]>([
    ["unknown there", 404],
    ["not running there", 409],
    ["request not known there", 400],
    ["OBS not reachable there", 502],
    ["the queue took too long there", 504],
    ["connection refused", refused],
  ])("on the instance the user moved to: %s", async (_name, first) => {
    found = [instance, moved];
    answer(first, DONE);
    expect(await send()).toEqual([{ ok: true }]);
    expect(sentTo()).toEqual(["i-1", "i-2"]);
  });

  test("not when the user's OBS is still the same one", async () => {
    answer(502);
    await expect(send()).rejects.toThrow("HTTP 502");
    expect(calls).toHaveLength(1);
  });

  test.each<[string, Next]>([
    ["no answer in time", after(500, 200, DONE)],
    ["the node failed", 500],
    ["an unreadable answer", { results: [] }],
    ["connection lost", lost],
  ])("not when the batch may have run: %s", async (_name, first) => {
    found = [instance, moved];
    answer(first, DONE);
    await expect(send(100)).rejects.toMatchObject({ mayHaveRun: true });
    expect(sentTo()).toEqual(["i-1"]);
    // The next batch does look up where OBS runs now.
    expect(await send()).toEqual([{ ok: true }]);
    expect(sentTo()).toEqual(["i-1", "i-2"]);
  });
});
