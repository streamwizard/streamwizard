import { afterEach, beforeEach, expect, mock, test } from "bun:test";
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

const { invalidateInstanceCache, ObsNotRunningError, ObsRequestNotAllowedError, sendObsCommands } = await import("./index");
const COMMANDS: ObsCommand[] = [{ request: "GetSceneList" }];
const realFetch = globalThis.fetch;
let calls: { url: string; auth: string | null }[] = [];

function answer(...statuses: (number | object)[]) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, auth: new Headers(init.headers).get("authorization") });
    const next = statuses.length > 1 ? statuses.shift() : statuses[0];
    return typeof next === "number" ? new Response("no", { status: next }) : Response.json(next);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  calls = [];
  found = [instance];
  invalidateInstanceCache("u");
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("sends the batch to the user's own node with its key", async () => {
  answer({ results: [{ ok: true, response: { scenes: [] } }] });
  expect(await sendObsCommands("u", COMMANDS)).toEqual([{ ok: true, response: { scenes: [] } }]);
  expect(calls).toEqual([{ url: "https://node.test/obs/instances/i-1/command", auth: "Bearer key" }]);
});

test("keeps OBS's status when it refused a request", async () => {
  answer({ results: [{ ok: false, error: "not found", code: 600 }] });
  expect(await sendObsCommands("u", COMMANDS)).toEqual([{ ok: false, error: "not found", code: 600 }]);
});

test("says when nothing is running, whether the database or the node knows", async () => {
  found = [null];
  await expect(sendObsCommands("u", COMMANDS)).rejects.toBeInstanceOf(ObsNotRunningError);
  found = [instance];
  answer(409);
  await expect(sendObsCommands("u", COMMANDS)).rejects.toBeInstanceOf(ObsNotRunningError);
});

test("says when the node doesn't know a request", async () => {
  answer(400);
  await expect(sendObsCommands("u", COMMANDS)).rejects.toBeInstanceOf(ObsRequestNotAllowedError);
});

test("tries once more only when the instance moved", async () => {
  answer(502);
  await expect(sendObsCommands("u", COMMANDS)).rejects.toThrow("HTTP 502");
  expect(calls).toHaveLength(1);

  invalidateInstanceCache("u");
  found = [instance, { ...instance, id: "i-2" }];
  answer(502, { results: [{ ok: true }] });
  expect(await sendObsCommands("u", COMMANDS)).toEqual([{ ok: true }]);
  expect(calls.at(-1)?.url).toContain("/i-2/");
});

test("an answer that can't be read is an error", async () => {
  answer({ results: [] });
  await expect(sendObsCommands("u", COMMANDS)).rejects.toThrow("another number");
});
