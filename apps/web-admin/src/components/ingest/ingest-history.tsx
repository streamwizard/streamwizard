import {
  queryHostCpu,
  queryHostCpuSteal,
  queryHostDiskUsed,
  queryHostLoadAvg,
  queryHostMemUsed,
  queryHostRxBandwidth,
  queryHostTailscaleRx,
  queryHostTailscaleTx,
  queryHostTxBandwidth,
} from "@repo/metrics";
import { Cpu, Network } from "lucide-react";
import { CollapsibleCharts } from "@/components/shared/charts/collapsible-charts";
import { NodeMetricChart, type NodeMetricFormat, type NodeMetricPoint } from "@/components/shared/charts/node-metric-chart";
import { SectionHeading } from "@/components/shared/page/section-heading";
import { ChartGrid } from "@/components/shared/stat-grid";

// The history of the ingest boxes: all of them on the Fleet tab, one of them on
// its own page. The charts refresh from the API route, by the same keys.

const API_PATH = "/api/metrics/ingest";

const QUERIES = {
  hostCpu: queryHostCpu,
  hostSteal: queryHostCpuSteal,
  hostMem: queryHostMemUsed,
  hostDisk: queryHostDiskUsed,
  hostLoad: queryHostLoadAvg,
  hostRx: queryHostRxBandwidth,
  hostTx: queryHostTxBandwidth,
  hostTsRx: queryHostTailscaleRx,
  hostTsTx: queryHostTailscaleTx,
};

/** Null for a series that couldn't be read. */
export type IngestHistory = Record<keyof typeof QUERIES, NodeMetricPoint[] | null>;

/** The last 24 hours of every series, each failing on its own. */
export async function readIngestHistory(): Promise<IngestHistory> {
  const read = await Promise.all(
    Object.entries(QUERIES).map(async ([key, query]) => [key, await query("24h", "1h").catch(() => null)] as const),
  );
  return Object.fromEntries(read) as IngestHistory;
}

interface Chart {
  title: string;
  dataKey: keyof IngestHistory;
  format?: NodeMetricFormat;
}

const RESOURCES: Chart[] = [
  { title: "CPU %", dataKey: "hostCpu", format: "percent" },
  { title: "CPU steal %", dataKey: "hostSteal", format: "percent" },
  { title: "RAM used (MB)", dataKey: "hostMem" },
  { title: "Disk used %", dataKey: "hostDisk", format: "percent" },
  { title: "Load avg (1m)", dataKey: "hostLoad" },
];
const BANDWIDTH: Chart[] = [
  { title: "Incoming", dataKey: "hostRx", format: "bytesPerSec" },
  { title: "Outgoing", dataKey: "hostTx", format: "bytesPerSec" },
  { title: "Tailscale in", dataKey: "hostTsRx", format: "bytesPerSec" },
  { title: "Tailscale out", dataKey: "hostTsTx", format: "bytesPerSec" },
];

interface IngestHistoryChartsProps {
  /** Labelled with the names of the nodes, like the API route does. */
  history: IngestHistory;
  /** Show only these series, by the name of the node or its id. */
  filterNodeIds?: string[];
}

export function IngestHistoryCharts({ history, filterNodeIds }: IngestHistoryChartsProps) {
  const chart = ({ dataKey, ...rest }: Chart) => (
    <NodeMetricChart key={dataKey} {...rest} dataKey={dataKey} initialData={history[dataKey] ?? []} apiPath={API_PATH} filterNodeIds={filterNodeIds} />
  );
  return (
    <CollapsibleCharts>
      <section className="space-y-3">
        <SectionHeading icon={Cpu}>Host resources</SectionHeading>
        <ChartGrid>{RESOURCES.map(chart)}</ChartGrid>
      </section>
      <section className="space-y-3">
        <SectionHeading icon={Network}>Bandwidth</SectionHeading>
        <ChartGrid>{BANDWIDTH.map(chart)}</ChartGrid>
      </section>
    </CollapsibleCharts>
  );
}
