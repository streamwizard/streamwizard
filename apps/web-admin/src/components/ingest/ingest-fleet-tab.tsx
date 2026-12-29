import { queryHostSnapshot } from "@repo/metrics";
import type { NodeMetricPoint } from "@/components/shared/charts/node-metric-chart";
import { IngestHistoryCharts, readIngestHistory, type IngestHistory } from "@/components/ingest/ingest-history";
import { IngestFleetOverview, type IngestNodeFacts } from "@/components/ingest/ingest-node-table";
import { getRegisteredNodeIds, filterToRegistered, labelNodes } from "@/lib/nodes/registry-nodes";
import { getFleet, type FleetNode } from "@/lib/nodes/node-fleet";
import { readActiveSignals } from "@/lib/nodes/active-signals";
import { countReporting, mergeIngestNodes } from "@/lib/nodes/ingest-nodes";
import { listIngestNodesAction } from "@/actions/nodes/ingest";

export async function IngestFleetTab() {
  let fleet: FleetNode[] = [];
  try {
    fleet = await getFleet("ingest");
  } catch {
    // registry unreachable: the list renders its empty state
  }
  // Fail-soft per source so one broken query can't blank every panel.
  const [read, hostSnapshot, activeSignals, registeredIds, registry] = await Promise.all([
    readIngestHistory(),
    queryHostSnapshot().catch(() => []),
    readActiveSignals(),
    getRegisteredNodeIds("ingest_nodes").catch(() => null),
    listIngestNodesAction()
      .then((res) => res.data ?? [])
      .catch(() => []),
  ]);

  // Influx keeps points from deleted nodes until they age out of the range;
  // show only nodes that still exist in the registry, labeled by name.
  const nodeNames = new Map(fleet.map((n) => [n.id, n.name]));
  const show = (points: NodeMetricPoint[]) => labelNodes(filterToRegistered(points, registeredIds, (p) => p.nodeId), nodeNames);
  const history = Object.fromEntries(Object.entries(read).map(([key, points]) => [key, points && show(points)])) as IngestHistory;
  const { hostCpu } = history;

  // Only the registry columns the list shows cross to the browser.
  const facts: IngestNodeFacts[] = registry.map((n) => ({
    id: n.id,
    name: n.name,
    status: n.status,
    maintenance: n.maintenance,
    tailscale_ip: n.tailscale_ip,
    public_hostname: n.public_hostname,
    public_ip: n.public_ip,
    ingest_version: n.ingest_version,
  }));

  return (
    <>
      <IngestFleetOverview
        // Registry + health + latest resource snapshot, one row per node.
        initial={{ ingestNodes: mergeIngestNodes(fleet, hostSnapshot), activeSignals, incomplete: activeSignals === null || hostCpu === null }}
        initialReporting={hostCpu && countReporting(hostCpu, fleet)}
        initialRegistered={registeredIds?.size ?? null}
        facts={facts}
      />
      <IngestHistoryCharts history={history} />
    </>
  );
}
