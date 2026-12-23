import { queryHttpRequests, queryHttpRouteStats } from "@repo/metrics";
import { settled } from "@/lib/settled";

/** The chart and the route list of the API page. A series that couldn't be read is null, never empty. */
export async function fetchHttpMetrics(range: string, window: string) {
  const [requests, routeStats] = await Promise.allSettled([queryHttpRequests(range, window), queryHttpRouteStats(range)]);
  return {
    requests: settled(requests, null, "http requests"),
    routeStats: settled(routeStats, null, "http route stats"),
  };
}
