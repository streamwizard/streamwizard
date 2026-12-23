import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { closeAlertState } from "./alerts";

const FIRING = {
  id: "11111111-1111-4111-8111-111111111111",
  rule_id: "obs.node_silent",
  env: "prod",
  entity_id: "node-1",
  status: "firing",
  severity: "crit",
  consecutive_breaches: 12,
  first_fired_at: "2026-10-01T00:00:00Z",
  last_notified_at: "2026-10-01T01:00:00Z",
  silenced_until: null,
  notify_failed: true,
  last_value: 99,
  message: "node-1 last reported 1440m ago",
  updated_at: "2026-10-02T00:00:00Z",
};

/** A client whose alert table holds one row, and that remembers what is saved. */
function clientWith(row: typeof FIRING, rpcError: { message: string } | null = null) {
  const filters: Record<string, string> = {};
  const saved: { p_states: Record<string, unknown>[]; p_events: Record<string, unknown>[] }[] = [];
  const query = {
    select: () => query,
    eq: (column: string, value: string) => {
      filters[column] = value;
      return query;
    },
    maybeSingle: async () => ({
      data: Object.entries(filters).every(([column, value]) => row[column as keyof typeof FIRING] === value) ? row : null,
      error: null,
    }),
  };
  const client = {
    from: () => query,
    rpc: async (_name: string, params: (typeof saved)[number]) => {
      saved.push(params);
      return { error: rpcError };
    },
  } as unknown as SupabaseClient<Database>;
  return { client, saved };
}

describe("closeAlertState", () => {
  test("closes the alert, owes no message about it and writes it in the history", async () => {
    const { client, saved } = clientWith(FIRING);
    await closeAlertState(client, FIRING.id);

    expect(saved).toHaveLength(1);
    expect(saved[0]?.p_states).toEqual([
      expect.objectContaining({
        rule_id: "obs.node_silent",
        env: "prod",
        entity_id: "node-1",
        status: "ok",
        severity: null,
        consecutive_breaches: 0,
        notify_failed: false,
      }),
    ]);
    expect(saved[0]?.p_events).toEqual([
      expect.objectContaining({
        event_type: "resolved",
        severity: "crit",
        message: "Closed by hand: node-1 last reported 1440m ago",
      }),
    ]);
  });

  test("leaves an alert alone that closed in the meantime", async () => {
    const { client, saved } = clientWith({ ...FIRING, status: "ok" });
    await closeAlertState(client, FIRING.id);
    expect(saved).toEqual([]);
  });

  test("says when it couldn't be saved", async () => {
    const { client } = clientWith(FIRING, { message: "no connection" });
    expect(String(await closeAlertState(client, FIRING.id).catch((e) => e))).toContain("no connection");
  });
});
