import { describe, expect, test } from "bun:test";
import { createAnsweringClient } from "../../lib/test-client";
import { type LiveIngestNodeRow, listLiveIngestNodes, liveNodesFromRows } from "./regions";

const row = (extra: Partial<LiveIngestNodeRow> = {}): LiveIngestNodeRow => ({
  id: "aaaaaaaa-0000-4000-8000-0000000000d1",
  name: "eu-1",
  status: "linked",
  ready_at: "2026-12-01T00:00:00Z",
  maintenance: false,
  public_hostname: "eu-1.ingest.example.test",
  public_ip: null,
  live_port: 7000,
  plugin_host: null,
  plugin_port: null,
  region: { id: "eu-west", label: "EU West", sort: 10, active: true },
  ...extra,
});

describe("liveNodesFromRows", () => {
  test("a linked, ready node with a host, a port and an active region", () => {
    expect(liveNodesFromRows([row()])).toEqual([
      {
        id: "aaaaaaaa-0000-4000-8000-0000000000d1",
        name: "eu-1",
        host: "eu-1.ingest.example.test",
        live_port: 7000,
        region: { id: "eu-west", label: "EU West", sort: 10 },
        maintenance: false,
        plugin: null,
      },
    ]);
    expect(liveNodesFromRows([row({ public_hostname: null, public_ip: "203.0.113.7" })])[0]!.host).toBe("203.0.113.7");
  });

  test.each<[string, Partial<LiveIngestNodeRow>]>([
    ["whose ingest hasn't run yet", { ready_at: null }],
    ["that isn't linked", { status: "disabled" }],
    ["without a host", { public_hostname: null }],
    ["without a live port", { live_port: null }],
    ["without a region", { region: null }],
    ["in a region that is off", { region: { ...row().region!, active: false } }],
  ])("leaves out a node %s", (_what, extra) => {
    expect(liveNodesFromRows([row(extra)])).toEqual([]);
  });

  test("the plugin address is set only when both plugin_host and plugin_port are", () => {
    const plugin = (extra: Partial<LiveIngestNodeRow>) => liveNodesFromRows([row(extra)])[0]!.plugin;
    const address = { host: "eu-1.plugin.example.test", port: 7001 };
    expect(plugin({ plugin_host: address.host, plugin_port: address.port })).toEqual(address);
    expect(plugin({ plugin_host: address.host, plugin_port: null })).toBeNull();
    expect(plugin({ plugin_host: null, plugin_port: address.port })).toBeNull();
  });

  test("a node in maintenance stays in the list, flagged, so open sessions can follow it", () => {
    expect(liveNodesFromRows([row({ maintenance: true })])[0]!.maintenance).toBe(true);
  });

  test("ordered by region sort, region id, then node name", () => {
    const at = (name: string, id: string, sort: number) => row({ name, region: { id, label: id, sort, active: true } });
    const nodes = liveNodesFromRows([at("d", "us", 20), at("c", "eu-west", 10), at("b", "eu-west", 10), at("a", "eu-north", 10)]);
    expect(nodes.map((node) => node.name)).toEqual(["a", "b", "c", "d"]);
  });
});

test("listLiveIngestNodes asks for linked nodes that are ready and have a live port", async () => {
  const { client, requests } = createAnsweringClient([{ data: [row()] }]);
  expect(await listLiveIngestNodes(client)).toHaveLength(1);
  expect(requests[0]!.params).toMatchObject({ status: "eq.linked", ready_at: "not.is.null", live_port: "not.is.null" });
});
