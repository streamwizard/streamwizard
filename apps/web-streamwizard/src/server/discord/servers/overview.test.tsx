import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Star } from "lucide-react";
import * as sentry from "@repo/sentry";
import * as clips from "@repo/supabase/queries/discord/servers/clips";
import * as limits from "@repo/supabase/queries/discord/servers/limits";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as tickets from "@repo/supabase/queries/tickets/tickets";
import { FeatureRow } from "@/components/discord/feature-row";
import type { DiscordFeature } from "@/lib/discord/features";
import { permissionsToAsk } from "@/lib/discord/permissions";
import { env } from "@/lib/env";
import { fakeDiscord } from "../../../../test/fake-discord";
import { loadServerOverview } from "./overview";

const GUILD = "500000000000000021";
const BOT = "500000000000000001";
Object.assign(env, { DISCORD_CLIENT_ID: BOT, DISCORD_BOT_TOKEN: "bot-token" });
const PERMISSIONS = `GET /guilds/${GUILD}/permissions/member/${BOT}`;

const discord = fakeDiscord();
const count = spyOn(limits, "countLimitUsage");
const list = spyOn(problems, "listProblems");
const listRules = spyOn(clips, "listClipRules");
const getTickets = spyOn(tickets, "getTicketSettings");
const report = spyOn(sentry, "reportError");
afterAll(() => {
  for (const spy of [count, list, listRules, getTickets, report]) spy.mockRestore();
  discord.restore();
});

const FEATURES: DiscordFeature[] = [
  { key: "schedule", icon: Star, label: "Stream schedule", description: "Events." },
  {
    key: "clips",
    icon: Star,
    label: "Clips",
    description: "Posts clips.",
    tab: "clips",
    limit: "max_clip_rules",
    whenEmpty: "Pick a channel first.",
  },
  { key: "tickets", icon: Star, label: "Tickets", description: "Private channels.", tab: "tickets" },
];
const state = (more: object = {}) =>
  ({
    server: { guild_id: GUILD, user_id: "user-1" },
    settings: { guild_id: GUILD, schedule_enabled: true, clips_enabled: false, ...more },
    limits: { max_clip_rules: 1 },
  }) as never;

beforeEach(() => {
  count.mockReset().mockResolvedValue(1);
  list.mockReset().mockResolvedValue([]);
  listRules.mockReset().mockResolvedValue([]);
  getTickets.mockReset().mockResolvedValue(null);
  report.mockReset().mockReturnValue(undefined);
  discord.answer({ [PERMISSIONS]: () => Response.json({ permissions: permissionsToAsk() }) });
});
const load = async (more?: object) => {
  const overview = await loadServerOverview(state(more), FEATURES);
  const html = overview.features.map((feature) => renderToStaticMarkup(<FeatureRow guildId={GUILD} feature={feature} />));
  return { overview, schedule: html[0]!, clips: html[1]!, tickets: html[2]! };
};

test("a feature that is on and works is only its line and its switch", async () => {
  const { schedule } = await load();
  expect(schedule).toContain('aria-checked="true"');
  expect(schedule).not.toMatch(/misses|Add permission|used/);
});

test("a feature that can't go on yet says why next to a switch that doesn't move, and links to its page", async () => {
  const { clips } = await load();
  expect(clips).toContain("Pick a channel first.");
  expect(clips).toContain("1 of 1 used");
  expect(clips).toContain(`href="/dashboard/discord/${GUILD}/clips"`);
  expect(/<button[^>]*role="switch"[^>]*>/.exec(clips)![0]).toMatch(/aria-describedby="clips-missing".*disabled|disabled.*aria-describedby="clips-missing"/);
  expect(clips).toContain('id="clips-missing"');
});

test("a feature with something set up on its page can go on", async () => {
  listRules.mockResolvedValue([{ id: "a" }] as never);
  const { clips } = await load();
  expect(clips).not.toContain("Pick a channel first.");
  expect(/<button[^>]*role="switch"[^>]*>/.exec(clips)![0]).not.toContain("disabled=");
  expect(listRules.mock.calls.map((args) => args[1])).toEqual([GUILD]);
});

test("a permission the bot misses is named, with a button to add it", async () => {
  discord.but({ [PERMISSIONS]: () => Response.json({ permissions: "1024" }) });
  const { schedule, clips } = await load();
  expect(schedule).toContain("The bot misses a permission in this server: Create Events.");
  expect(schedule).toContain("Add permission<");
  // Off, so nothing is wrong yet.
  expect(clips).toContain("The bot still needs this in your server: Send Messages, Embed Links.");
  expect(clips).not.toContain("The bot misses");
  expect(clips).toContain("Add permissions<");
});

test("tickets are switched on their own page, so here they only say if they are on", async () => {
  expect((await load()).tickets).toContain(">Off<");
  getTickets.mockResolvedValue({ enabled: true } as never);
  const { tickets: row } = await load();
  expect(row).toContain(">On<");
  expect(row).not.toContain('role="switch"');
  expect(row).toContain(`href="/dashboard/discord/${GUILD}/tickets"`);
  expect(getTickets.mock.lastCall![1]).toBe(GUILD);
});

test("when Discord doesn't say what the bot may do, that isn't shown as nothing missing", async () => {
  discord.but({ [PERMISSIONS]: () => new Response("", { status: 503 }) });
  const { overview, schedule } = await load();
  expect(overview.permissionsKnown).toBe(false);
  expect(schedule).not.toContain("misses");
  expect(report).toHaveBeenCalledTimes(1);
});

test("problems are shown once each, with the feature they are about", async () => {
  const problem = (feature: string, subject_id: string, detail: string | null) => ({ guild_id: GUILD, feature, code: "x", subject_id, detail }) as never;
  list.mockResolvedValue([
    problem("clips", "1", "This channel was deleted in Discord. Pick another one."),
    problem("clips", "2", "This channel was deleted in Discord. Pick another one."),
    problem("clips", "3", null),
    problem("messages", "4", "The bot can't post there."),
  ]);
  const { overview, schedule, clips } = await load();
  expect(clips.split("This channel was deleted in Discord.")).toHaveLength(2);
  expect(overview.features[1]!.problems).toHaveLength(2);
  expect(schedule).not.toContain("deleted");
  expect(overview.otherProblems).toEqual(["Messages: The bot can't post there."]);
});
