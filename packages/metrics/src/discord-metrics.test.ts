import { expect, test } from "bun:test";
import { discordCommandPoint, discordGatewayPoint } from "./discord-metrics";

const line = (point: { toLineProtocol(): string | undefined }) => point.toLineProtocol()?.replace(/ \d+$/, "");

test("the connection of the bot, with the ping once there is one", () => {
  expect(line(discordGatewayPoint({ connected: true, guilds: 12, pingMs: 41 }))).toBe(
    "discord_gateway,service=discord-bot connected=1i,guilds=12i,ping_ms=41",
  );
  expect(line(discordGatewayPoint({ connected: false, guilds: 0, pingMs: null }))).toBe(
    "discord_gateway,service=discord-bot connected=0i,guilds=0i",
  );
});

test("a command that failed", () => {
  expect(line(discordCommandPoint({ command: "ticket", ok: false, durationMs: 120.5 }))).toBe(
    "discord_command,command=ticket,service=discord-bot,success=false count=1i,duration_ms=120.5",
  );
});
