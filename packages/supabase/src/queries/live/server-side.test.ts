import { describe, expect, it } from "bun:test";
import { createAnsweringClient } from "../../lib/test-client";
import { getLiveServerSideRows, listSceneSwitchEvents, type LiveSessionSummary } from "./server-side";

const USER = "11111111-1111-4111-8111-111111111111";
const FROM = new Date("2026-12-18T10:00:00Z");
const TO = new Date("2026-12-18T12:00:00Z");

const session = (id: string, times: Partial<LiveSessionSummary>): LiveSessionSummary => ({
  id,
  wire_id: "9f3c2a71e04b5d18",
  key_id: "key-1",
  node_id: null,
  created_at: "2026-12-18T08:00:00Z",
  expires_at: "2026-12-19T08:00:00Z",
  ended_at: null,
  revoked_at: null,
  latency_ms: 2000,
  ...times,
});

describe("getLiveServerSideRows", () => {
  it("keeps the sessions that were still open in the range", async () => {
    const { client } = createAnsweringClient([
      {
        data: [
          session("ended before", { ended_at: "2026-12-18T09:59:59Z" }),
          session("revoked before", { revoked_at: "2026-12-18T09:00:00Z" }),
          session("ended in it", { ended_at: "2026-12-18T10:30:00Z" }),
          session("still open", {}),
        ],
      },
      { data: [] },
      { data: [{ id: "key-1", label: "Phone" }] },
    ]);
    const rows = await getLiveServerSideRows(client, USER, FROM, TO);
    expect(rows.liveSessions.map((row) => row.id)).toEqual(["ended in it", "still open"]);
    expect(rows.keyLabels).toEqual({ "key-1": "Phone" });
  });

  it("asks for this user's rows in the range only, and for no secret, key or address", async () => {
    const { client, requests } = createAnsweringClient([{ data: [] }, { data: [] }, { data: [] }]);
    await getLiveServerSideRows(client, USER, FROM, TO);
    expect(requests.map(({ path, params }) => [path, params.user_id])).toEqual([
      ["live_sessions", `eq.${USER}`],
      ["ingest_sessions", `eq.${USER}`],
      ["ingest_stream_keys", `eq.${USER}`],
    ]);
    expect(requests[0]!.params).toMatchObject({ created_at: `lte.${TO.toISOString()}`, expires_at: `gte.${FROM.toISOString()}` });
    expect(requests[1]!.params).toMatchObject({ started_at: `lte.${TO.toISOString()}`, or: `(ended_at.is.null,ended_at.gte.${FROM.toISOString()})` });
    for (const { params } of requests) expect(params.select).not.toMatch(/secret|stream_key|_ip/);
  });
});

describe("listSceneSwitchEvents", () => {
  it("reads one channel's scene switches in the range", async () => {
    const { client, requests } = createAnsweringClient([{ data: [] }]);
    await listSceneSwitchEvents(client, "1001", FROM, TO);
    expect(requests[0]!.params).toMatchObject({ broadcaster_id: "eq.1001", event_type: "eq.obs.scene_switch" });
  });
});
