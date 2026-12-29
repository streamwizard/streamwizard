"use client";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@repo/ui";
import type { IngestNode as RegisteredIngestNode } from "@repo/supabase/queries/ingest/nodes";
import { ActiveSignalsTable } from "@/components/ingest/active-signals-table";
import type { IngestFleetData } from "@/components/ingest/ingest-node-table";
import { LiveIndicator } from "@/components/shared/live-indicator";
import { FleetHealth, FleetState, RelativeTime, healthCheckText } from "@/components/shared/nodes/fleet-cells";
import { Fact, UsageBar, share } from "@/components/shared/nodes/node-facts";
import { PageHeader } from "@/components/shared/page/page-header";
import { usePoll } from "@/hooks/use-poll";
import { formatMb } from "@/lib/format";
import type { LocatedIngestSignal } from "@/lib/nodes/active-signals";
import type { IngestNode } from "@/lib/nodes/ingest-nodes";
import { formatBandwidth } from "@/lib/utils";
import { useBandwidthUnit } from "@/providers/bandwidth-unit-context";
import { useIngestLive } from "@/providers/ingest-live-context";

const NOT_LINKED = "Not linked yet";

/** CPU, memory and disk as bars, traffic as numbers. `node` is null when its health couldn't be read. */
function HostNow({ nodeId, node }: { nodeId: string; node: IngestNode | null }) {
  const { unit } = useBandwidthUnit();
  // The socket's reading is a second old, the polled one up to a refresh interval.
  const live = useIngestLive().nodes.find((n) => n.nodeId === nodeId);
  const received = live?.rxBps ?? node?.rxBytesPerSec ?? null;
  const sent = live?.txBps ?? node?.txBytesPerSec ?? null;
  const measured = node !== null && node.cpuPct !== null;

  return (
    <div className="space-y-4">
      {measured ? (
        <div className="space-y-3">
          <UsageBar label="CPU" value={`${(node.cpuPct ?? 0).toFixed(1)}%`} pct={node.cpuPct ?? 0} />
          <UsageBar
            label="RAM"
            value={`${formatMb(Math.round(node.ramUsedMb ?? 0))} / ${formatMb(node.ramTotalMb)}`}
            pct={share(node.ramUsedMb ?? 0, node.ramTotalMb ?? 0)}
          />
          {node.diskUsedPct !== null && <UsageBar label="Disk" value={`${node.diskUsedPct.toFixed(0)}%`} pct={node.diskUsedPct} />}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {node ? "No CPU, RAM or disk readings from this node in the last 10 minutes." : "Couldn't load this node's readings. The next refresh tries again."}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm tabular-nums sm:grid-cols-4">
        <Fact label="Incoming">{received === null ? "—" : formatBandwidth(received, unit)}</Fact>
        <Fact label="Outgoing">{sent === null ? "—" : formatBandwidth(sent, unit)}</Fact>
        <Fact label="Load avg (1m)">{node?.loadAvg1?.toFixed(2) ?? "—"}</Fact>
        <Fact label="Last seen">
          <RelativeTime iso={node?.lastMetricAt} />
        </Fact>
      </dl>
    </div>
  );
}

interface IngestNodeDetailProps {
  node: RegisteredIngestNode;
  /** Its health and latest readings, null when they couldn't be read. */
  initialNow: IngestNode | null;
  initialSignals: LocatedIngestSignal[] | null;
}

export function IngestNodeDetail({ node, initialNow, initialSignals }: IngestNodeDetailProps) {
  const { data } = usePoll<Partial<IngestFleetData>>("/api/metrics/ingest", {
    fallbackData: { incomplete: initialNow === null || initialSignals === null },
  });
  const now = data?.ingestNodes ? (data.ingestNodes.find((n) => n.id === node.id) ?? null) : initialNow;

  return (
    <div className="space-y-6">
      <PageHeader title={node.name} description={`${node.public_hostname ?? node.public_ip ?? "No public address"} · Tailscale ${node.tailscale_ip ?? "—"}`}>
        <LiveIndicator />
      </PageHeader>

      <Card>
        <CardHeader>
          <CardTitle>Right now</CardTitle>
          <CardDescription>The node&apos;s health check and its latest readings.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <FleetHealth node={now} />
            {/* FleetHealth has its own line for this in a wide list only. */}
            <span className="text-xs text-muted-foreground">{healthCheckText(now)}</span>
            <FleetState status={now?.status ?? node.status} maintenance={now?.maintenance ?? node.maintenance} ready={now?.ready} />
          </div>
          <HostNow nodeId={node.id} node={now} />
        </CardContent>
      </Card>

      <ActiveSignalsTable initialData={initialSignals} nodeNames={{ [node.id]: node.name }} onlyNodeId={node.id} />

      <Card>
        <CardHeader>
          <CardTitle>Node</CardTitle>
          <CardDescription>What you set, plus the hardware the node reported when it linked.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-4">
            <Fact label="Max sessions">{node.max_concurrent_sessions ?? "Unlimited"}</Fact>
            <Fact label="Hostname">{node.hostname ?? NOT_LINKED}</Fact>
            <Fact label="CPU cores">{node.cpu_cores ?? NOT_LINKED}</Fact>
            <Fact label="RAM total">{formatMb(node.ram_total_mb, NOT_LINKED)}</Fact>
            <Fact label="Storage total">{formatMb(node.storage_total_mb, NOT_LINKED)}</Fact>
            <Fact label="Public IP">{node.public_ip ?? NOT_LINKED}</Fact>
            <Fact label="LAN IP">{node.lan_ip ?? NOT_LINKED}</Fact>
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}
