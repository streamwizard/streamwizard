import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as clipFolders from "@repo/supabase/queries/clips/clips";
import * as rules from "@repo/supabase/queries/discord/servers/clips";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as users from "@repo/supabase/queries/users/user";
import { loadClips } from "./load";

const RULE = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const OTHER = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6e";
const server = { guild_id: "500000000000000021", user_id: "user-1" };
const rule = (id: string) => ({ id, channel_id: "1", scope: "all", folder_id: null, min_views: 0, text: "", post_from: "2026-01-01T00:00:00Z" });
const problem = (code: string, subject_id: string, feature = "clips") => ({ feature, code, subject_id, detail: `${code} text` });

const listRules = spyOn(rules, "listClipRules");
const listPosted = spyOn(rules, "listPostedClips");
const getFolders = spyOn(clipFolders, "getClipFolders");
const listProblems = spyOn(problems, "listProblems");
const getPreferences = spyOn(users, "getUserPreferencesByUserId");
const getNames = spyOn(users, "getTwitchUsernames");
const spies = [listRules, listPosted, getFolders, listProblems, getPreferences, getNames];
afterAll(() => spies.forEach((spy) => spy.mockRestore()));

beforeEach(() => {
  listRules.mockResolvedValue([rule(RULE), rule(OTHER)] as never);
  listPosted.mockResolvedValue([]);
  getFolders.mockResolvedValue({ data: [], error: null } as never);
  listProblems.mockResolvedValue([]);
  getPreferences.mockResolvedValue({ sync_clips_on_end: true } as never);
  getNames.mockResolvedValue(new Map([["user-1", "Koala"]]));
});

describe("loadClips", () => {
  test("puts a problem at the rule it is about", async () => {
    listProblems.mockResolvedValue([problem("channel_gone", OTHER), problem("not_sent", OTHER, "alerts"), problem("not_sent", "")] as never);
    const { rules: shown } = await loadClips(server);
    expect(shown.map(({ id, problems: texts }) => [id, texts])).toEqual([
      [RULE, []],
      [OTHER, ["channel_gone text"]],
    ]);
  });

  test("leaves out what the page says in its own words", async () => {
    listProblems.mockResolvedValue([problem("folder_gone", RULE), problem("clip_sync_off", RULE), problem("missing_permission", RULE)] as never);
    expect((await loadClips(server)).rules[0]!.problems).toEqual(["missing_permission text"]);
  });

  test("knows whether new clips come in by themselves, as the sync does", async () => {
    expect((await loadClips(server)).syncsClips).toBe(true);
    getPreferences.mockResolvedValue({ sync_clips_on_end: false } as never);
    expect((await loadClips(server)).syncsClips).toBe(false);
    getPreferences.mockResolvedValue(null);
    expect((await loadClips(server)).syncsClips).toBe(false);
  });

  test("uses their own channel in the previews", async () => {
    expect((await loadClips(server)).channel).toEqual({ name: "Koala", url: "https://www.twitch.tv/koala" });
  });

  test("doesn't show a page without folders when they couldn't be read", async () => {
    getFolders.mockResolvedValue({ data: null, error: new Error("down") } as never);
    expect(loadClips(server)).rejects.toThrow();
  });
});
