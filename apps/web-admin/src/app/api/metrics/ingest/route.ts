import {
  queryHostCpu,
  queryHostMemUsed,
  queryHostRxBandwidth,
  queryHostTxBandwidth,
  queryHostDiskUsed,
  queryHostCpuSteal,
  queryHostLoadAvg,
  queryHostTailscaleRx,
  queryHostTailscaleTx,
  queryHostSnapshot,
} from "@repo/metrics";
import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/auth/admin-session";
import { getRegisteredNodeIds, filterToRegistered, labelNodes } from "@/lib/nodes/registry-nodes";
import { getFleet } from "@/lib/nodes/node-fleet";
import { readActiveSignals } from "@/lib/nodes/active-signals";
import { mergeIngestNodes } from "@/lib/nodes/ingest-nodes";
import { softReader } from "@/lib/soft-reader";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { session } = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const fluxRange = searchParams.get("range") ?? "24h";
  const window = searchParams.get("window") ?? "1h";

  // Each source fails on its own: a slow or broken query (e.g. the active-signals
  // pivot) empties its own panel, and the page says it isn't up to date.
  const { soft, failed } = softReader("ingest metrics");
  const [hostCpu, hostMem, hostRx, hostTx, hostDisk, hostSteal, hostLoad, hostTsRx, hostTsTx, hostSnapshot, activeSignals, registeredIds, fleet] =
    await Promise.all([
      // Null, not []: the page counts the reporting nodes in it.
      soft("cpu", () => queryHostCpu(fluxRange, window), null),
      soft("memory", () => queryHostMemUsed(fluxRange, window), []),
      soft("traffic in", () => queryHostRxBandwidth(fluxRange, window), []),
      soft("traffic out", () => queryHostTxBandwidth(fluxRange, window), []),
      soft("disk", () => queryHostDiskUsed(fluxRange, window), []),
      soft("cpu steal", () => queryHostCpuSteal(fluxRange, window), []),
      soft("load", () => queryHostLoadAvg(fluxRange, window), []),
      soft("tailscale in", () => queryHostTailscaleRx(fluxRange, window), []),
      soft("tailscale out", () => queryHostTailscaleTx(fluxRange, window), []),
      soft("latest readings", () => queryHostSnapshot(), []),
      readActiveSignals(),
      getRegisteredNodeIds("ingest_nodes"),
      soft("node health", () => getFleet("ingest"), []),
    ]);

  const nodeNames = new Map(fleet.map((n) => [n.id, n.name]));
  const show = <T extends { nodeId: string }>(points: T[]) =>
    labelNodes(filterToRegistered(points, registeredIds, (p) => p.nodeId), nodeNames);
  return NextResponse.json({
    hostCpu: hostCpu && show(hostCpu),
    hostMem: show(hostMem),
    hostRx: show(hostRx),
    hostTx: show(hostTx),
    hostDisk: show(hostDisk),
    hostSteal: show(hostSteal),
    hostLoad: show(hostLoad),
    hostTsRx: show(hostTsRx),
    hostTsTx: show(hostTsTx),
    ingestNodes: mergeIngestNodes(fleet, hostSnapshot),
    activeSignals,
    fleet,
    incomplete: failed.length > 0 || activeSignals === null,
  });
}
