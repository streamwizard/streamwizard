import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { combinePermissions, DiscordPermission } from "@repo/discord-api/permissions";
import * as sentry from "@repo/sentry";
import * as clipFolders from "@repo/supabase/queries/clips/clips";
import * as rules from "@repo/supabase/queries/discord/servers/clips";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as serverSettings from "@repo/supabase/queries/discord/servers/settings";
import * as auth from "@/lib/auth";
import { env } from "@/lib/env";
import * as tracking from "@/lib/tracking/track";
import * as access from "@/server/discord/servers/access";
import { NOT_YOURS } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import * as lists from "@/server/workflows/discord-lists";
import { fakeDiscord } from "../../../test/fake-discord";

const USER = "user-1";
const GUILD = "500000000000000021";
const BOT = "500000000000000001";
const CHANNEL = "500000000000000031";
const OTHER_CHANNEL = "500000000000000032";
const VOICE = "500000000000000033";
const RULE = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const FOLDER = "5b2f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const { ViewChannel, SendMessages, EmbedLinks } = DiscordPermission;

Object.assign(env, { DISCORD_CLIENT_ID: BOT, DISCORD_BOT_TOKEN: "bot-token" });
process.env.DISCORD_BOT_TOKEN ??= "bot-token";

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const discord = fakeDiscord();
const signedIn = spyOn(auth, "tryAuthContext");
const check = spyOn(access, "checkDiscordServer");
const look = spyOn(lists, "lookAtServer");
const getFolders = spyOn(clipFolders, "getClipFolders");
const list = spyOn(rules, "listClipRules");
const get = spyOn(rules, "getClipRule");
const create = spyOn(rules, "createClipRule");
const update = spyOn(rules, "updateClipRule");
const remove = spyOn(rules, "deleteClipRule");
const clear = spyOn(problems, "clearProblems");
const save = spyOn(serverSettings, "updateServerSettings");
const refresh = spyOn(discordBot, "refreshServer");
const track = spyOn(tracking, "track");
const report = spyOn(sentry, "reportError");
const spies = [signedIn, check, look, getFolders, list, get, create, update, remove, clear, save, refresh, track, report];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  discord.restore();
  mock.module("next/cache", () => realCache);
});

const { deleteDiscordClipRule, saveDiscordClipRule, saveDiscordRecap } = await import("./clips");

const server = { guild_id: GUILD, user_id: USER, name: "Server", removed_at: null };
const SETTINGS = { guild_id: GUILD, clips_enabled: false, recap_enabled: false, recap_channel_id: null, recap_text: null };
const active = (settings: Partial<Record<keyof typeof SETTINGS, unknown>> = {}) =>
  ({ status: "active", server, settings: { ...SETTINGS, ...settings } }) as never;
const rule = (changed: object = {}) =>
  ({ id: RULE, guild_id: GUILD, enabled: true, channel_id: CHANNEL, scope: "all", folder_id: null, min_views: 0, text: "", ...changed }) as never;
const channelRules = (channelId: string) => `GET /channels/${channelId}/permissions/member/${BOT}`;
const may = (...permissions: bigint[]) => () => Response.json({ permissions: combinePermissions(permissions).toString() });
const refused = (error: string) => ({ success: false as const, error });
const nothingSaved = () => {
  for (const write of [create, update, remove, save, clear]) expect(write).not.toHaveBeenCalled();
};

const wanted = { guildId: GUILD, channelId: CHANNEL, scope: "all" as const, folderId: null, minViews: 0, text: "New clip!", sendToFollowers: true };

beforeEach(() => {
  for (const spy of spies) spy.mockReset();
  signedIn.mockResolvedValue({ user: { id: USER }, supabase: {}, broadcasterId: "1" } as never);
  check.mockResolvedValue(active());
  look.mockResolvedValue({
    status: "ready",
    lists: {
      readAt: 0,
      channels: [
        { id: CHANNEL, name: "clips", type: 0 },
        { id: OTHER_CHANNEL, name: "news", type: 5 },
        { id: VOICE, name: "Lounge", type: 2 },
      ],
      roles: [],
      whyNotGive: () => null,
    },
  } as never);
  getFolders.mockResolvedValue({ data: [{ id: FOLDER, name: "Best of", href: "Best%20of" }], error: null } as never);
  list.mockResolvedValue([]);
  get.mockResolvedValue(rule());
  create.mockResolvedValue(rule());
  update.mockResolvedValue(rule());
  save.mockImplementation(async (_, guildId, patch) => ({ ...SETTINGS, guild_id: guildId, ...patch }) as never);
  refresh.mockResolvedValue({ ok: true, data: { ok: true } });
  track.mockResolvedValue(undefined);
  report.mockReturnValue(undefined);
  discord.answer({ [channelRules(CHANNEL)]: may(ViewChannel, SendMessages, EmbedLinks), [channelRules(OTHER_CHANNEL)]: may(ViewChannel, SendMessages, EmbedLinks) });
});

describe("saveDiscordClipRule", () => {
  test("the first rule is saved for that server, and switches clips on", async () => {
    expect(await saveDiscordClipRule(wanted)).toEqual({ success: true, ruleId: RULE, switchedOn: true });
    expect(create.mock.calls[0]!.slice(1)).toEqual([
      GUILD,
      { channel_id: CHANNEL, scope: "all", folder_id: null, min_views: 0, text: "New clip!", send_to_followers: true },
    ]);
    expect(save.mock.calls.map((args) => args.slice(1))).toEqual([[GUILD, { clips_enabled: true }]]);
  });

  test("saving again leaves a switch they turned off alone", async () => {
    list.mockResolvedValue([rule()]);
    expect(await saveDiscordClipRule({ ...wanted, ruleId: RULE, minViews: 25 })).toEqual({ success: true, ruleId: RULE, switchedOn: false });
    expect(update.mock.calls[0]!.slice(1, 3)).toEqual([GUILD, RULE]);
    expect(update.mock.calls[0]![3]).toMatchObject({ min_views: 25 });
    expect(create).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  test("takes clips from one of their own folders only", async () => {
    const answer = await saveDiscordClipRule({ ...wanted, scope: "folder", folderId: FOLDER });
    expect(answer.success).toBe(true);
    expect(create.mock.calls[0]![2]).toMatchObject({ scope: "folder", folder_id: FOLDER });
    expect(getFolders.mock.calls[0]![1]).toBe(USER);

    create.mockClear();
    save.mockClear();
    const elsewhere = await saveDiscordClipRule({ ...wanted, scope: "folder", folderId: RULE });
    expect(elsewhere).toEqual(refused("That clip folder doesn't exist any more. Reload the page and pick another one."));
    nothingSaved();
  });

  test("every clip means no folder, whatever was picked before", async () => {
    await saveDiscordClipRule({ ...wanted, folderId: FOLDER });
    expect(create.mock.calls[0]![2]).toMatchObject({ scope: "all", folder_id: null });
  });

  test("saves nothing for a channel the bot can't use", async () => {
    const answers = [
      await saveDiscordClipRule({ ...wanted, channelId: "500000000000000099" }),
      await saveDiscordClipRule({ ...wanted, channelId: VOICE }),
    ];
    discord.but({ [channelRules(CHANNEL)]: may(ViewChannel, SendMessages) });
    answers.push(await saveDiscordClipRule(wanted));
    expect(answers.map((answer) => answer.success)).toEqual([false, false, false]);
    expect(answers[2]).toMatchObject({ error: expect.stringContaining("Embed Links") });
    nothingSaved();
  });

  test("says that Discord didn't answer, and not that the channel is gone", async () => {
    look.mockResolvedValue({ status: "not_answering" });
    expect(await saveDiscordClipRule(wanted)).toMatchObject({ success: false, error: expect.stringContaining("Discord didn't answer") });
    nothingSaved();
  });

  test("a new text goes in while Discord is away or the old channel is gone, and a problem stays", async () => {
    list.mockResolvedValue([rule()]);
    look.mockResolvedValue({ status: "not_answering" });
    expect((await saveDiscordClipRule({ ...wanted, ruleId: RULE, text: "Look at this" })).success).toBe(true);
    expect(update.mock.calls[0]![3]).toMatchObject({ text: "Look at this" });
    expect(clear).not.toHaveBeenCalled();
  });

  test("another channel or folder is a fresh start for that rule's problems", async () => {
    list.mockResolvedValue([rule()]);
    await saveDiscordClipRule({ ...wanted, ruleId: RULE, channelId: OTHER_CHANNEL });
    list.mockResolvedValue([rule({ scope: "folder", folder_id: null })]);
    await saveDiscordClipRule({ ...wanted, ruleId: RULE, scope: "folder", folderId: FOLDER });
    expect(clear.mock.calls.map((args) => args[1])).toEqual([
      { guildId: GUILD, feature: "clips", subjectId: RULE },
      { guildId: GUILD, feature: "clips", subjectId: RULE },
    ]);
  });

  test("changes no rule that isn't one of this server", async () => {
    const answer = await saveDiscordClipRule({ ...wanted, ruleId: RULE });
    expect(answer).toEqual(refused("This rule was deleted in the meantime. Reload the page to see what's left."));
    expect(list.mock.calls[0]![1]).toBe(GUILD);
    nothingSaved();
  });

  test("a full plan says how many it allows", async () => {
    list.mockResolvedValue([rule({ id: FOLDER })]);
    create.mockRejectedValue({ code: "23514", message: "discord limit reached: max_clip_rules", details: "1" });
    expect(await saveDiscordClipRule(wanted)).toEqual(refused("Your plan allows 1 of these, and you're using all of them."));
    expect(save).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  test("when the switch can't go on there is no half of it: saving again does both", async () => {
    save.mockRejectedValueOnce(new Error("connection refused"));
    expect(await saveDiscordClipRule(wanted)).toEqual(refused("Couldn't save that. Try again in a minute."));
    expect(create).not.toHaveBeenCalled();
    expect(await saveDiscordClipRule(wanted)).toEqual({ success: true, ruleId: RULE, switchedOn: true });
  });

  test("names what is missing in the form, and takes nothing it doesn't know", async () => {
    const answers = await Promise.all(
      [
        { ...wanted, channelId: "" },
        { ...wanted, scope: "folder" as const, folderId: null },
        { ...wanted, minViews: 1.5 },
        { ...wanted, text: "a".repeat(1501) },
      ].map(saveDiscordClipRule),
    );
    expect(answers).toEqual([
      refused("Pick the channel the clips go to."),
      refused("Pick the folder the clips come from."),
      refused("Fill in a whole number of views, from 0 to 1,000,000."),
      refused("The text can be 1500 characters at most."),
    ]);
    expect((await saveDiscordClipRule({ ...wanted, post_from: "2020-01-01" } as never)).success).toBe(false);
    expect(check).not.toHaveBeenCalled();
  });
});

describe("deleteDiscordClipRule", () => {
  const input = { guildId: GUILD, ruleId: RULE };

  test("the switch goes off with the last rule", async () => {
    check.mockResolvedValue(active({ clips_enabled: true }));
    expect(await deleteDiscordClipRule(input)).toEqual({ success: true });
    expect(remove.mock.calls[0]!.slice(1)).toEqual([GUILD, RULE]);
    expect(save.mock.calls.map((args) => args.slice(1))).toEqual([[GUILD, { clips_enabled: false }]]);
  });

  test("and stays as it is while another rule is left", async () => {
    check.mockResolvedValue(active({ clips_enabled: true }));
    list.mockResolvedValue([rule({ id: FOLDER })]);
    expect(await deleteDiscordClipRule(input)).toEqual({ success: true });
    expect(save).not.toHaveBeenCalled();
  });

  test("a rule that is gone already is fine, and a server that isn't theirs isn't", async () => {
    get.mockResolvedValue(null);
    expect(await deleteDiscordClipRule(input)).toEqual({ success: true });
    expect(remove).not.toHaveBeenCalled();
    check.mockResolvedValue({ status: "not_found" });
    expect(await deleteDiscordClipRule(input)).toEqual(refused(NOT_YOURS));
  });
});

describe("saveDiscordRecap", () => {
  const recap = { guildId: GUILD, channelId: CHANNEL, text: "Thanks for watching {streamer}" };

  test("the first time also switches it on", async () => {
    expect(await saveDiscordRecap(recap)).toEqual({ success: true, switchedOn: true });
    expect(save.mock.calls[0]!.slice(1)).toEqual([
      GUILD,
      { recap_channel_id: CHANNEL, recap_text: "Thanks for watching {streamer}", recap_enabled: true },
    ]);
    expect(refresh.mock.calls).toEqual([[GUILD, { switchedOn: ["recap"] }]]);
  });

  test("after that the switch is theirs, and another channel clears the old one's problems", async () => {
    check.mockResolvedValue(active({ recap_channel_id: CHANNEL }));
    expect(await saveDiscordRecap(recap)).toEqual({ success: true, switchedOn: false });
    expect(clear).not.toHaveBeenCalled();
    expect(await saveDiscordRecap({ ...recap, channelId: OTHER_CHANNEL })).toEqual({ success: true, switchedOn: false });
    expect(save.mock.calls[1]![2]).toEqual({ recap_channel_id: OTHER_CHANNEL, recap_text: "Thanks for watching {streamer}" });
    expect(clear.mock.calls.map((args) => args[1])).toEqual([{ guildId: GUILD, feature: "recap" }]);
  });

  test("needs a channel of this server where the bot can post", async () => {
    expect(await saveDiscordRecap({ ...recap, channelId: "" })).toEqual(refused("Pick the channel the recap goes to."));
    discord.but({ [channelRules(CHANNEL)]: may(ViewChannel) });
    expect(await saveDiscordRecap(recap)).toMatchObject({ success: false, error: expect.stringContaining("Send Messages") });
    nothingSaved();
  });
});
