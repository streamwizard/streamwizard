import { queryHttpRequestCount } from "@repo/metrics";
import { BackgroundJobs } from "@/components/http/background-jobs";
import { HttpRequestChart } from "@/components/http/http-request-chart";
import { HttpRouteTable } from "@/components/http/http-route-table";
import { MetricsUnavailable } from "@/components/shared/metrics-unavailable";
import { PageHeader } from "@/components/shared/page/page-header";
import { StatCard } from "@/components/shared/stat-card";
import { StatGrid } from "@/components/shared/stat-grid";
import { getBackgroundJobs } from "@/lib/http/background-jobs";
import { fetchHttpMetrics } from "@/lib/http/http-metrics";

export const dynamic = "force-dynamic";

// The stat cards are read once, for this window, when the page loads. The
// chart and the route list below poll and follow the header range instead.
const STATS_RANGE = "24h";
const STATS_WINDOW = "Last 24 hours, at page load";

export default async function HttpDashboard() {
  // Null, not zero, for what couldn't be read: zeros would read as "no traffic".
  const [{ requests, routeStats }, counts, jobs] = await Promise.all([
    fetchHttpMetrics(STATS_RANGE, "1h"),
    queryHttpRequestCount(STATS_RANGE).catch((error) => {
      console.warn("[http request count]", error);
      return null;
    }),
    getBackgroundJobs(),
  ]);

  // Real request counts, not the number of aggregated points on the chart.
  const total = (points: { count: number }[] | null) =>
    points === null ? "—" : points.reduce((acc, c) => acc + c.count, 0).toLocaleString("en-US");
  const errors = counts && counts.filter((c) => Number(c.status) >= 400);
  // Weighted by each route's request count, so a busy route counts for more than a quiet one.
  const routes = routeStats ?? [];
  const routeRequests = routes.reduce((acc, r) => acc + r.requestCount, 0);
  const avgLatency =
    routeRequests > 0 ? Math.round(routes.reduce((acc, r) => acc + r.avgDurationMs * r.requestCount, 0) / routeRequests) : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="API"
        description="Requests, latency and errors for rest-api. The stat cards cover the last 24 hours and load once. The chart and routes follow the header range and refresh. Below them: the jobs it runs by itself."
      />

      {[requests, routeStats, counts].includes(null) && <MetricsUnavailable />}

      <StatGrid cols={3}>
        <StatCard title="Total requests" value={total(counts)} description={STATS_WINDOW} />
        <StatCard title="Avg latency" value={avgLatency === null ? "—" : `${avgLatency}ms`} description={STATS_WINDOW} />
        <StatCard title="Errors (4xx/5xx)" value={total(errors)} description={STATS_WINDOW} />
      </StatGrid>

      <HttpRequestChart initialData={requests} />
      <HttpRouteTable initialData={routeStats} />
      <BackgroundJobs jobs={jobs} />
    </div>
  );
}
