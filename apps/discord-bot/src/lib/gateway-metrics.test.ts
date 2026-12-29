import { afterAll, expect, mock, spyOn, test } from "bun:test";
import { Status, type Client } from "discord.js";

const write = spyOn(await import("@repo/metrics"), "trackDiscordGateway").mockImplementation(() => {});
const { startGatewayMetrics } = await import("./gateway-metrics");
afterAll(() => mock.restore());

const client = (shard: Status, ping: number) =>
  ({ isReady: () => true, ws: { ping, shards: [{ status: shard }] }, guilds: { cache: { size: 3 } } }) as unknown as Client;

test("a dropped connection is written as one, also after the first login", () => {
  startGatewayMetrics(client(Status.Ready, 40))();
  startGatewayMetrics(client(Status.Reconnecting, -1))();
  expect(write.mock.calls).toEqual([
    [{ connected: true, guilds: 3, pingMs: 40 }],
    [{ connected: false, guilds: 3, pingMs: null }],
  ]);
});
