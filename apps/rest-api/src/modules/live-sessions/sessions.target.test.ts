import { beforeEach, describe, expect, test } from "bun:test";
import type { LiveIngestNodeRow } from "@repo/supabase/queries/ingest/regions";
import {
  answerOf,
  create,
  created,
  db,
  ENDPOINTS,
  env,
  KEY_A1,
  queriesOf,
  resetLimits,
  resetLive,
  USER_A,
  USER_B,
} from "./live.fixture";

// Which ingest node a new session streams to. The rules for the list of
// regions are in regions.test.ts.

beforeEach(resetLive);

const EU = { id: "eu-west", label: "EU West", sort: 10, active: true };
const US = { id: "us-east", label: "US East", sort: 20, active: true };
function node(name: string, region: LiveIngestNodeRow["region"], extra: Partial<LiveIngestNodeRow> = {}) {
  return {
    id: `id-${name}`,
    name,
    status: "linked",
    ready_at: "2026-11-01T00:00:00Z",
    maintenance: false,
    public_hostname: `${name}.ingest.example.test`,
    public_ip: null,
    live_port: 7000,
    plugin_host: null,
    plugin_port: null,
    region,
    ...extra,
  };
}

describe("where a new session streams to", () => {
  /** The node of a new session, after checking that the phone was sent to that same one. */
  const nodeIn = async (region?: string) => {
    resetLimits();
    const session = await created({ stream_key_id: KEY_A1, region });
    const { node_id } = db.sessions.get(session.session_id)!;
    const row = db.nodes.find(({ id }) => id === node_id);
    expect(session.ingest).toEqual(row ? [{ host: row.public_hostname!, port: 7000 }] : ENDPOINTS);
    expect(session.region).toBe(row?.region?.id ?? null);
    return node_id;
  };

  beforeEach(() => {
    db.nodes = [node("eu-1", EU), node("eu-2", EU), node("us-1", US)];
  });

  test("a node in the region asked for", async () => {
    expect(await nodeIn("us-east")).toBe("id-us-1");
    for (let i = 0; i < 8; i++) expect(["id-eu-1", "id-eu-2"]).toContain((await nodeIn("eu-west"))!);
  });

  test("the first region when that one is unknown or none was asked for", async () => {
    for (const region of ["mars-1", undefined]) expect(["id-eu-1", "id-eu-2"]).toContain((await nodeIn(region))!);
  });

  test("never a node that isn't linked, isn't ready or is in maintenance", async () => {
    db.nodes = [
      node("pending", EU, { status: "pending" }),
      node("not-ready", EU, { ready_at: null }),
      node("maintenance", EU, { maintenance: true }),
      node("eu-1", EU),
    ];
    for (let i = 0; i < 8; i++) expect(await nodeIn("eu-west")).toBe("id-eu-1");
  });

  test("LIVE_INGEST_ENDPOINTS as long as there is no node, and a 503 without either", async () => {
    db.nodes = [node("not-ready", EU, { ready_at: null })];
    expect(await nodeIn("eu-west")).toBeNull();
    expect(queriesOf("listOpenPluginSessionNodeIds")).toBe(0);

    env.LIVE_INGEST_ENDPOINTS = [];
    db.queries = [];
    expect(await answerOf(await create())).toEqual([503, { error: "Live streaming is not available right now" }]);
    expect(db.queries).toEqual(["listLiveIngestNodes"]);

    db.nodes = [node("eu-1", EU)];
    expect(await nodeIn()).toBe("id-eu-1");
  });

  test("the node of the account's OBS plugin, whatever region was asked for", async () => {
    db.pluginNodes.set(USER_A, ["id-us-1"]);
    expect(await nodeIn("eu-west")).toBe("id-us-1");
  });

  test("the plugin's newest node that is still live, also one in maintenance", async () => {
    db.nodes = [node("eu-1", EU), node("maintenance", EU, { maintenance: true }), node("us-1", US)];
    db.pluginNodes.set(USER_A, ["id-gone", "id-maintenance", "id-eu-1"]);
    expect(await nodeIn("us-east")).toBe("id-maintenance");
  });

  test("the region asked for when the plugin's node is gone, or the plugin is someone else's", async () => {
    db.pluginNodes.set(USER_A, ["id-gone"]);
    db.pluginNodes.set(USER_B, ["id-eu-1"]);
    expect(await nodeIn("us-east")).toBe("id-us-1");
  });

  test("a 500 when the plugin's node can't be read, so the two don't end up apart", async () => {
    db.failing.add("listOpenPluginSessionNodeIds");
    expect((await create()).status).toBe(500);
    expect(queriesOf("listActiveIngestKeysForUser")).toBe(0);
  });
});
