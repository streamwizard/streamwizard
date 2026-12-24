import { afterEach, beforeEach, expect, it, setSystemTime } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import {
  claimStaleScheduleEvent,
  deleteScheduleEvent,
  listScheduleEventsToRemove,
  markScheduleEventGone,
  openScheduleEvent,
  saveScheduleEvent,
} from "./schedule";

const NOW = "2027-03-01T12:00:00.000Z";
const SOON = "2027-03-02T12:00:00.000Z";
const KEY = { guild_id: "one", twitch_segment_id: "a" };
beforeEach(() => void setSystemTime(new Date(NOW)));
afterEach(() => void setSystemTime());

const event = (values: TestRow = {}): TestRow => ({ ...KEY, state: "ready", starts_at: SOON, ...values });

it("opens a row once per planned stream", async () => {
  const { client, tables } = createServerTestClient({ discord_schedule_events: [] });
  expect(await openScheduleEvent(client, KEY, SOON)).toMatchObject({ ...KEY, state: "creating", starts_at: SOON });
  expect(await openScheduleEvent(client, KEY, SOON)).toBeNull();
  expect(tables.discord_schedule_events).toHaveLength(1);
});

it("takes over a row that hangs, once, and no other", async () => {
  const before = new Date("2027-03-01T11:55:00.000Z");
  const claim = async (values: TestRow) => {
    const { client } = createServerTestClient({ discord_schedule_events: [event(values)] });
    return [await claimStaleScheduleEvent(client, KEY, before), await claimStaleScheduleEvent(client, KEY, before)];
  };
  expect(await claim({ state: "creating", claimed_at: "2027-03-01T11:00:00.000Z" })).toEqual([true, false]);
  expect(await claim({ state: "creating", claimed_at: "2027-03-01T11:59:00.000Z" })).toEqual([false, false]);
  expect(await claim({ state: "ready", claimed_at: null })).toEqual([false, false]);
});

it("saves, marks and deletes only the event it is given", async () => {
  const other = event({ guild_id: "two" });
  const { client, tables } = createServerTestClient({ discord_schedule_events: [event({ state: "creating", claimed_at: NOW }), other] });
  await saveScheduleEvent(client, KEY, { discordEventId: "e1", startsAt: SOON, fingerprint: "f" });
  expect(tables.discord_schedule_events?.[0]).toEqual(event({ discord_event_id: "e1", fingerprint: "f", claimed_at: null }));
  await markScheduleEventGone(client, KEY);
  expect(tables.discord_schedule_events?.map((row) => row.state)).toEqual(["gone", "ready"]);
  await deleteScheduleEvent(client, KEY);
  expect(tables.discord_schedule_events).toEqual([other]);
});

it("lists events to take away: still to come, where the schedule is off or the server ended", async () => {
  const guild = (guildId: string, enabled: boolean, values: TestRow = {}) => ({
    server: { guild_id: guildId, ...values },
    settings: { guild_id: guildId, schedule_enabled: enabled },
  });
  const guilds = [
    guild("one", true),
    guild("off", false),
    guild("ended", true, { access_lost_at: NOW }),
    guild("gone", false, { removed_at: NOW }),
  ];
  const { client } = createServerTestClient({
    discord_servers: guilds.map((row) => row.server),
    discord_server_settings: guilds.map((row) => row.settings),
    discord_schedule_events: [
      ...guilds.map((row) => event({ guild_id: row.server.guild_id })),
      event({ guild_id: "off", twitch_segment_id: "started", starts_at: "2027-03-01T11:00:00.000Z" }),
      event({ guild_id: "off", twitch_segment_id: "deleted", state: "gone" }),
      event({ guild_id: "off", twitch_segment_id: "hangs", state: "creating" }),
    ],
  });
  const events = await listScheduleEventsToRemove(client);
  expect(events.map((row) => `${row.guild_id} ${row.twitch_segment_id}`)).toEqual(["ended a", "off a", "off hangs"]);
  expect(events[0]).not.toHaveProperty("discord_servers");
});
