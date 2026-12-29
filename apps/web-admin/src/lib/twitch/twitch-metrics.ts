import { queryTwitchCalls, queryTwitchEndpoints, queryTwitchLatency, queryTwitchRateLimit } from "@repo/metrics";
import { settled } from "@/lib/settled";

/** Our calls to Twitch's API, for /twitch. A series that couldn't be read is null, never empty. */
export async function fetchTwitchMetrics(range: string, window: string) {
  const [calls, latency, rateLimit, endpoints] = await Promise.allSettled([
    queryTwitchCalls(range, window),
    queryTwitchLatency(range, window),
    queryTwitchRateLimit(range, window),
    queryTwitchEndpoints(range),
  ]);
  return {
    calls: settled(calls, null, "twitch calls"),
    latency: settled(latency, null, "twitch latency"),
    rateLimit: settled(rateLimit, null, "twitch rate limit"),
    endpoints: settled(endpoints, null, "twitch endpoints"),
  };
}

export type TwitchMetrics = Awaited<ReturnType<typeof fetchTwitchMetrics>>;
