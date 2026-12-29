import { afterAll, expect, spyOn, test } from "bun:test";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as stats from "@repo/supabase/queries/discord/servers/stat-channels";
import * as voice from "@repo/supabase/queries/discord/voice";
import { loadStatsPage, loadVoicePage } from "./page-data";

const GUILD = "500000000000000021";
const listProblems = spyOn(problems, "listProblems");
const listStats = spyOn(stats, "listStatChannels");
const listHubs = spyOn(voice, "listVoiceHubs");
const getVoice = spyOn(voice, "getVoiceSettings").mockResolvedValue(null);
afterAll(() => {
  for (const spy of [listProblems, listStats, listHubs, getVoice]) spy.mockRestore();
});

const problem = (feature: string, subject_id: string, detail: string) => ({ guild_id: GUILD, feature, subject_id, detail, code: "x" }) as never;

test("every voice and statistics problem stands with what it is about, once", async () => {
  listHubs.mockResolvedValue([{ id: "hub", lobby_channel_id: "1", category_id: null, name_template: "{username}", default_user_limit: 0, remember_owner_settings: false }] as never);
  listStats.mockResolvedValue([{ id: "stat", channel_id: "2", kind: "followers", template: "{value} fans", last_name: null }] as never);
  listProblems.mockResolvedValue([problem("voice", "hub", "lobby"), problem("voice", "", "whole"), problem("stats", "stat", "number"), problem("tickets", "hub", "not mine")]);
  const page = await loadVoicePage(GUILD);
  expect(page.lobbies[0]).toMatchObject({ problems: ["lobby"], saved: { userLimit: null, remember: false } });
  const statsPage = await loadStatsPage(GUILD);
  expect(statsPage.stats[0]).toMatchObject({ problems: ["number"], saved: { kind: "followers", before: "", after: " fans" } });
  expect([page.problems, statsPage.problems]).toEqual([["whole"], []]);
  expect(page.staffRoleIds).toEqual([]);
});
