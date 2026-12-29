import { notFound } from "next/navigation";
import { getNodeAction, getInstanceAction } from "@/actions/nodes/obs";
import { getAutoSwitcherConfigForUser, getStreamKeysForUser } from "@/actions/nodes/auto-switcher";
import { InstanceActions, InstanceDetailClient } from "@/components/obs/instance-detail-client";
import { InstanceSwitcherTab } from "@/components/obs/instance-switcher-tab";
import { InstanceStreamQualityLive } from "@/components/obs/instance-stream-quality-live";
import { getStreamQualitySeries } from "@/lib/nodes/stream-quality-series";
import { NodeMetricChart, type NodeMetricPoint } from "@/components/shared/charts/node-metric-chart";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@repo/ui/components/ui/tabs";
import {
  queryObsInstanceCpu,
  queryObsInstanceRam,
  queryObsInstanceVram,
  queryObsInstanceRx,
  queryObsInstanceTx,
  queryIngestAvSkew,
  queryIngestAvSkewRaw,
  queryIngestAudioPesInterval,
  queryIngestAvSkewSamples,
  type ObsInstanceMetricPoint,
  type IngestSignalMetricPoint,
} from "@repo/metrics";
import { PageHeader } from "@/components/shared/page/page-header";
import { ChartGrid } from "@/components/shared/stat-grid";
import { PageCrumb } from "@/lib/nav/crumbs";

export const dynamic = "force-dynamic";

function toNodePoints(points: ObsInstanceMetricPoint[]): NodeMetricPoint[] {
  return points.map((p) => ({ time: p.time, nodeId: "instance", value: p.value }));
}

// Unlike the container metrics, A/V sync is per incoming signal — a user
// streaming two cameras gets two lines — so the stream key stays the series key.
function toSignalPoints(points: IngestSignalMetricPoint[]): NodeMetricPoint[] {
  return points.map((p) => ({ time: p.time, nodeId: p.streamKeyId, value: p.value }));
}

export default async function InstanceDetailPage({
  params,
}: {
  params: Promise<{ nodeId: string; instanceId: string }>;
}) {
  const { nodeId, instanceId } = await params;

  const [{ data: node }, { data: instance }] = await Promise.all([getNodeAction(nodeId), getInstanceAction(instanceId)]);
  if (!node || !instance || instance.node_id !== nodeId) notFound();

  const apiPath = `/api/metrics/obs-instance/${instance.id}`;
  const qualityPath = `${apiPath}?set=output`;
  const empty: ObsInstanceMetricPoint[] = [];
  const emptySignal: IngestSignalMetricPoint[] = [];
  const [switcherConfig, streamKeys, quality, cpuHist, ramHist, vramHist, rxHist, txHist, skewHist, skewRawHist, pesHist, samplesHist] =
    await Promise.all([
      getAutoSwitcherConfigForUser(instance.user_id),
      getStreamKeysForUser(instance.user_id),
      getStreamQualitySeries(instance.id, "24h", "1h"),
      queryObsInstanceCpu(instance.id, "24h", "1h").catch(() => empty),
      queryObsInstanceRam(instance.id, "24h", "1h").catch(() => empty),
      queryObsInstanceVram(instance.id, "24h", "1h").catch(() => empty),
      queryObsInstanceRx(instance.id, "24h", "1h").catch(() => empty),
      queryObsInstanceTx(instance.id, "24h", "1h").catch(() => empty),
      // Keyed by the owner, not the container: the skew is a property of what
      // the streamer's encoder sent, measured on the ingest relay.
      queryIngestAvSkew(instance.user_id, "24h", "1h").catch(() => emptySignal),
      queryIngestAvSkewRaw(instance.user_id, "24h", "1h").catch(() => emptySignal),
      queryIngestAudioPesInterval(instance.user_id, "24h", "1h").catch(() => emptySignal),
      queryIngestAvSkewSamples(instance.user_id, "24h", "1h").catch(() => emptySignal),
    ]);

  return (
    <div className="space-y-6">
      <PageCrumb label={node.name} href={`/obs/${nodeId}`} />
      <PageCrumb label={instance.container_name} href={`/obs/${nodeId}/instances/${instanceId}`} />
      <PageHeader title={instance.container_name} description={instance.owner_name ?? instance.owner_email ?? instance.user_id}>
        <InstanceActions
          nodeId={node.id}
          apiUrl={node.api_url}
          instance={{ id: instance.id, container_name: instance.container_name, status: instance.status }}
        />
      </PageHeader>

      <Tabs defaultValue="overview">
        {/* Five tabs are wider than a phone: the row scrolls sideways inside itself. */}
        <div className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:px-0 [&::-webkit-scrollbar]:hidden">
          <TabsList className="h-11! md:h-9!">
            <TabsTrigger value="overview" className="px-3">Overview</TabsTrigger>
            <TabsTrigger value="metrics" className="px-3">Metrics history</TabsTrigger>
            <TabsTrigger value="quality" className="px-3">Stream quality</TabsTrigger>
            <TabsTrigger value="avsync" className="px-3">A/V sync</TabsTrigger>
            <TabsTrigger value="switcher" className="px-3">Auto switcher</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="overview" className="mt-4">
          <InstanceDetailClient node={node} instance={instance} />
        </TabsContent>

        <TabsContent value="metrics" className="mt-4">
          <ChartGrid>
            <NodeMetricChart title="CPU %" initialData={toNodePoints(cpuHist)} apiPath={apiPath} dataKey="instanceCpu" format="percent" />
            <NodeMetricChart title="RAM used (MB)" initialData={toNodePoints(ramHist)} apiPath={apiPath} dataKey="instanceRam" />
            <NodeMetricChart title="VRAM used (MB)" initialData={toNodePoints(vramHist)} apiPath={apiPath} dataKey="instanceVram" />
            <NodeMetricChart title="Bandwidth in" initialData={toNodePoints(rxHist)} apiPath={apiPath} dataKey="instanceRx" format="bytesPerSec" />
            <NodeMetricChart title="Bandwidth out" initialData={toNodePoints(txHist)} apiPath={apiPath} dataKey="instanceTx" format="bytesPerSec" />
          </ChartGrid>
        </TabsContent>

        <TabsContent value="quality" className="mt-4 space-y-4">
          <p className="text-sm text-muted-foreground">
            What OBS reports about its own stream output, through the StreamWizard stats plugin. Dropped frames point at
            the network, skipped frames at the encoder, and render lag at the scenes.
          </p>
          <InstanceStreamQualityLive instanceId={instance.id} />
          <ChartGrid>
            <NodeMetricChart title="Bitrate" initialData={quality.outputBitrate} apiPath={qualityPath} dataKey="outputBitrate" format="kbps" seriesOrder={["Average", "Lowest"]} />
            <NodeMetricChart title="Congestion" initialData={quality.outputCongestion} apiPath={qualityPath} dataKey="outputCongestion" format="share" seriesOrder={["Average", "Peak"]} />
            <NodeMetricChart title="Frames lost" initialData={quality.outputFramesLost} apiPath={qualityPath} dataKey="outputFramesLost" seriesOrder={["Network", "Encoder", "Render"]} />
            <NodeMetricChart title="Reconnects" initialData={quality.outputReconnects} apiPath={qualityPath} dataKey="outputReconnects" />
            <NodeMetricChart title="Render FPS" initialData={quality.outputRenderFps} apiPath={qualityPath} dataKey="outputRenderFps" format="decimal" seriesOrder={["Rendered", "Target"]} />
          </ChartGrid>
        </TabsContent>

        <TabsContent value="avsync" className="mt-4 space-y-4">
          <div className="space-y-1 text-sm text-muted-foreground">
            <p>
              Read off the PES timestamps of the MPEG-TS this user’s encoder sent, on the ingest relay, not from OBS.
              Positive skew means audio is <strong>behind</strong> video. One line per stream key (“camera”).
            </p>
            <p>
              This is the owner’s ingest signal, so it covers whatever they were streaming in the range, whether or not
              this instance was pulling it. It compares the two streams’ timestamps: an encoder that stamps both
              correctly but captured audio late reads zero here and still sounds out of sync.
            </p>
          </div>
          <ChartGrid>
            <NodeMetricChart
              title="A/V skew (audio behind video)"
              initialData={toSignalPoints(skewHist)}
              apiPath={apiPath}
              dataKey="avSkew"
              format="ms"
              zeroLine
            />
            <NodeMetricChart
              title="Audio PES interval"
              initialData={toSignalPoints(pesHist)}
              apiPath={apiPath}
              dataKey="avPesInterval"
              format="ms"
            />
            <NodeMetricChart
              title="Raw PES gap (uncorrected)"
              initialData={toSignalPoints(skewRawHist)}
              apiPath={apiPath}
              dataKey="avSkewRaw"
              format="ms"
              zeroLine
            />
            <NodeMetricChart
              title="PES samples per report"
              initialData={toSignalPoints(samplesHist)}
              apiPath={apiPath}
              dataKey="avSkewSamples"
            />
          </ChartGrid>
        </TabsContent>

        {/* min-w-0 keeps the shared switcher form inside the column on a phone.
            forceMount: the form keeps its saved row across tab switches (this
            page is a server component, so the row cannot be lifted here). */}
        <TabsContent value="switcher" forceMount className="mt-4 min-w-0 data-[state=inactive]:hidden">
          <InstanceSwitcherTab
            userId={instance.user_id}
            instanceId={instance.id}
            apiUrl={node.api_url}
            instanceRunning={instance.status === "running"}
            config={switcherConfig}
            streamKeys={streamKeys}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
