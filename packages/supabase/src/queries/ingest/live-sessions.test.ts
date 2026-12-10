import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { createLiveSession } from "./live-sessions";

// What createLiveSession sends to create_live_session (SWIRL-418: the node
// id; SWIRL-393: the auto-grow ceiling).

function rpcClient() {
  const calls: { rpc: string; args: Record<string, unknown> }[] = [];
  const client = {
    async rpc(rpc: string, args: Record<string, unknown>) {
      calls.push({ rpc, args });
      return { data: [{ wire_id: "9f3c2a71e04b5d18", expires_at: "2026-12-09T10:00:00+00:00", latency_ms: 2000 }], error: null };
    },
  };
  return { client: client as unknown as SupabaseClient<Database>, calls };
}

const row = {
  user_id: "0e0e0000-0000-4000-8000-0000000000a1",
  key_id: "4e440000-0000-4000-8000-0000000000a1",
  stream_key: "sk",
  wire_id: "9f3c2a71e04b5d18",
  secret_ciphertext: "ct",
  secret_iv: "iv",
  secret_tag: "tag",
  protocol_version: 1,
  created_ip: null,
  lifetime_s: 600,
  latency_ms: 2000,
  latency_max_ms: null,
};

describe("createLiveSession", () => {
  test("passes the node id as p_node_id; no node leaves it out (the function's NULL default)", async () => {
    const NODE = "aaaaaaaa-0000-4000-8000-0000000000d1";
    const bound = rpcClient();
    await createLiveSession(bound.client, { ...row, node_id: NODE });
    expect(bound.calls[0]!.rpc).toBe("create_live_session");
    expect(bound.calls[0]!.args.p_node_id).toBe(NODE);

    const unbound = rpcClient();
    await createLiveSession(unbound.client, { ...row, node_id: null });
    expect(unbound.calls[0]!.args.p_node_id).toBeUndefined();
  });

  test("passes the auto-grow ceiling as p_latency_max_ms; none leaves it out (auto-grow off)", async () => {
    const grown = rpcClient();
    await createLiveSession(grown.client, { ...row, node_id: null, latency_max_ms: 8000 });
    expect(grown.calls[0]!.args.p_latency_max_ms).toBe(8000);

    const plain = rpcClient();
    await createLiveSession(plain.client, { ...row, node_id: null });
    expect(plain.calls[0]!.args.p_latency_max_ms).toBeUndefined();
  });
});
