import { WsConnectionChart } from "@/components/ws/ws-connection-chart";
import { WsMessageChart } from "@/components/ws/ws-message-chart";
import { WsAuthFailureChart } from "@/components/ws/ws-auth-failure-chart";
import { WsMessageDropChart } from "@/components/ws/ws-message-drop-chart";
import { WsConnectionDurationChart } from "@/components/ws/ws-connection-duration-chart";
import { WsTopEventsTable } from "@/components/ws/ws-top-events-table";
import { MetricsUnavailable } from "@/components/shared/metrics-unavailable";
import { PageHeader } from "@/components/shared/page/page-header";
import { SectionHeading } from "@/components/shared/page/section-heading";
import { StatCard } from "@/components/shared/stat-card";
import { ChartGrid, StatGrid } from "@/components/shared/stat-grid";
import { fetchWsMetrics } from "@/lib/ws/ws-metrics";

export const dynamic = "force-dynamic";

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60_000).toFixed(1)}m`;
}

const sum = (points: { count: number }[]) => points.reduce((acc, p) => acc + p.count, 0);

/** Sum of the points from the last hour, as of this request. Null when they couldn't be read. */
function lastHourTotal(points: { time: string; count: number }[] | null): number | null {
  const since = Date.now() - 3_600_000;
  return points && sum(points.filter((p) => new Date(p.time).getTime() > since));
}

/** A count that should be zero. One that couldn't be read never says "All good". */
function ErrorCountCard({ title, count }: { title: string; count: number | null }) {
  return (
    <StatCard
      title={title}
      value={count ?? "—"}
      description={count === null ? "Couldn't load" : count === 0 ? "All good" : "Check Errors section"}
      className={count ? "border-destructive/50" : undefined}
    />
  );
}

export default async function WsDashboard() {
  const metrics = await fetchWsMetrics("24h", "1h");
  const { activeConnections, authFailures, connectionDuration, droppedMessages, roomEvents } = metrics;

  // Compute stat card values
  const totalActive = activeConnections && activeConnections.reduce((acc, c) => acc + c.active, 0);

  const authFailureCount1h = lastHourTotal(authFailures);
  const dropCount1h = lastHourTotal(droppedMessages);
  const errorCount1h = (authFailureCount1h ?? 0) + (dropCount1h ?? 0);

  const subscriberDurations = (connectionDuration ?? []).filter((d) => d.role === "subscriber");
  const avgSubscriberDurationMs =
    subscriberDurations.length > 0
      ? subscriberDurations.reduce((acc, d) => acc + d.avgMs, 0) / subscriberDurations.length
      : null;

  const roomCount = (event: "created" | "deleted") => sum((roomEvents ?? []).filter((e) => e.event === event));
  const estimatedActiveRooms = roomEvents && Math.max(0, roomCount("created") - roomCount("deleted"));

  return (
    <div className="space-y-8">
      <PageHeader title="WebSocket" description="Connections, errors and message flow for ws-server. The health numbers load once with the page. The charts follow the header range and refresh." />

      {Object.values(metrics).includes(null) && <MetricsUnavailable />}

      {/* Section 1: Health Summary */}
      <section className="space-y-3">
        <SectionHeading>Health</SectionHeading>
        <StatGrid cols={5}>
          <StatCard
            title="Active connections"
            value={totalActive ?? "—"}
            description="Estimated (opens − closes)"
          />
          <ErrorCountCard title="Auth failures (1h)" count={authFailureCount1h} />
          <ErrorCountCard title="Dropped messages (1h)" count={dropCount1h} />
          <StatCard
            title="Subscriber duration (avg)"
            value={avgSubscriberDurationMs !== null ? formatDuration(avgSubscriberDurationMs) : "—"}
            description="How long overlays stay connected"
          />
          <StatCard
            title="Active rooms"
            value={estimatedActiveRooms ?? "—"}
            description="Estimated (created − deleted)"
          />
        </StatGrid>
      </section>

      {/* Section 2: Connection Flow */}
      <section className="space-y-3">
        <SectionHeading>Connection flow</SectionHeading>
        <ChartGrid>
          <WsConnectionChart initialData={metrics.connections} />
          <WsConnectionDurationChart initialData={connectionDuration} />
        </ChartGrid>
      </section>

      {/* Section 3: Errors */}
      <section className="space-y-3">
        <SectionHeading>
          Errors
          {errorCount1h > 0 && (
            <span className="ml-2 text-destructive normal-case font-normal">
              {errorCount1h} in the last hour
            </span>
          )}
        </SectionHeading>
        <ChartGrid>
          <WsAuthFailureChart initialData={authFailures} />
          <WsMessageDropChart initialData={droppedMessages} />
        </ChartGrid>
      </section>

      {/* Section 4: Message Flow */}
      <section className="space-y-3">
        <SectionHeading>Message flow</SectionHeading>
        <ChartGrid>
          <WsMessageChart initialData={metrics.messages} />
          <WsTopEventsTable initialData={metrics.topMessageTypes} />
        </ChartGrid>
      </section>
    </div>
  );
}
