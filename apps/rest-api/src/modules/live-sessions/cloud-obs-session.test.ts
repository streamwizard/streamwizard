import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { NodeTokenInput } from "@repo/node-token";

const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: { NODE_TOKEN_PUBLIC_JWKS: undefined } }));
const { openCloudObsSession, resetCloudObsSessionLimits } = await import("@/modules/live-sessions/cloud-obs-session");
type Deps = NonNullable<Parameters<typeof openCloudObsSession>[1]>;

const USER = "4e440000-0000-4000-8000-000000000001";
const row = (id: string, status: string, apiUrl = `https://${id}.example/`, updatedAt = "2026-12-01T00:00:00Z") => ({
  id,
  status,
  node_id: `node-${id}`,
  updated_at: updatedAt,
  obs_nodes: { api_url: apiUrl },
});

let signed: NodeTokenInput[];
let calls: { url: string; init: RequestInit }[];
let nodeResponse: () => Promise<Response>;

function deps(rows: ReturnType<typeof row>[]): Deps {
  return {
    listInstances: async () => rows,
    sign: async (input) => {
      signed.push(input);
      return "tok";
    },
    fetch: async (url, init) => {
      calls.push({ url, init });
      return nodeResponse();
    },
  };
}

const ticket = (t: string) => async () => Response.json({ ticket: t, expires_in: 30 });

beforeEach(() => {
  resetCloudObsSessionLimits();
  signed = [];
  calls = [];
  nodeResponse = ticket("t1");
});

describe("openCloudObsSession", () => {
  it("https api_url: wss URL with the ticket, Bearer obs:command token on the ws-ticket call", async () => {
    nodeResponse = ticket("a+b/c=");
    const result = await openCloudObsSession(USER, deps([row("b", "running")]));
    expect(result).toEqual({ ok: true, wsUrl: "wss://b.example/obs/instances/b/ws?ticket=a%2Bb%2Fc%3D" });
    expect(signed).toEqual([{ nodeId: "node-b", userId: USER, scope: "obs:command", instanceId: "b", role: "user" }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://b.example/obs/instances/b/ws-ticket");
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.redirect).toBe("error");
    expect(calls[0]!.init.body).toBeUndefined();
    expect(new Headers(calls[0]!.init.headers).get("Authorization")).toBe("Bearer tok");
  });

  it("http api_url with a port: ws URL on the same host and port", async () => {
    const result = await openCloudObsSession(USER, deps([row("a", "running", "http://10.0.0.5:8030")]));
    expect(result).toEqual({ ok: true, wsUrl: "ws://10.0.0.5:8030/obs/instances/a/ws?ticket=t1" });
    expect(calls[0]!.url).toBe("http://10.0.0.5:8030/obs/instances/a/ws-ticket");
  });

  it("the newest running instance wins", async () => {
    const rows = [row("old", "running", undefined, "2026-12-01T00:00:00Z"), row("new", "running", undefined, "2026-12-02T00:00:00Z"), row("x", "stopped", undefined, "2026-12-03T00:00:00Z")];
    const result = await openCloudObsSession(USER, deps(rows));
    expect(result).toEqual({ ok: true, wsUrl: "wss://new.example/obs/instances/new/ws?ticket=t1" });
  });

  it("no instance on this account: no_instance, no node call", async () => {
    expect(await openCloudObsSession(USER, deps([]))).toEqual({ ok: false, reason: "no_instance" });
    expect(calls).toHaveLength(0);
  });

  it("none running: not_running, no token signed", async () => {
    expect(await openCloudObsSession(USER, deps([row("a", "stopped"), row("b", "creating")]))).toEqual({ ok: false, reason: "not_running" });
    expect(signed).toHaveLength(0);
  });

  it("maps node 404 and 409", async () => {
    nodeResponse = async () => new Response("{}", { status: 404 });
    expect(await openCloudObsSession(USER, deps([row("a", "running")]))).toEqual({ ok: false, reason: "no_instance" });
    nodeResponse = async () => new Response("{}", { status: 409 });
    expect(await openCloudObsSession(USER, deps([row("a", "running")]))).toEqual({ ok: false, reason: "not_running" });
  });

  it("node 500, a timeout, a network error or a malformed body are obs_unreachable", async () => {
    const d = deps([row("a", "running")]);
    const unreachable = { ok: false, reason: "obs_unreachable" } as const;
    nodeResponse = async () => new Response("{}", { status: 500 });
    expect(await openCloudObsSession(USER, d)).toEqual(unreachable);
    nodeResponse = async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    expect(await openCloudObsSession(USER, d)).toEqual(unreachable);
    nodeResponse = async () => {
      throw new TypeError("fetch failed");
    };
    expect(await openCloudObsSession(USER, d)).toEqual(unreachable);
    for (const body of ["not json", "{}", '{"ticket":""}', '{"ticket":42}']) {
      nodeResponse = async () => new Response(body, { status: 200 });
      expect(await openCloudObsSession(USER, d)).toEqual(unreachable);
    }
  });

  it("a missing signing key is obs_unreachable, no node call", async () => {
    const d = { ...deps([row("a", "running")]), sign: async () => Promise.reject(new Error("NODE_TOKEN_SIGNING_JWK is not set")) };
    expect(await openCloudObsSession(USER, d)).toEqual({ ok: false, reason: "obs_unreachable" });
    expect(calls).toHaveLength(0);
  });

  it("rate limits at 30 a minute per user", async () => {
    const d = deps([row("a", "running")]);
    for (let i = 0; i < 30; i++) expect((await openCloudObsSession(USER, d)).ok).toBe(true);
    const limited = await openCloudObsSession(USER, d);
    expect(limited.ok).toBe(false);
    expect(limited).toMatchObject({ reason: "rate_limited" });
    expect((await openCloudObsSession("other-user", d)).ok).toBe(true);
  });
});
