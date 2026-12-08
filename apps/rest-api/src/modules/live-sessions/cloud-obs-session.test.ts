import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { NodeTokenInput } from "@repo/node-token";

const reports: unknown[][] = [];
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (...args: unknown[]) => reports.push(args) }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: { NODE_TOKEN_PUBLIC_JWKS: undefined } }));
const { openCloudObsSession, resetCloudObsSessionLimits } = await import("@/modules/live-sessions/cloud-obs-session");
const { resetCloudObsLimits } = await import("@/modules/live-sessions/cloud-obs");
type Deps = NonNullable<Parameters<typeof openCloudObsSession>[1]>;

const USER = "4e440000-0000-4000-8000-000000000001";
const TOKEN = "SECRET-NODE-TOKEN";
const row = (id: string, status: string, apiUrl: string | null = `https://${id}.example/`, updatedAt = "2026-12-01T00:00:00Z") => ({
  id,
  status,
  node_id: `node-${id}`,
  updated_at: updatedAt,
  obs_nodes: { api_url: apiUrl },
});

let signed: NodeTokenInput[];
let calls: { url: string; init: RequestInit }[];
let nodeResponse: () => Promise<Response>;

function deps(rows: ReturnType<typeof row>[], overrides: Partial<Deps> = {}): Deps {
  return {
    listInstances: async () => rows,
    hasPlan: async () => true,
    sign: async (input) => {
      signed.push(input);
      return TOKEN;
    },
    fetch: async (url, init) => {
      calls.push({ url, init });
      return nodeResponse();
    },
    ...overrides,
  };
}

const ticket = (t: string) => async () => Response.json({ ticket: t, expires_in: 30 });
const unreachable = { ok: false, reason: "obs_unreachable" } as const;
/** Everything handed to reportError, Errors included, as one string. */
const reported = () => JSON.stringify(reports, (_k, v) => (v instanceof Error ? `${v.name}: ${v.message} ${v.stack}` : v));

beforeEach(() => {
  resetCloudObsSessionLimits();
  resetCloudObsLimits();
  reports.length = 0;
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
    const { url, init } = calls[0]!;
    expect(url).toBe("https://b.example/obs/instances/b/ws-ticket");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).get("Authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("http api_url with a port: ws URL on the same host and port", async () => {
    const result = await openCloudObsSession(USER, deps([row("a", "running", "http://10.0.0.5:8030")]));
    expect(result).toEqual({ ok: true, wsUrl: "ws://10.0.0.5:8030/obs/instances/a/ws?ticket=t1" });
    expect(calls[0]!.url).toBe("http://10.0.0.5:8030/obs/instances/a/ws-ticket");
  });

  it("keeps a base path, drops query, fragment and credentials from both URLs", async () => {
    for (const apiUrl of ["https://n.example/base/", "https://n.example/base?x=1#f", "https://u:p@n.example/base"]) {
      calls = [];
      const result = await openCloudObsSession(USER, deps([row("a", "running", apiUrl)]));
      expect(result).toEqual({ ok: true, wsUrl: "wss://n.example/base/obs/instances/a/ws?ticket=t1" });
      expect(calls[0]!.url).toBe("https://n.example/base/obs/instances/a/ws-ticket");
    }
  });

  it("an api_url that is not http(s): obs_unreachable, no token signed, no node call", async () => {
    for (const apiUrl of [null, "ftp://x", "javascript:alert(1)", "not a url"]) {
      expect(await openCloudObsSession(USER, deps([row("a", "running", apiUrl)]))).toEqual(unreachable);
    }
    expect(signed).toHaveLength(0);
    expect(calls).toHaveLength(0);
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

  it("no plan: plan_required, no token signed, no node call", async () => {
    expect(await openCloudObsSession(USER, deps([row("a", "running")], { hasPlan: async () => false }))).toEqual({ ok: false, reason: "plan_required" });
    expect(signed).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("a failed instance or plan lookup is failed", async () => {
    const boom = async () => Promise.reject(new Error("db down"));
    expect(await openCloudObsSession(USER, deps([], { listInstances: boom }))).toEqual({ ok: false, reason: "failed" });
    expect(await openCloudObsSession(USER, deps([row("a", "running")], { hasPlan: boom }))).toEqual({ ok: false, reason: "failed" });
    expect(signed).toHaveLength(0);
  });

  it("maps node 404 and 409", async () => {
    nodeResponse = async () => new Response("{}", { status: 404 });
    expect(await openCloudObsSession(USER, deps([row("a", "running")]))).toEqual({ ok: false, reason: "no_instance" });
    nodeResponse = async () => new Response("{}", { status: 409 });
    expect(await openCloudObsSession(USER, deps([row("a", "running")]))).toEqual({ ok: false, reason: "not_running" });
  });

  it("node 429 is rate_limited with its Retry-After, not reported", async () => {
    nodeResponse = async () => new Response("{}", { status: 429, headers: { "Retry-After": "7" } });
    expect(await openCloudObsSession(USER, deps([row("a", "running")]))).toEqual({ ok: false, reason: "rate_limited", retryAfterSeconds: 7 });
    nodeResponse = async () => new Response("{}", { status: 429 });
    expect(await openCloudObsSession(USER, deps([row("a", "running")]))).toEqual({ ok: false, reason: "rate_limited", retryAfterSeconds: 1 });
    expect(reports).toHaveLength(0);
  });

  it("node 401, 403, 500, a timeout, a network error or a malformed body are obs_unreachable", async () => {
    const d = deps([row("a", "running")]);
    for (const status of [401, 403, 500]) {
      nodeResponse = async () => new Response("{}", { status });
      expect(await openCloudObsSession(USER, d)).toEqual(unreachable);
    }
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

  it("a missing signing key is obs_unreachable, no node call, reported once", async () => {
    const d = deps([row("a", "running")], { sign: async () => Promise.reject(new Error("NODE_TOKEN_SIGNING_JWK is not set")) });
    expect(await openCloudObsSession(USER, d)).toEqual(unreachable);
    expect(await openCloudObsSession(USER, d)).toEqual(unreachable);
    expect(calls).toHaveLength(0);
    expect(reports.map((r) => r[1])).toEqual(["live-sessions.cloud-obs-session.signing-key"]);
  });

  it("never reports the token or the ticket", async () => {
    const d = deps([row("a", "running")]);
    nodeResponse = ticket("SECRET-TICKET");
    expect((await openCloudObsSession(USER, d)).ok).toBe(true);
    for (const status of [401, 500]) {
      nodeResponse = async () => new Response(`{"ticket":"SECRET-TICKET","token":"${TOKEN}"}`, { status });
      await openCloudObsSession(USER, d);
    }
    nodeResponse = async () => {
      throw new TypeError(`fetch failed ${TOKEN}`);
    };
    await openCloudObsSession(USER, d);
    expect(reports.length).toBeGreaterThan(0);
    expect(reported()).not.toContain(TOKEN);
    expect(reported()).not.toContain("SECRET-TICKET");
  });

  it("rate limits at 30 a minute per user, before any lookup, sign or node call", async () => {
    const d = deps([row("a", "running")]);
    for (let i = 0; i < 30; i++) expect((await openCloudObsSession(USER, d)).ok).toBe(true);
    signed = [];
    calls = [];
    const limited = await openCloudObsSession(USER, d);
    expect(limited).toMatchObject({ ok: false, reason: "rate_limited" });
    expect(limited.ok === false && limited.reason === "rate_limited" && limited.retryAfterSeconds).toBeGreaterThan(0);
    expect(signed).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect((await openCloudObsSession("other-user", d)).ok).toBe(true);
  });
});
