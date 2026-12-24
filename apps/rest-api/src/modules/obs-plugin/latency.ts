import { env } from "@/env";

/**
 * The delay of an OBS plugin's session, in ms. The plugin gets it when it opens
 * the session and the ingest node when it looks the session up. Both answers
 * take it from here, so the two always agree.
 */
export function pluginSessionLatencyMs(): number {
  return env.LIVE_PLUGIN_LATENCY_MS;
}
