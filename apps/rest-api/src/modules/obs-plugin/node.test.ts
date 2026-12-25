import { beforeEach, describe, expect, it } from "bun:test";
import type { LiveIngestNodeRow } from "@repo/supabase/queries/ingest/regions";
import {
  answer,
  create,
  db,
  INSTANCE_A2,
  NOT_FOUND,
  open,
  PLUGIN_ENDPOINTS,
  renew,
  reports,
  resetPluginApi,
  USER_A,
  USER_B,
} from "./plugin-api.fixture";

const EU = { id: "eu-west", label: "EU West", sort: 10, active: true };
const US = { id: "us-east", label: "US East", sort: 20, active: true };
const NODE_A = "aaaaaaaa-0000-4000-8000-0000000000d1";
const NODE_B = "bbbbbbbb-0000-4000-8000-0000000000d2";

function node(
  id: string,
  name: string,
  region: LiveIngestNodeRow["region"],
  extra: Partial<LiveIngestNodeRow> = {},
): LiveIngestNodeRow {
  return {
    id,
    name,
    status: "linked",
    ready_at: "2026-11-26T10:00:00Z",
    maintenance: false,
    public_hostname: `${name}.ingest.example.test`,
    public_ip: null,
    live_port: 7000,
    plugin_host: `${name}.plugin.example.test`,
    plugin_port: 7001,
    region,
    ...extra,
  };
}
const NO_PLUGINS = { plugin_host: null, plugin_port: null };
const address = (name: string) => [{ host: `${name}.plugin.example.test`, port: 7001 }];
const nodeOf = (sessionId: string) => db.sessions.get(sessionId)!.node_id;

beforeEach(resetPluginApi);

describe("a new session", () => {
  it("follows the account's phone to its node", async () => {
    db.nodes = [node(NODE_A, "eu-1", EU), node(NODE_B, "us-1", US)];
    db.phoneNodeIds.set(USER_A, [NODE_B]);
    const session = await open();
    expect(session.ingest).toEqual(address("us-1"));
    expect(nodeOf(session.session_id)).toBe(NODE_B);
  });

  it("without a phone: a node in the first region. Another account's phone doesn't count", async () => {
    db.nodes = [node(NODE_B, "us-1", US), node(NODE_A, "eu-1", EU)];
    db.phoneNodeIds.set(USER_B, [NODE_B]);
    const session = await open();
    expect(session.ingest).toEqual(address("eu-1"));
    expect(nodeOf(session.session_id)).toBe(NODE_A);
  });

  it.each([
    ["takes no plugins", NO_PLUGINS],
    ["isn't linked", { status: "pending" }],
    ["isn't ready yet", { ready_at: null }],
    ["has a plugin address the plugin refuses", { plugin_host: "us-1 .plugin.example.test" }],
  ])("never goes to a node that %s, also when the phone is there", async (_why, extra) => {
    db.nodes = [node(NODE_A, "eu-1", EU), node(NODE_B, "us-1", US, extra)];
    db.phoneNodeIds.set(USER_A, [NODE_B]);
    const session = await open();
    expect(session.ingest).toEqual(address("eu-1"));
    expect(nodeOf(session.session_id)).toBe(NODE_A);
  });

  it("goes to LIVE_PLUGIN_INGEST_ENDPOINTS, bound to no node, when no node takes plugins", async () => {
    db.nodes = [node(NODE_A, "eu-1", EU, NO_PLUGINS)];
    db.phoneNodeIds.set(USER_A, [NODE_A]);
    const session = await open();
    expect(session.ingest).toEqual(PLUGIN_ENDPOINTS);
    expect(nodeOf(session.session_id)).toBeNull();
  });

  it("goes to a node in maintenance only behind its phone, and can stay there", async () => {
    db.nodes = [node(NODE_A, "eu-1", EU, { maintenance: true }), node(NODE_B, "eu-2", EU)];
    expect(nodeOf((await open()).session_id)).toBe(NODE_B);
    db.phoneNodeIds.set(USER_A, [NODE_A]);
    const following = await open(INSTANCE_A2);
    expect(nodeOf(following.session_id)).toBe(NODE_A);
    expect((await renew(following.session_id, INSTANCE_A2)).status).toBe(200);
  });

  it("isn't stored when the nodes or the phone's sessions can't be read", async () => {
    db.nodes = [node(NODE_A, "eu-1", EU)];
    for (const what of ["nodes", "phone"] as const) {
      db.failing = new Set([what]);
      expect((await create()).status).toBe(500);
    }
    expect(db.sessions.size).toBe(0);
  });
});

describe("a renewal", () => {
  /** The refused session keeps running until it expires. */
  const expectRefused = async (sessionId: string) => {
    const before = { ...db.sessions.get(sessionId)! };
    expect(await answer(renew(sessionId))).toEqual(NOT_FOUND);
    expect(db.sessions.get(sessionId)).toEqual(before);
  };

  it("works while the session's node takes plugins", async () => {
    db.nodes = [node(NODE_A, "eu-1", EU)];
    expect((await renew((await open()).session_id)).status).toBe(200);
  });

  it("is refused when the session's node takes no plugins anymore", async () => {
    db.nodes = [node(NODE_A, "eu-1", EU), node(NODE_B, "us-1", US)];
    db.phoneNodeIds.set(USER_A, [NODE_B]);
    const { session_id } = await open();
    db.nodes = [node(NODE_A, "eu-1", EU), node(NODE_B, "us-1", US, NO_PLUGINS)];
    await expectRefused(session_id);
  });

  it("is refused while the phone is on another node that takes plugins", async () => {
    db.nodes = [node(NODE_A, "eu-1", EU), node(NODE_B, "us-1", US)];
    const { session_id } = await open();
    expect(nodeOf(session_id)).toBe(NODE_A);
    db.phoneNodeIds.set(USER_A, [NODE_B]);
    await expectRefused(session_id);
    db.phoneNodeIds.set(USER_A, [NODE_A]);
    expect((await renew(session_id)).status).toBe(200);
  });

  it("without a node, is refused as soon as a node outside maintenance takes plugins", async () => {
    const { session_id } = await open();
    for (const extra of [NO_PLUGINS, { maintenance: true }]) {
      db.nodes = [node(NODE_A, "eu-1", EU, extra)];
      expect((await renew(session_id)).status).toBe(200);
    }
    db.nodes = [node(NODE_A, "eu-1", EU)];
    await expectRefused(session_id);
  });

  it("works when the nodes or sessions can't be read: the session stays where it is", async () => {
    const { session_id } = await open();
    db.nodes = [node(NODE_A, "eu-1", EU)];
    for (const what of ["nodes", "phone", "session"] as const) {
      db.failing = new Set([what]);
      expect((await renew(session_id)).status).toBe(200);
    }
    expect(reports.map((r) => r.context)).toEqual([
      "live-sessions.load-nodes",
      "plugin-sessions.check-node",
      "plugin-sessions.check-node",
    ]);
  });
});
