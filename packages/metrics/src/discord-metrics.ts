import { Point } from "@influxdata/influxdb-client";
import { BUCKETS } from "./buckets";
import { pushPoint } from "./influx-client";

// The Discord bot. No server or member is in here: only totals. The points name
// their bucket themselves, next to the Twitch bot's, because the bot has none of its own.

export interface DiscordGatewayState {
  connected: boolean;
  /** The servers the bot is in. */
  guilds: number;
  /** The round trip of the last heartbeat. Null before the first one. */
  pingMs: number | null;
}

export function discordGatewayPoint({ connected, guilds, pingMs }: DiscordGatewayState): Point {
  const point = new Point("discord_gateway")
    .tag("service", "discord-bot")
    .intField("connected", connected ? 1 : 0)
    .intField("guilds", guilds);
  if (pingMs !== null) point.floatField("ping_ms", pingMs);
  return point;
}

export function trackDiscordGateway(state: DiscordGatewayState): void {
  pushPoint(discordGatewayPoint(state), BUCKETS.bot);
}

export interface DiscordCommandRun {
  /** The name of one of our own commands: a streamer's own names would make a series each. */
  command: string;
  ok: boolean;
  durationMs: number;
}

export function discordCommandPoint({ command, ok, durationMs }: DiscordCommandRun): Point {
  return new Point("discord_command")
    .tag("service", "discord-bot")
    .tag("command", command)
    .tag("success", String(ok))
    .intField("count", 1)
    .floatField("duration_ms", durationMs);
}

export function trackDiscordCommand(run: DiscordCommandRun): void {
  pushPoint(discordCommandPoint(run), BUCKETS.bot);
}
