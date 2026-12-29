import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as rules from "@repo/supabase/queries/discord/servers/role-rules";
import type { DiscordRoleRule } from "@repo/supabase/queries/discord/servers/role-rules";
import * as serverSettings from "@repo/supabase/queries/discord/servers/settings";
import * as viewers from "@repo/supabase/queries/discord/servers/viewers";
import * as users from "@repo/supabase/queries/users/user";
import * as auth from "@/lib/auth";
import * as twitch from "@/lib/discord/roles/rewards";
import * as access from "@/server/discord/servers/access";
import { discordBot } from "@/server/discord/servers/bot";
import { maySend, resetSends } from "@/server/discord/servers/send-limit";
import * as lists from "@/server/workflows/discord-lists";

const USER = "user-1";
const GUILD = "500000000000000021";
const [SUBS, OTHER, MODS, TOO_HIGH, GONE] = ["500000000000000041", "500000000000000042", "500000000000000043", "500000000000000044", "500000000000000045"];
const [CHANNEL, VOICE] = ["500000000000000031", "500000000000000032"];
const RULE = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const REWARD = "5b2f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const ELSEWHERE = "6c3f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";

const refreshed: unknown[][] = [];
const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: (...args: unknown[]) => void refreshed.push(args) }));
const signedIn = spyOn(auth, "tryAuthContext");
const check = spyOn(access, "checkDiscordServer");
const look = spyOn(lists, "lookAtServer");
const list = spyOn(rules, "listRoleRules");
const get = spyOn(rules, "getRoleRule");
const create = spyOn(rules, "createRoleRule");
const update = spyOn(rules, "updateRoleRule");
const remove = spyOn(rules, "deleteRoleRule");
const clear = spyOn(problems, "clearProblems");
const lookAgain = spyOn(viewers, "rescheduleViewerChecks");
const save = spyOn(serverSettings, "updateServerSettings");
const getLink = spyOn(users, "getTwitchLinkByUserId");
const getRewards = spyOn(twitch, "loadChannelRewards");
const refresh = spyOn(discordBot, "refreshServer");
const placePanel = spyOn(discordBot, "placeLinkPanel");
const report = spyOn(sentry, "reportError");
const spies = [signedIn, check, look, list, get, create, update, remove, clear, lookAgain, save, getLink, getRewards, refresh, placePanel, report];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  mock.module("next/cache", () => realCache);
});

const { addDiscordRewardRole, changeDiscordRewardRole, placeDiscordLinkMessage, removeDiscordRewardRole, saveDiscordLiveRole, saveDiscordTwitchRoles } =
  await import("./roles");

const SETTINGS = { guild_id: GUILD, live_role_enabled: true, live_role_id: SUBS };
const refused = (error: unknown) => ({ success: false as const, error }) as never;
/** The rules in the database, of this server and of another one. */
let saved: DiscordRoleRule[] = [];
const rule = (changed: Partial<DiscordRoleRule>) =>
  ({ id: RULE, guild_id: GUILD, kind: "subscriber", sub_tier: null, reward_id: null, reward_title: null, role_id: SUBS, grant_days: null, ...changed }) as DiscordRoleRule;
const rewardRule = (changed: Partial<DiscordRoleRule> = {}) => rule({ kind: "reward", reward_id: REWARD, reward_title: "Be a VIP", grant_days: 30, ...changed });
const inDatabase = () => saved.map(({ kind, sub_tier, role_id }) => [kind, sub_tier, role_id]);
const nothingSaved = () => {
  for (const write of [create, update, remove, save, clear]) expect(write).not.toHaveBeenCalled();
};

beforeEach(() => {
  resetSends();
  for (const spy of spies) spy.mockReset();
  refreshed.length = 0;
  saved = [];
  signedIn.mockResolvedValue({ user: { id: USER }, supabase: {}, broadcasterId: "77" } as never);
  check.mockResolvedValue({ status: "active", server: { guild_id: GUILD, user_id: USER }, settings: SETTINGS } as never);
  look.mockResolvedValue({
    status: "ready",
    lists: {
      readAt: 0,
      channels: [
        { id: CHANNEL, name: "welcome", type: 0 },
        { id: VOICE, name: "Lounge", type: 2 },
      ],
      roles: [SUBS, OTHER, MODS, TOO_HIGH].map((id) => ({ id, name: id })),
      whyNotGive: (id: string, { forModerators = false } = {}) =>
        id === GONE ? "missing" : id === TOO_HIGH ? "too_high" : id === MODS && !forModerators ? "dangerous" : null,
    },
  } as never);
  const mine = (guildId: string, id: string) => saved.find((row) => row.guild_id === guildId && row.id === id) ?? null;
  list.mockImplementation(async (_, guildId) => saved.filter((row) => row.guild_id === guildId));
  get.mockImplementation(async (_, guildId, id) => mine(guildId, id));
  create.mockImplementation(async (_, guildId, input) => {
    const row = rule({ id: `new-${saved.length}`, guild_id: guildId, ...input });
    if (saved.some((other) => other.guild_id === guildId && other.kind === row.kind && other.sub_tier === row.sub_tier && other.reward_id === row.reward_id)) return null;
    saved.push(row);
    return row;
  });
  update.mockImplementation(async (_, guildId, id, patch) => {
    const row = mine(guildId, id);
    return row && Object.assign(row, patch);
  });
  remove.mockImplementation(async (_, guildId, id) => {
    saved = saved.filter((row) => row.guild_id !== guildId || row.id !== id);
  });
  clear.mockResolvedValue(undefined);
  lookAgain.mockResolvedValue(undefined);
  save.mockImplementation(async (_, guildId, patch) => ({ ...SETTINGS, guild_id: guildId, ...patch }) as never);
  getLink.mockResolvedValue({ twitch_scopes: ["channel:read:redemptions"] } as never);
  getRewards.mockResolvedValue({ status: "ready", rewards: [{ id: REWARD, title: "Be a VIP" }] });
  refresh.mockResolvedValue({ ok: true, data: { ok: true } });
  placePanel.mockImplementation(async (_, { channelId }) => ({ ok: true, data: { channelId } }) as never);
  report.mockReturnValue(undefined);
});

describe("saveDiscordTwitchRoles", () => {
  test("adds, changes and removes the rows that were sent, and leaves the rest alone", async () => {
    saved = [
      rule({ id: "a" }),
      rule({ id: "b", kind: "vip", role_id: OTHER }),
      rule({ id: "c", kind: "follower", role_id: OTHER }),
      rule({ id: "d", sub_tier: "3000", role_id: OTHER }),
    ];
    const answer = await saveDiscordTwitchRoles({ guildId: GUILD, roles: { subscriber: OTHER, vip: null, tier_1: SUBS } });
    expect(answer).toEqual({ success: true });
    expect(inDatabase()).toEqual([
      ["subscriber", null, OTHER],
      ["follower", null, OTHER],
      ["subscriber", "3000", OTHER],
      ["subscriber", "1000", SUBS],
    ]);
    expect(clear.mock.calls.map((args) => args[1])).toEqual([{ guildId: GUILD, feature: "twitch_roles", subjectId: "a" }]);
    expect(refreshed).toEqual([[`/dashboard/discord/${GUILD}`, "layout"]]);
  });

  test("everybody who is connected is looked at again right away", async () => {
    await saveDiscordTwitchRoles({ guildId: GUILD, roles: { follower: SUBS } });
    expect(lookAgain.mock.calls.map((args) => args[1])).toEqual([GUILD]);
    expect(Math.abs(lookAgain.mock.calls[0]![2].getTime() - Date.now())).toBeLessThan(5_000);
  });

  test("one role the bot can't give, and nothing of it is saved", async () => {
    saved = [rule({ kind: "vip", role_id: OTHER })];
    const before = inDatabase();
    const answer = await saveDiscordTwitchRoles({ guildId: GUILD, roles: { follower: SUBS, vip: TOO_HIGH } });
    expect(answer).toEqual(refused(expect.stringMatching(/^VIPs: The bot can't give that role\./)));
    expect(inDatabase()).toEqual(before);
    nothingSaved();
  });

  test("a role that may moderate is for the Twitch mods only", async () => {
    expect(await saveDiscordTwitchRoles({ guildId: GUILD, roles: { moderator: MODS } })).toEqual({ success: true });
    for (const slot of ["follower", "subscriber", "vip", "tier_2"] as const) {
      expect(await saveDiscordTwitchRoles({ guildId: GUILD, roles: { [slot]: MODS } })).toEqual(refused(expect.stringContaining("can't give that role")));
    }
    expect(inDatabase()).toEqual([["moderator", null, MODS]]);
  });

  test("a role that is saved already isn't checked again, so the others can still be changed", async () => {
    saved = [rule({ role_id: TOO_HIGH }), rule({ id: "b", kind: "vip", role_id: SUBS })];
    expect(await saveDiscordTwitchRoles({ guildId: GUILD, roles: { subscriber: TOO_HIGH, vip: null } })).toEqual({ success: true });
    expect(inDatabase()).toEqual([["subscriber", null, TOO_HIGH]]);
    expect(look).not.toHaveBeenCalled();
  });

  test("Discord doesn't answer: that is what it says, and nothing is saved", async () => {
    look.mockResolvedValue({ status: "not_answering" } as never);
    const answer = await saveDiscordTwitchRoles({ guildId: GUILD, roles: { follower: SUBS } });
    expect(answer).toEqual(refused(expect.stringContaining("Discord didn't answer")));
    nothingSaved();
  });

  test("the same row made somewhere else in the meantime isn't saved over", async () => {
    create.mockResolvedValue(null);
    expect(await saveDiscordTwitchRoles({ guildId: GUILD, roles: { follower: SUBS } })).toEqual(refused(expect.stringContaining("Reload the page")));
  });

  test("a save that stops halfway shows the page what is saved", async () => {
    create.mockRejectedValueOnce(new Error("down"));
    const answer = await saveDiscordTwitchRoles({ guildId: GUILD, roles: { follower: SUBS } });
    expect(answer).toEqual(refused(expect.stringContaining("Couldn't save all of it")));
    expect(refreshed).toHaveLength(1);
    expect(report).toHaveBeenCalledTimes(1);
  });

  test("no unknown rows and no made-up role ids", async () => {
    expect(await saveDiscordTwitchRoles({ guildId: GUILD, roles: { reward: SUBS } as never })).toMatchObject({ success: false });
    expect(await saveDiscordTwitchRoles({ guildId: GUILD, roles: { follower: "not-an-id" } })).toMatchObject({ success: false });
    nothingSaved();
  });
});

describe("addDiscordRewardRole", () => {
  const wanted = { guildId: GUILD, rewardId: REWARD, roleId: SUBS, days: 7 };

  test("saves the reward under the name Twitch has for it, on the channel of this account", async () => {
    expect(await addDiscordRewardRole(wanted)).toEqual({ success: true });
    expect(getRewards.mock.calls).toEqual([["77", ["channel:read:redemptions"]]]);
    expect(create.mock.calls.map((args) => args.slice(1))).toEqual([
      [GUILD, { kind: "reward", reward_id: REWARD, reward_title: "Be a VIP", role_id: SUBS, grant_days: 7 }],
    ]);
  });

  test("a role without an end has no days", async () => {
    await addDiscordRewardRole({ ...wanted, days: null });
    expect(create.mock.calls[0]![2]).toMatchObject({ grant_days: null });
  });

  test.each([0, 366, 1.5])("%p days is no number of days", async (days) => {
    expect(await addDiscordRewardRole({ ...wanted, days })).toEqual(refused("Fill in a whole number of days, from 1 to 365."));
    nothingSaved();
  });

  test("a reward that isn't on their channel is refused", async () => {
    expect(await addDiscordRewardRole({ ...wanted, rewardId: ELSEWHERE })).toEqual(refused(expect.stringContaining("isn't on your channel")));
    nothingSaved();
  });

  test.each(["needs_twitch", "not_affiliate", "not_answering"] as const)("%s: says why there are no rewards, and saves nothing", async (status) => {
    getRewards.mockResolvedValue({ status });
    expect(await addDiscordRewardRole(wanted)).toEqual(refused(twitch.REWARDS_UNREAD[status]));
    nothingSaved();
  });

  test("a second role for one reward is refused by name", async () => {
    saved = [rewardRule()];
    expect(await addDiscordRewardRole(wanted)).toEqual(refused(expect.stringContaining('"Be a VIP" gives a role in this server already')));
    expect(saved).toHaveLength(1);
  });

  test("one more than the plan allows is refused by the database, and says so", async () => {
    create.mockRejectedValue({ code: "23514", message: "discord limit reached: max_reward_roles", details: "2" });
    expect(await addDiscordRewardRole(wanted)).toEqual(refused("Your plan allows 2 of these, and you're using all of them."));
    expect(report).not.toHaveBeenCalled();
  });

  test("a role that may moderate can't be bought", async () => {
    expect(await addDiscordRewardRole({ ...wanted, roleId: MODS })).toEqual(refused(expect.stringContaining("can't give that role")));
    nothingSaved();
  });
});

describe("changeDiscordRewardRole", () => {
  const wanted = { guildId: GUILD, ruleId: RULE, roleId: OTHER, days: null };

  test("changes the role and the days", async () => {
    saved = [rewardRule()];
    expect(await changeDiscordRewardRole(wanted)).toEqual({ success: true });
    expect(saved[0]).toMatchObject({ role_id: OTHER, grant_days: null, reward_id: REWARD });
  });

  test("only the days: the role stays, also when the bot can't give it now", async () => {
    saved = [rewardRule({ role_id: TOO_HIGH })];
    expect(await changeDiscordRewardRole({ ...wanted, roleId: TOO_HIGH, days: 5 })).toEqual({ success: true });
    expect(saved[0]).toMatchObject({ role_id: TOO_HIGH, grant_days: 5 });
  });

  test("not a rule of another server, and not a rule that isn't about a reward", async () => {
    saved = [rewardRule({ guild_id: "500000000000000022" }), rule({ id: ELSEWHERE })];
    expect(await changeDiscordRewardRole(wanted)).toMatchObject({ success: false });
    expect(await changeDiscordRewardRole({ ...wanted, ruleId: ELSEWHERE })).toMatchObject({ success: false });
    nothingSaved();
  });
});

describe("removeDiscordRewardRole", () => {
  test("removes it, and is fine when it's gone already", async () => {
    saved = [rewardRule()];
    expect(await removeDiscordRewardRole({ guildId: GUILD, ruleId: RULE })).toEqual({ success: true });
    expect(saved).toEqual([]);
    expect(await removeDiscordRewardRole({ guildId: GUILD, ruleId: RULE })).toEqual({ success: true });
  });

  test("not a rule of another server, and not a rule that isn't about a reward", async () => {
    saved = [rewardRule({ guild_id: "500000000000000022" }), rule({ id: ELSEWHERE })];
    await removeDiscordRewardRole({ guildId: GUILD, ruleId: RULE });
    expect(await removeDiscordRewardRole({ guildId: GUILD, ruleId: ELSEWHERE })).toMatchObject({ success: false });
    expect(saved).toHaveLength(2);
  });
});

describe("saveDiscordLiveRole", () => {
  test("saves the role, forgets what was wrong with the old one, and tells the bot", async () => {
    expect(await saveDiscordLiveRole({ guildId: GUILD, roleId: OTHER })).toEqual({ success: true, botKnows: true });
    expect(save.mock.calls.map((args) => args.slice(1))).toEqual([[GUILD, { live_role_id: OTHER }]]);
    expect(clear.mock.calls.map((args) => args[1])).toEqual([{ guildId: GUILD, feature: "live_role" }]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("the first role also switches it on", async () => {
    check.mockResolvedValue({ status: "active", server: { guild_id: GUILD, user_id: USER }, settings: { ...SETTINGS, live_role_enabled: false, live_role_id: null }, limits: {} } as never);
    await saveDiscordLiveRole({ guildId: GUILD, roleId: OTHER });
    expect(save.mock.calls[0]![2]).toMatchObject({ live_role_id: OTHER, live_role_enabled: true });
  });

  test("no role: the switch goes off with it", async () => {
    await saveDiscordLiveRole({ guildId: GUILD, roleId: null });
    expect(save.mock.calls[0]![2]).toEqual({ live_role_id: null, live_role_enabled: false });
  });

  test("a role the bot can't give isn't saved", async () => {
    expect(await saveDiscordLiveRole({ guildId: GUILD, roleId: TOO_HIGH })).toEqual(refused(expect.stringContaining("can't give that role")));
    nothingSaved();
  });

  test("saved, but the bot couldn't be reached", async () => {
    refresh.mockResolvedValue({ ok: false, code: "unreachable", error: "Down." } as never);
    expect(await saveDiscordLiveRole({ guildId: GUILD, roleId: OTHER })).toEqual({ success: true, botKnows: false });
  });
});

describe("placeDiscordLinkMessage", () => {
  test("posts it in a channel, and takes it away again", async () => {
    expect(await placeDiscordLinkMessage({ guildId: GUILD, channelId: CHANNEL })).toEqual({ success: true, channelId: CHANNEL });
    expect(await placeDiscordLinkMessage({ guildId: GUILD, channelId: null })).toEqual({ success: true, channelId: null });
    expect(placePanel.mock.calls).toEqual([
      [GUILD, { channelId: CHANNEL }],
      [GUILD, { channelId: null }],
    ]);
  });

  test("doesn't post again when a lot was sent to this server already, and can still be taken away", async () => {
    while (maySend(GUILD));
    expect(await placeDiscordLinkMessage({ guildId: GUILD, channelId: CHANNEL })).toMatchObject({
      success: false,
      error: expect.stringContaining("sent a lot to this server"),
    });
    expect(placePanel).not.toHaveBeenCalled();
    expect((await placeDiscordLinkMessage({ guildId: GUILD, channelId: null })).success).toBe(true);
  });

  test("what the bot says about the channel reaches the streamer, and the page is read again", async () => {
    placePanel.mockResolvedValue({ ok: false, code: "missing_permission", error: "I can't post in #welcome." } as never);
    expect(await placeDiscordLinkMessage({ guildId: GUILD, channelId: CHANNEL })).toEqual(refused("I can't post in #welcome."));
    expect(refreshed).toHaveLength(1);
  });

  test("the bot isn't asked for a channel of another server, or one without messages", async () => {
    for (const channelId of ["500000000000000099", VOICE]) {
      expect(await placeDiscordLinkMessage({ guildId: GUILD, channelId })).toMatchObject({ success: false });
    }
    expect(placePanel).not.toHaveBeenCalled();
  });
});
