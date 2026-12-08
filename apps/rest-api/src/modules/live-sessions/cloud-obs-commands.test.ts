import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { NodeTokenInput } from "@repo/node-token";

const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: { NODE_TOKEN_PUBLIC_JWKS: undefined } }));
const { resetCloudObsCommandLimits, runCloudObsCommand } = await import("@/modules/live-sessions/cloud-obs-commands");
const { cloudObsCommandSchema } = await import("@/modules/live-sessions/schemas");
type Deps = NonNullable<Parameters<typeof runCloudObsCommand>[2]>;

const USER = "4e440000-0000-4000-8000-000000000001";
const row = (id: string, status: string) => ({
  id,
  status,
  node_id: `node-${id}`,
  updated_at: "2026-12-01T00:00:00Z",
  obs_nodes: { api_url: `https://${id}.example/` },
});

let signed: NodeTokenInput[];
let calls: { url: string; body: unknown }[];
let nodeResponse: () => Promise<Response>;

function deps(rows: ReturnType<typeof row>[]): Deps {
  return {
    listInstances: async () => rows,
    sign: async (input) => {
      signed.push(input);
      return "tok";
    },
    fetch: async (url, init) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return nodeResponse();
    },
  };
}

const results = (...r: unknown[]) => async () => Response.json({ results: r });

beforeEach(() => {
  resetCloudObsCommandLimits();
  signed = [];
  calls = [];
  nodeResponse = results({ ok: true, response: {} });
});

describe("runCloudObsCommand", () => {
  it("lists scenes in OBS UI order with an obs:command token", async () => {
    nodeResponse = results({
      ok: true,
      response: {
        currentProgramSceneUuid: "u2",
        scenes: [
          { sceneUuid: "u1", sceneName: "Bottom", sceneIndex: 0 },
          { sceneUuid: "u2", sceneName: "Top", sceneIndex: 1 },
        ],
      },
    });
    const result = await runCloudObsCommand(USER, { command: "list_scenes" }, deps([row("a", "stopped"), row("b", "running")]));
    expect(result).toEqual({
      ok: true,
      body: { currentSceneUuid: "u2", scenes: [{ uuid: "u2", name: "Top" }, { uuid: "u1", name: "Bottom" }] },
    });
    expect(signed).toEqual([{ nodeId: "node-b", userId: USER, scope: "obs:command", instanceId: "b", role: "user" }]);
    expect(calls).toEqual([{ url: "https://b.example/obs/instances/b/command", body: { commands: [{ request: "GetSceneList" }] } }]);
  });

  it("switches the scene", async () => {
    const result = await runCloudObsCommand(USER, { command: "switch_scene", sceneUuid: "u1" }, deps([row("a", "running")]));
    expect(result).toEqual({ ok: true, body: { ok: true, sceneUuid: "u1" } });
    expect(calls[0]!.body).toEqual({ commands: [{ request: "SetCurrentProgramScene", params: { sceneUuid: "u1" } }] });
  });

  it("no instance on this account (someone else's is never listed): 404 code, no node call", async () => {
    expect(await runCloudObsCommand(USER, { command: "list_scenes" }, deps([]))).toEqual({ ok: false, reason: "no_instance" });
    expect(calls).toHaveLength(0);
  });

  it("instance not running: not_running, no token signed", async () => {
    expect(await runCloudObsCommand(USER, { command: "list_scenes" }, deps([row("a", "stopped")]))).toEqual({ ok: false, reason: "not_running" });
    expect(signed).toHaveLength(0);
  });

  it("maps node 404 and 409", async () => {
    nodeResponse = async () => new Response("{}", { status: 404 });
    expect(await runCloudObsCommand(USER, { command: "list_scenes" }, deps([row("a", "running")]))).toEqual({ ok: false, reason: "no_instance" });
    nodeResponse = async () => new Response("{}", { status: 409 });
    expect(await runCloudObsCommand(USER, { command: "list_scenes" }, deps([row("a", "running")]))).toEqual({ ok: false, reason: "not_running" });
  });

  it("node 502 and a network error are obs_unreachable", async () => {
    const d = deps([row("a", "running")]);
    nodeResponse = async () => new Response("{}", { status: 502 });
    expect(await runCloudObsCommand(USER, { command: "list_scenes" }, d)).toEqual({ ok: false, reason: "obs_unreachable" });
    nodeResponse = async () => {
      throw new TypeError("fetch failed");
    };
    expect(await runCloudObsCommand(USER, { command: "list_scenes" }, d)).toEqual({ ok: false, reason: "obs_unreachable" });
  });

  it("a switch to a scene OBS does not have (code 600) is unknown_scene", async () => {
    nodeResponse = results({ ok: false, error: "No source was found", code: 600 });
    expect(await runCloudObsCommand(USER, { command: "switch_scene", sceneUuid: "x" }, deps([row("a", "running")]))).toEqual({ ok: false, reason: "unknown_scene" });
  });

  it("any other per-command failure on switch or list is obs_refused", async () => {
    const d = deps([row("a", "running")]);
    nodeResponse = results({ ok: false, error: "obs-websocket closed" });
    expect(await runCloudObsCommand(USER, { command: "switch_scene", sceneUuid: "x" }, d)).toEqual({ ok: false, reason: "obs_refused" });
    expect(await runCloudObsCommand(USER, { command: "list_scenes" }, d)).toEqual({ ok: false, reason: "obs_refused" });
    nodeResponse = results({ ok: false, error: "Not ready", code: 207 });
    expect(await runCloudObsCommand(USER, { command: "switch_scene", sceneUuid: "x" }, d)).toEqual({ ok: false, reason: "obs_refused" });
    nodeResponse = results({ ok: false, error: "odd", code: 600 });
    expect(await runCloudObsCommand(USER, { command: "list_scenes" }, d)).toEqual({ ok: false, reason: "obs_refused" });
  });

  it("rate limits at a burst of 10 per user", async () => {
    const d = deps([row("a", "running")]);
    for (let i = 0; i < 10; i++) expect((await runCloudObsCommand(USER, { command: "switch_scene", sceneUuid: "u1" }, d)).ok).toBe(true);
    const limited = await runCloudObsCommand(USER, { command: "switch_scene", sceneUuid: "u1" }, d);
    expect(limited).toEqual({ ok: false, reason: "rate_limited", retryAfterSeconds: 1 });
    expect((await runCloudObsCommand("other-user", { command: "switch_scene", sceneUuid: "u1" }, d)).ok).toBe(true);
  });
});

describe("cloudObsCommandSchema", () => {
  it("accepts the two commands only", () => {
    expect(cloudObsCommandSchema.safeParse({ command: "list_scenes" }).success).toBe(true);
    expect(cloudObsCommandSchema.safeParse({ command: "switch_scene", sceneUuid: "u1" }).success).toBe(true);
    for (const bad of [null, {}, { command: "StartStream" }, { command: "switch_scene" }, { command: "switch_scene", sceneUuid: "" }, { command: "switch_scene", sceneUuid: "x".repeat(65) }]) {
      expect(cloudObsCommandSchema.safeParse(bad).success).toBe(false);
    }
  });
});
