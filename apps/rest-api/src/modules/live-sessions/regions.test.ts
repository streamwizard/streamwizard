import { afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as nodeQueries from "@repo/supabase/queries/ingest/regions";
import type { LiveIngestNodeRow } from "@repo/supabase/queries/ingest/regions";

const ENDPOINTS = [{ host: "192.168.1.20", port: 7000 }];
const env = { LIVE_INGEST_ENDPOINTS: ENDPOINTS };
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env }));
const access = await import("./access");
const {
  boundNode,
  listLiveRegions,
  loadLiveNodes,
  phoneTarget,
  pickIngestNode,
  pickIngestTarget,
  regionsFromNodes,
  resetLiveRegionLimits,
} = await import("./regions");

const hasAccess = spyOn(access, "accountHasLiveAccess");
const listNodes = spyOn(nodeQueries, "listLiveIngestNodes");
const report = spyOn(sentry, "reportError").mockImplementation(() => {});

const EU = { id: "eu-west", label: "EU West", sort: 10, active: true };
const US = { id: "us-east", label: "US East", sort: 30, active: true };

function row(
  name: string,
  region: LiveIngestNodeRow["region"],
  extra: Partial<LiveIngestNodeRow> = {},
): LiveIngestNodeRow {
  return {
    id: `id-${name}`,
    name,
    status: "linked",
    ready_at: "2026-12-24T00:00:00Z",
    maintenance: false,
    public_hostname: `${name}.ingest.example.test`,
    public_ip: "203.0.113.1",
    live_port: 7000,
    plugin_host: null,
    plugin_port: null,
    region,
    ...extra,
  };
}
/** What the database query makes of these rows, the real filter and order included. */
const nodes = (...rows: LiveIngestNodeRow[]) => nodeQueries.liveNodesFromRows(rows);
const maintenance = { maintenance: true };

beforeEach(() => {
  resetLiveRegionLimits();
  env.LIVE_INGEST_ENDPOINTS = ENDPOINTS;
  hasAccess.mockReset().mockResolvedValue(true);
  listNodes.mockReset().mockResolvedValue([]);
  report.mockClear();
});
afterEach(() => void setSystemTime());

describe("listLiveRegions", () => {
  test("no live nodes: no regions and no default", async () => {
    expect(await listLiveRegions("user-1")).toEqual({ ok: true, list: { regions: [], default: null } });
  });

  test("regions come by sort, each with its first node by name to ping, and the first one is the default", async () => {
    const AP = { id: "ap-south", label: "AP South", sort: 20, active: true };
    listNodes.mockResolvedValue(
      nodes(
        row("us-2", US),
        row("eu-b", EU),
        row("eu-a", EU, { public_hostname: null, public_ip: "203.0.113.9", live_port: 7100 }),
        row("ap-1", AP),
      ),
    );
    expect(await listLiveRegions("user-1")).toEqual({
      ok: true,
      list: {
        regions: [
          { id: "eu-west", label: "EU West", ping: { host: "203.0.113.9", port: 7100 } },
          { id: "ap-south", label: "AP South", ping: { host: "ap-1.ingest.example.test", port: 7000 } },
          { id: "us-east", label: "US East", ping: { host: "us-2.ingest.example.test", port: 7000 } },
        ],
        default: "eu-west",
      },
    });
  });

  test("an account without access gets no address, and the nodes aren't read for it", async () => {
    hasAccess.mockResolvedValue(false);
    expect(await listLiveRegions("user-1")).toEqual({ ok: false, reason: "no_access" });
    expect(listNodes).not.toHaveBeenCalled();
  });

  test("30 a minute per user", async () => {
    setSystemTime(new Date("2026-12-24T10:00:00Z"));
    for (let i = 0; i < 30; i++) expect((await listLiveRegions("user-1")).ok).toBe(true);
    expect(await listLiveRegions("user-1")).toEqual({ ok: false, reason: "rate_limited", retryAfterSeconds: 60 });
    expect((await listLiveRegions("user-2")).ok).toBe(true);
    setSystemTime(new Date("2026-12-24T10:01:00Z"));
    expect((await listLiveRegions("user-1")).ok).toBe(true);
  });

  test("an access check or a node list that can't be read is a failure, not a refusal or an empty list", async () => {
    hasAccess.mockRejectedValue(new Error("plan read failed"));
    expect(await listLiveRegions("user-1")).toEqual({ ok: false, reason: "failed" });
    hasAccess.mockResolvedValue(true);
    listNodes.mockRejectedValue(new Error("node read failed"));
    expect(await listLiveRegions("user-1")).toEqual({ ok: false, reason: "failed" });
    expect(await loadLiveNodes()).toBeNull();
    // One report per failure, however often it is asked again.
    expect(report.mock.calls.map(([, action]) => action)).toEqual([
      "live-sessions.list-regions",
      "live-sessions.load-nodes",
    ]);
  });
});

test("regionsFromNodes: a region with every node in maintenance isn't offered, and such a node isn't pinged", () => {
  const list = regionsFromNodes(nodes(row("eu-1", EU, maintenance), row("us-1", US, maintenance), row("us-2", US)));
  expect(list).toEqual({
    regions: [{ id: "us-east", label: "US East", ping: { host: "us-2.ingest.example.test", port: 7000 } }],
    default: "us-east",
  });
});

describe("where a new session streams to", () => {
  const all = nodes(row("us-1", US), row("eu-3", EU), row("eu-1", EU), row("eu-2", EU));

  test("any node of the region asked for", () => {
    expect(pickIngestNode(all, "eu-west", () => 0)?.name).toBe("eu-1");
    expect(pickIngestNode(all, "eu-west", () => 0.999)?.name).toBe("eu-3");
    expect(pickIngestTarget(all, "us-east", () => 0.999)).toEqual({
      region: "us-east",
      ingest: [{ host: "us-1.ingest.example.test", port: 7000 }],
      node_id: "id-us-1",
    });
  });

  test("the first region when that one is unknown, has no node left, or none was asked for", () => {
    for (const region of ["mars-1", undefined]) expect(pickIngestNode(all, region, () => 0)?.name).toBe("eu-1");
    const usInMaintenance = nodes(row("eu-1", EU), row("us-1", US, maintenance));
    expect(pickIngestNode(usInMaintenance, "us-east")?.name).toBe("eu-1");
  });

  test("never a node in maintenance", () => {
    const some = nodes(row("eu-1", EU, maintenance), row("eu-2", EU));
    for (const random of [0, 0.5, 0.999]) expect(pickIngestNode(some, "eu-west", () => random)?.name).toBe("eu-2");
  });

  test("LIVE_INGEST_ENDPOINTS, without a region or a node, when no node takes new accounts", () => {
    const fallback = { region: null, ingest: ENDPOINTS, node_id: null };
    expect(pickIngestTarget([], "eu-west")).toEqual(fallback);
    expect(pickIngestTarget(nodes(row("eu-1", EU, maintenance)), undefined)).toEqual(fallback);
  });

  test("nowhere, when nothing is set up at all", () => {
    env.LIVE_INGEST_ENDPOINTS = [];
    expect(phoneTarget(null).ingest).toEqual([]);
  });
});

test("boundNode: the first of the other side's nodes that is live, also one in maintenance", () => {
  const all = nodes(row("eu-1", EU), row("eu-2", EU, maintenance), row("eu-3", EU, { status: "pending" }));
  expect(boundNode(all, ["id-eu-3", "id-gone", "id-eu-2", "id-eu-1"])?.name).toBe("eu-2");
  expect(boundNode(all, ["id-eu-3"])).toBeNull();
  expect(boundNode(all, [])).toBeNull();
});
