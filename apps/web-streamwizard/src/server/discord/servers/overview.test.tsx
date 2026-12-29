import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DiscordPermission } from "@repo/discord-api/permissions";
import * as sentry from "@repo/sentry";
import * as clips from "@repo/supabase/queries/discord/servers/clips";
import * as limits from "@repo/supabase/queries/discord/servers/limits";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as tickets from "@repo/supabase/queries/tickets/tickets";
import { FeatureTop } from "@/components/discord/feature-top";
import { MissingPermissions } from "@/components/discord/missing-permissions";
import { ModuleCard, partOf } from "@/components/discord/module-card";
import type { DiscordFeature } from "@/lib/discord/features";
import { DISCORD_MODULES } from "@/lib/discord/pages";
import { PERMISSIONS_TO_ASK } from "@/lib/discord/permissions";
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
  { key: "schedule", label: "Stream schedule", description: "Events.", page: "twitch/schedule" },
  {
    key: "clips",
    label: "Clips",
    description: "Posts clips.",
    page: "clips",
    limit: "max_clip_rules",
    whenEmpty: "Pick a channel first.",
  },
  { key: "tickets", label: "Tickets", description: "Private channels.", page: "tickets" },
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
  discord.answer({ [PERMISSIONS]: () => Response.json({ permissions: PERMISSIONS_TO_ASK }) });
});
const load = async (more?: object) => {
  const overview = await loadServerOverview(state(more), FEATURES);
  const card = (segment: string, ...indexes: number[]) =>
    renderToStaticMarkup(<ModuleCard guildId={GUILD} module={DISCORD_MODULES.find((module) => module.segment === segment)!} parts={indexes.map((index) => partOf(overview.features[index]!))} />);
  const top = (index: number) => renderToStaticMarkup(<FeatureTop guildId={GUILD} feature={overview.features[index]!} />);
  const notice = renderToStaticMarkup(<MissingPermissions guildId={GUILD} features={overview.features} missesAdministrator={overview.missesAdministrator} />);
  return { overview, schedule: card("twitch", 0), clips: card("twitch", 1), tickets: card("tickets", 2), both: card("twitch", 0, 1), scheduleTop: top(0), clipsTop: top(1), notice };
};

test("a page with one feature says once how that is, with a button to it", async () => {
  const { schedule } = await load();
  expect(schedule).toContain(">On<");
  expect(schedule).toContain("Open<");
  expect(schedule).not.toMatch(/misses|Add permission|role="switch"/);
});

test("a feature that can't go on yet has a button to set it up", async () => {
  const { clips } = await load();
  expect(clips).toContain("Set up<");
  expect(clips).toContain(`href="/dashboard/discord/${GUILD}/twitch"`);
});

test("a feature that is on without anything set up says so", async () => {
  expect((await load({ clips_enabled: true })).clips).toContain("Pick a channel first.");
});

test("a module with more of them has a line for each, that leads to its page", async () => {
  const { both } = await load();
  expect(both).toContain(`href="/dashboard/discord/${GUILD}/twitch/schedule"`);
  expect(both).toMatch(/Stream schedule.*>On<.*Clips.*>Not set up</);
  // It has no page of its own.
  expect(both).not.toContain(`href="/dashboard/discord/${GUILD}/twitch"`);
});

test("the switch of a feature that can't go on yet still works, so it can say why", async () => {
  const { clipsTop } = await load();
  expect(clipsTop).toContain("1 of 1 used");
  expect(/<button[^>]*role="switch"[^>]*>/.exec(clipsTop)![0]).not.toContain("disabled=");
});

test("a feature with something set up on its page can go on", async () => {
  listRules.mockResolvedValue([{ id: "a" }] as never);
  const { clips, clipsTop } = await load();
  expect(clips).toContain(">Off<");
  expect(/<button[^>]*role="switch"[^>]*>/.exec(clipsTop)![0]).not.toContain("disabled=");
  expect(listRules.mock.calls.map((args) => args[1])).toEqual([GUILD]);
});

test("a permission the bot misses is named, with a button to add it", async () => {
  discord.but({ [PERMISSIONS]: () => Response.json({ permissions: "1024" }) });
  const { schedule, clips, scheduleTop, clipsTop, notice } = await load();
  // The overview has one button for all of them, and only counts what is on.
  expect(notice).toContain("The bot misses a permission in this server: Create Events.");
  expect(notice).toContain("Stream schedule.");
  expect(notice).toContain("Add permission<");
  expect(schedule).toContain("The bot misses a permission for this.");
  expect(clips).not.toMatch(/misses|still needs/);

  expect(scheduleTop).toContain("The bot misses a permission in this server: Create Events.");
  expect(scheduleTop).toContain("Add permission<");
  // Off, so nothing is wrong yet.
  expect(clipsTop).toContain("The bot still needs this in your server: Send Messages, Embed Links.");
  expect(clipsTop).not.toContain("The bot misses");
  expect(clipsTop).toContain("Add permissions<");
});

test("a bot that isn't an administrator is told once what that would give, and an administrator isn't bothered", async () => {
  expect((await load()).notice).toBe("");
  discord.but({ [PERMISSIONS]: () => Response.json({ permissions: String(BigInt(PERMISSIONS_TO_ASK) ^ DiscordPermission.Administrator) }) });
  const { notice, schedule } = await load();
  expect(notice).toContain("Make it administrator<");
  expect(notice).not.toContain("misses");
  expect(schedule).not.toContain("misses");
});

test("tickets are switched on their own page, so here they only say if they are on", async () => {
  expect((await load()).tickets).toContain(">Off<");
  getTickets.mockResolvedValue({ enabled: true } as never);
  const { tickets: row } = await load();
  expect(row).toContain(">On<");
  expect(row).toContain(`href="/dashboard/discord/${GUILD}/tickets"`);
  expect(getTickets.mock.lastCall![1]).toBe(GUILD);
});

test("when Discord doesn't say what the bot may do, that isn't shown as nothing missing", async () => {
  discord.but({ [PERMISSIONS]: () => new Response("", { status: 503 }) });
  const { overview, schedule, notice } = await load();
  expect(overview.permissionsKnown).toBe(false);
  expect(schedule).not.toContain("misses");
  expect(notice).toBe("");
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
