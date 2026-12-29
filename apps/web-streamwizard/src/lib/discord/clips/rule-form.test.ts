import { describe, expect, test } from "bun:test";
import { clipRuleSchema } from "@/schemas/discord/clips";
import { type ClipRuleDraft, draftOfRule, NEW_CLIP_RULE, picksOtherClips, ruleInput } from "./rule-form";

const GUILD = "500000000000000021";
const CHANNEL = "500000000000000031";
const RULE = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const FOLDER = "5b2f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";

const saved: ClipRuleDraft = { channelId: CHANNEL, scope: "folder", folderId: FOLDER, minViews: "10", text: "Look!", sendToFollowers: true };
const firstIssue = (draft: ClipRuleDraft) => clipRuleSchema.safeParse(ruleInput(GUILD, null, draft)).error?.issues[0]?.message;

describe("the form of a clip rule", () => {
  test("a saved rule comes back as what the action takes", () => {
    const draft = draftOfRule({ channel_id: CHANNEL, scope: "folder", folder_id: FOLDER, min_views: 10, text: "Look!", send_to_followers: true } as never);
    expect(draft).toEqual(saved);
    expect(clipRuleSchema.parse(ruleInput(GUILD, RULE, draft))).toEqual({
      guildId: GUILD,
      ruleId: RULE,
      channelId: CHANNEL,
      scope: "folder",
      folderId: FOLDER,
      minViews: 10,
      text: "Look!",
      sendToFollowers: true,
    });
  });

  test("a new one needs only a channel", () => {
    expect(firstIssue(NEW_CLIP_RULE)).toBe("Pick the channel the clips go to.");
    expect(firstIssue({ ...NEW_CLIP_RULE, channelId: CHANNEL })).toBeUndefined();
  });

  test("says what is wrong with the number of views, and takes an empty one as none", () => {
    for (const minViews of ["lots", "2.5", "-1"]) {
      expect([minViews, firstIssue({ ...saved, minViews })]).toEqual([minViews, "Fill in a whole number of views, from 0 to 1,000,000."]);
    }
    expect(ruleInput(GUILD, null, { ...saved, minViews: "" }).minViews).toBe(0);
  });

  test("a folder that was picked before doesn't go along with every clip", () => {
    expect(ruleInput(GUILD, null, { ...saved, scope: "all" }).folderId).toBeNull();
  });

  test("knows when the rule starts again from now", () => {
    expect(picksOtherClips({ ...saved, text: "Other", channelId: "1" }, saved)).toBe(false);
    expect(picksOtherClips({ ...saved, minViews: "010" }, saved)).toBe(false);
    for (const change of [{ minViews: "11" }, { scope: "all" as const }, { folderId: RULE }]) {
      expect([change, picksOtherClips({ ...saved, ...change }, saved)]).toEqual([change, true]);
    }
    const all = { ...saved, scope: "all" as const };
    expect(picksOtherClips({ ...all, folderId: null }, all)).toBe(false);
  });
});
