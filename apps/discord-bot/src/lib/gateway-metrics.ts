import { trackDiscordGateway } from "@repo/metrics";
import { Status, type Client } from "discord.js";

const REPORT_MS = 30_000;

/** isReady() only says that the bot was connected once; a connection that
 * drops later only shows on its shard. */
export function isConnected(client: Client): boolean {
  return client.isReady() && client.ws.shards.every((shard) => shard.status === Status.Ready);
}

/** Writes how the connection to Discord is doing, now and every 30 seconds. Gives back what stops it. */
export function startGatewayMetrics(client: Client): () => void {
  const report = () => {
    // -1 until Discord answered the first heartbeat.
    const { ping } = client.ws;
    trackDiscordGateway({ connected: isConnected(client), guilds: client.guilds.cache.size, pingMs: ping >= 0 ? ping : null });
  };
  report();
  const timer = setInterval(report, REPORT_MS);
  return () => clearInterval(timer);
}
