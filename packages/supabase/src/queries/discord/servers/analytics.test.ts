import { expect, it } from "bun:test";
import { createServerTestClient } from "../../../lib/server-test-client";
import { getCountedChannels, getFirstAnalyticsDay, listAnalyticsDays, saveCountedChannels } from "./analytics";

const day = (guild_id: string, date: string) => ({ guild_id, day: date, messages: 1 });

it("reads the days of one server, both ends included", async () => {
  const { client } = createServerTestClient({
    discord_analytics_days: [day("one", "2027-03-03"), day("one", "2027-03-01"), day("one", "2027-02-28"), day("two", "2027-02-01")],
  });
  const days = await listAnalyticsDays(client, "one", { from: "2027-03-01", to: "2027-03-03" });
  expect(days.map((row) => row.day)).toEqual(["2027-03-01", "2027-03-03"]);
  expect(await getFirstAnalyticsDay(client, "one")).toBe("2027-02-28");
  expect(await getFirstAnalyticsDay(client, "three")).toBeNull();
});

it("saves what was chosen about a channel, and keeps the others", async () => {
  const { client } = createServerTestClient({
    discord_analytics_channels: [
      { guild_id: "one", channel_id: "1", counted: true },
      { guild_id: "one", channel_id: "2", counted: true },
    ],
  });
  await saveCountedChannels(client, "one", new Map());
  await saveCountedChannels(client, "one", new Map([["2", false], ["3", true]]));
  expect(await getCountedChannels(client, "one")).toEqual(new Map([["1", true], ["2", false], ["3", true]]));
  expect((await getCountedChannels(client, "two")).size).toBe(0);
});
