import { afterAll, beforeEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const NOW = Date.parse("2026-08-16T12:00:00Z");
const NEW = "ingest-uuid-new";
const OLD = "ingest-uuid-old";
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

const row = (id: string, ip: string | null, over: Record<string, unknown> = {}) => ({
  id,
  name: id,
  status: "linked",
  maintenance: false,
  created_at: "2026-08-01T00:00:00Z",
  tailscale_ip: ip,
  ready_at: "2026-08-01T00:00:00Z",
  ...over,
});
let rows: ReturnType<typeof row>[] = [];
spyOn(await import("@repo/supabase/queries/ingest/nodes"), "listIngestNodeRegistryRows").mockImplementation(async () => ({ data: rows, error: null }) as never);
const metrics = await import("@repo/metrics");
const lastWrites = spyOn(metrics, "queryLastWriteByTag");
const reporters = spyOn(metrics, "queryNodesReportingHealth");
const health = await import("@/lib/nodes/node-health");
const probe = spyOn(health, "fetchNodeHealth");

const { getFleet } = await import("./node-fleet");
const { countReporting } = await import("./ingest-nodes");
const { FleetHealth, FleetState } = await import("@/components/shared/nodes/fleet-cells");

afterAll(() => {
  setSystemTime();
  mock.restore();
});
beforeEach(() => {
  setSystemTime(NOW);
  rows = [row(NEW, "100.64.0.20"), row(OLD, "100.64.0.21")];
  lastWrites.mockResolvedValue([{ tagValue: NEW, lastSeen: ago(12) }, { tagValue: OLD, lastSeen: ago(3) }]);
  reporters.mockResolvedValue([NEW]);
  probe.mockReset();
  // Only the old ingest answers on the port.
  probe.mockImplementation(async (url) => {
    if (!url.includes("100.64.0.21")) throw new Error("connect ECONNREFUSED");
    return Response.json({ ok: true });
  });
});
const fleetById = async () => Object.fromEntries((await getFleet("ingest")).map((n) => [n.id, n]));

test("an ingest node that reports its health is up without being asked, an old one is asked", async () => {
  expect(await fleetById()).toMatchObject({ [NEW]: { health: "healthy" }, [OLD]: { health: "healthy", healthDetail: "HTTP 200" } });
  expect(probe.mock.calls.map(([url]) => url)).toEqual(["http://100.64.0.21:8090/health"]);
});

test("an ingest node whose reports stopped is unreachable", async () => {
  lastWrites.mockResolvedValue([{ tagValue: NEW, lastSeen: ago(46) }]);
  expect((await fleetById())[NEW]).toMatchObject({ health: "unreachable", healthDetail: "Stopped reporting its health" });
  expect(probe).toHaveBeenCalledTimes(1);
});

test("without InfluxDB a node that doesn't answer is unknown, not down", async () => {
  reporters.mockRejectedValue(new Error("influx down"));
  const fleet = await fleetById();
  expect(fleet).toMatchObject({ [NEW]: { health: "unknown" }, [OLD]: { health: "healthy" } });
  const cell = renderToStaticMarkup(<FleetHealth node={fleet[NEW]!} />);
  expect(cell).toContain("Unknown");
  expect(cell).toContain("read its last report");
});

test("says whether the ingest of a node has run", async () => {
  rows = [row(NEW, null), row(OLD, null, { ready_at: null }), row("no-column", null, { ready_at: undefined }), row("pending", null, { status: "pending", ready_at: null })];
  const fleet = await getFleet("ingest");
  expect(fleet.map((n) => n.ready)).toEqual([true, false, null, false]);
  const badges = fleet.map((n) => renderToStaticMarkup(<FleetState status={n.status} maintenance={n.maintenance} ready={n.ready} />).replace(/<[^>]*>/g, " ").trim());
  expect(badges).toEqual(["ready", "not ready", "", "pending"]);
});

test("counts the nodes that write no CPU as reporting too", () => {
  const fleet = [{ id: NEW, lastMetricAt: ago(12) }, { id: OLD, lastMetricAt: ago(3) }, { id: "silent", lastMetricAt: null }];
  expect(countReporting([{ nodeId: OLD }, { nodeId: OLD }], fleet)).toBe(2);
  expect(countReporting([], [])).toBe(0);
});
