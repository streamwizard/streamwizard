import { describe, expect, test } from "bun:test";
import { type LiveIngestNodeRow, liveNodesFromRows } from "./regions";

const row = (extra: Partial<LiveIngestNodeRow>): LiveIngestNodeRow => ({
  id: "aaaaaaaa-0000-4000-8000-0000000000d1",
  name: "eu-1",
  status: "linked",
  maintenance: false,
  public_hostname: "eu-1.ingest.example.test",
  public_ip: null,
  live_port: 7000,
  plugin_host: null,
  plugin_port: null,
  region: { id: "eu-west", label: "EU West", sort: 10, active: true },
  ...extra,
});

describe("liveNodesFromRows plugin address (SWIRL-418)", () => {
  test("set only when both plugin_host and plugin_port are", () => {
    const plugin = (extra: Partial<LiveIngestNodeRow>) => liveNodesFromRows([row(extra)])[0]!.plugin;
    expect(plugin({ plugin_host: "eu-1.plugin.example.test", plugin_port: 7001 })).toEqual({ host: "eu-1.plugin.example.test", port: 7001 });
    expect(plugin({ plugin_host: "eu-1.plugin.example.test", plugin_port: null })).toBeNull();
    expect(plugin({ plugin_host: null, plugin_port: 7001 })).toBeNull();
    expect(liveNodesFromRows([row({})])[0]!.id).toBe("aaaaaaaa-0000-4000-8000-0000000000d1");
  });
});

describe("liveNodesFromRows maintenance (SWIRL-418)", () => {
  test("a node in maintenance stays in the list, flagged, so open sessions can follow it", () => {
    expect(liveNodesFromRows([row({ maintenance: true })])[0]!.maintenance).toBe(true);
    expect(liveNodesFromRows([row({})])[0]!.maintenance).toBe(false);
  });
});
