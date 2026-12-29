import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import * as alerts from "@repo/supabase/queries/discord/servers/alerts";
import * as clips from "@repo/supabase/queries/discord/servers/clips";
import * as roleRules from "@repo/supabase/queries/discord/servers/role-rules";
import * as statChannels from "@repo/supabase/queries/discord/servers/stat-channels";
import * as voice from "@repo/supabase/queries/discord/voice";
import { DISCORD_FEATURES, findFeature } from "@/lib/discord/features";
import { whyNotOn } from "./missing";

const GUILD = "500000000000000021";
const lists = {
  alerts: spyOn(alerts, "listAlertTargets"),
  clips: spyOn(clips, "listClipRules"),
  twitch_roles: spyOn(roleRules, "listRoleRules"),
  voice: spyOn(voice, "listVoiceHubs"),
  stats: spyOn(statChannels, "listStatChannels"),
};
beforeEach(() => {
  for (const list of Object.values(lists)) list.mockReset().mockResolvedValue([]);
});
afterAll(() => {
  for (const list of Object.values(lists)) list.mockRestore();
});

const settings = (more: object = {}) => ({ guild_id: GUILD, ...more }) as never;

test("every feature with something of its own to set up can go on once there is one, and not before", async () => {
  const features = DISCORD_FEATURES.filter(({ whenEmpty }) => whenEmpty);
  expect(features.map(({ key }) => key).sort()).toEqual((Object.keys(lists) as (keyof typeof lists)[]).sort());
  for (const feature of features) {
    const list = lists[feature.key as keyof typeof lists];
    expect(await whyNotOn(feature, settings())).toBe(feature.whenEmpty!);
    expect(list.mock.calls.map((args) => args[1])).toEqual([GUILD]);
    list.mockResolvedValue([{ id: "a" }] as never);
    expect(await whyNotOn(feature, settings())).toBeNull();
  }
});

test("a feature with its choice in the settings asks those", async () => {
  const recap = findFeature("recap")!;
  expect(await whyNotOn(recap, settings({ recap_channel_id: null }))).toContain("No channel is picked yet");
  expect(await whyNotOn(recap, settings({ recap_channel_id: "1" }))).toBeNull();
  expect(await whyNotOn(findFeature("schedule")!, settings())).toBeNull();
});

test("a list that can't be read is no reason of its own", async () => {
  lists.alerts.mockRejectedValue(new Error("connection refused"));
  await expect(whyNotOn(findFeature("alerts")!, settings())).rejects.toThrow("connection refused");
});
