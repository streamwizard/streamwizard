import { queryHostSnapshot } from "@repo/metrics";
import { notFound } from "next/navigation";
import { getIngestNodeAction } from "@/actions/nodes/ingest";
import { IngestHistoryCharts, readIngestHistory } from "@/components/ingest/ingest-history";
import { IngestNodeDetail } from "@/components/ingest/ingest-node-detail";
import { monitorWsUrl } from "@/lib/monitor/monitor-config";
import { PageCrumb } from "@/lib/nav/crumbs";
import { readActiveSignals } from "@/lib/nodes/active-signals";
import { mergeIngestNodes } from "@/lib/nodes/ingest-nodes";
import { getFleet } from "@/lib/nodes/node-fleet";
import { IngestLiveProvider } from "@/providers/ingest-live-context";

export const dynamic = "force-dynamic";

export default async function IngestNodePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { data: node } = await getIngestNodeAction(id);
  if (!node) notFound();

  // Each source fails on its own, so one broken query can't blank the page.
  const [history, fleet, snapshot, activeSignals] = await Promise.all([
    readIngestHistory(),
    getFleet("ingest").catch(() => []),
    queryHostSnapshot().catch(() => []),
    readActiveSignals(),
  ]);
  const now = mergeIngestNodes(fleet, snapshot).find((n) => n.id === node.id) ?? null;

  return (
    <IngestLiveProvider wsUrl={monitorWsUrl()}>
      <div className="space-y-6">
        <PageCrumb label={node.name} href={`/ingest/${id}`} />
        <IngestNodeDetail node={node} initialNow={now} initialSignals={activeSignals} />
        {/* The first series carry the id of the node, a refresh its name. */}
        <IngestHistoryCharts history={history} filterNodeIds={[node.id, node.name]} />
      </div>
    </IngestLiveProvider>
  );
}
