import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { NodeTokenInput } from "@repo/node-token";

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: { NODE_TOKEN_PUBLIC_JWKS: undefined } }));
const { resetCloudObsLimits, startCloudObs } = await import("@/modules/live-sessions/cloud-obs");
type Deps = NonNullable<Parameters<typeof startCloudObs>[1]>;

const USER = "4e440000-0000-4000-8000-000000000001";
const row = (id: string, status: string, updated_at = "2026-12-01T00:00:00Z") => ({
  id,
  status,
  node_id: `node-${id}`,
  updated_at,
  obs_nodes: { api_url: `https://${id}.example/` },
});

let signed: NodeTokenInput[];
let calls: { url: string; init: RequestInit }[];
let nodeResponse: () => Promise<Response>;

function deps(rows: ReturnType<typeof row>[], over: Partial<Deps> = {}): Deps {
  return {
    listInstances: async () => rows,
    hasPlan: async () => true,
    signingConfigured: () => true,
    sign: async (input) => {
      signed.push(input);
      return "tok";
    },
    fetch: async (url, init) => {
      calls.push({ url, init });
      return nodeResponse();
    },
    ...over,
  };
}

beforeEach(() => {
  resetCloudObsLimits();
  signed = [];
  calls = [];
  nodeResponse = async () => new Response("{}", { status: 200 });
});

describe("startCloudObs", () => {
  it("starts the most recently updated stopped instance with an instances:control token", async () => {
    const result = await startCloudObs(USER, deps([row("a", "stopped", "2026-11-01T00:00:00Z"), row("b", "error", "2026-12-01T00:00:00Z")]));
    expect(result).toEqual({ ok: true, state: "starting", accepted: true });
    expect(signed).toEqual([{ nodeId: "node-b", userId: USER, scope: "instances:control", instanceId: "b", role: "user" }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://b.example/instances/b/start");
    expect(calls[0]!.init?.method).toBe("POST");
    expect((calls[0]!.init?.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("answers 202 without waiting for the node", async () => {
    nodeResponse = () => new Promise(() => {});
    expect(await startCloudObs(USER, deps([row("a", "stopped")]))).toMatchObject({ ok: true, accepted: true });
  });

  it("is idempotent while running or starting", async () => {
    expect(await startCloudObs(USER, deps([row("a", "stopped"), row("b", "running")]))).toEqual({ ok: true, state: "running", accepted: false });
    expect(await startCloudObs(USER, deps([row("a", "error"), row("b", "creating")]))).toEqual({ ok: true, state: "starting", accepted: false });
    expect(calls).toHaveLength(0);
  });

  it("refuses without an instance or plan", async () => {
    expect(await startCloudObs(USER, deps([]))).toEqual({ ok: false, reason: "no_instance" });
    expect(await startCloudObs(USER, deps([row("a", "stopped")], { hasPlan: async () => false }))).toEqual({ ok: false, reason: "plan_required" });
    expect(calls).toHaveLength(0);
  });

  it("fails when a lookup fails", async () => {
    const boom = async () => {
      throw new Error("db");
    };
    expect(await startCloudObs(USER, deps([row("a", "stopped")], { hasPlan: boom }))).toEqual({ ok: false, reason: "failed" });
    expect(await startCloudObs(USER, deps([], { listInstances: boom }))).toEqual({ ok: false, reason: "failed" });
  });

  it("is not configured without a signing key", async () => {
    expect(await startCloudObs(USER, deps([row("a", "stopped")], { signingConfigured: () => false }))).toEqual({ ok: false, reason: "not_configured" });
    expect(signed).toHaveLength(0);
  });

  it("limits starts per user", async () => {
    for (let i = 0; i < 5; i++) await startCloudObs(USER, deps([row("a", "running")]));
    const result = await startCloudObs(USER, deps([row("a", "running")]));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("rate_limited");
  });
});
