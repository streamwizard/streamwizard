import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as sentry from "@repo/sentry";
import * as schedule from "@repo/supabase/queries/discord/servers/schedule";
import { PlannedStreams } from "@/components/discord/schedule/planned-streams";
import { env } from "@/lib/env";
import { fakeDiscord } from "../../../../test/fake-discord";
import { loadSchedule } from "./load";

const GUILD = "500000000000000021";
const EVENTS = `GET /guilds/${GUILD}/scheduled-events`;
const NOW = Date.parse("2026-01-10T12:00:00Z");
Object.assign(env, { DISCORD_BOT_TOKEN: "bot-token" });

const discord = fakeDiscord();
const list = spyOn(schedule, "listScheduleEvents");
const report = spyOn(sentry, "reportError");
afterAll(() => {
  list.mockRestore();
  report.mockRestore();
  discord.restore();
});

const row = (eventId: string | null, day: number, state = "ready") =>
  ({ twitch_segment_id: `s${day}`, discord_event_id: eventId, state, starts_at: `2026-01-${day}T19:00:00Z` }) as never;

beforeEach(() => {
  report.mockReset().mockReturnValue(undefined);
  list.mockReset().mockResolvedValue([row("e9", 9), row("e11", 11), row("e12", 12), row(null, 13, "creating"), row("e14", 14, "gone")]);
  discord.answer({ [EVENTS]: () => Response.json([{ id: "e11", name: "Speedruns" }, { id: "other", name: "Movie night" }]) });
});
const draw = async () => {
  const found = await loadSchedule(GUILD, NOW);
  return { found, html: renderToStaticMarkup(<PlannedStreams schedule={found} isOn />) };
};

test("shows the coming streams that are in Discord, and counts the ones somebody deleted there", async () => {
  const { found, html } = await draw();
  expect(found).toEqual({
    streams: [{ eventId: "e11", startsAt: "2026-01-11T19:00:00Z", name: "Speedruns", url: `https://discord.com/events/${GUILD}/e11` }],
    deleted: 2,
    isChecked: true,
  });
  expect(html).toContain("Speedruns");
  expect(html).not.toContain("Movie night");
  expect(html).toContain("2 planned streams aren&#x27;t here");
  // Switched off, nothing comes back anyway.
  expect(renderToStaticMarkup(<PlannedStreams schedule={found} isOn={false} />)).not.toContain("planned streams aren");
});

test("no answer from Discord shows what we put there, and calls nothing deleted", async () => {
  discord.but({ [EVENTS]: () => new Response("", { status: 503 }) });
  const { found, html } = await draw();
  expect(found.streams.map(({ eventId, name }) => [eventId, name])).toEqual([["e11", null], ["e12", null]]);
  expect(found.deleted).toBe(1);
  expect(html).toContain("Discord didn&#x27;t answer");
  expect(html).toContain("Planned stream");
  expect(report).toHaveBeenCalledTimes(1);
});

test("without any stream there it says when they come, and leaves Discord alone", async () => {
  list.mockResolvedValue([]);
  const { html } = await draw();
  expect(html).toContain("within ten minutes");
  expect(discord.asked()).toEqual([]);
});
