import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as invites from "@repo/supabase/queries/discord/servers/invites";
import * as inviteExtras from "@repo/supabase/queries/discord/servers/invite-extras";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as roleRules from "@repo/supabase/queries/discord/servers/role-rules";
import { ActionError } from "@/lib/action-error";
import * as auth from "@/lib/auth";
import { linksFull } from "@/lib/discord/invites/extras";
import { ROLE_FROM_TWITCH } from "@/lib/discord/welcome/join-role";
import { env } from "@/lib/env";
import * as tracking from "@/lib/tracking/track";
import * as access from "@/server/discord/servers/access";
import { NOT_YOURS } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import * as ids from "@/server/discord/servers/checked-ids";
import { maySend, resetSends } from "@/server/discord/servers/send-limit";
import * as lists from "@/server/workflows/discord-lists";
import { fakeDiscord } from "../../../test/fake-discord";

const USER = "user-1";
const GUILD = "500000000000000021";
const CHANNEL = "500000000000000031";
const VOICE = "500000000000000033";
const ROLE = "500000000000000041";
const MAKE = `POST /channels/${CHANNEL}/invites`;

Object.assign(env, { DISCORD_CLIENT_ID: "500000000000000001", DISCORD_BOT_TOKEN: "bot-token" });
process.env.DISCORD_BOT_TOKEN ??= "bot-token";

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const discord = fakeDiscord();
const signedIn = spyOn(auth, "tryAuthContext");
const check = spyOn(access, "checkDiscordServer");
const look = spyOn(lists, "lookAtServer");
const name = spyOn(invites, "nameInviteLink");
const save = spyOn(invites, "saveInviteLink");
const getLink = spyOn(invites, "getInviteLink");
const listExtras = spyOn(inviteExtras, "listInviteExtras");
const saveExtras = spyOn(inviteExtras, "saveInviteExtras");
const role = spyOn(ids, "checkRoleToGive");
const rules = spyOn(roleRules, "listRoleRules");
const clear = spyOn(problems, "clearProblems");
const refresh = spyOn(discordBot, "refreshServer");
const track = spyOn(tracking, "track");
const report = spyOn(sentry, "reportError");
const spies = [signedIn, check, look, name, save, getLink, listExtras, saveExtras, role, rules, clear, refresh, track, report];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  discord.restore();
  mock.module("next/cache", () => realCache);
});

const { createDiscordInviteLink, saveDiscordInvite } = await import("./invites");

const active = (invites_enabled = true) =>
  ({ status: "active", server: { guild_id: GUILD, user_id: USER, name: "Server" }, settings: { guild_id: GUILD, invites_enabled, welcome_message: null, live_role_id: null } }) as never;
const made = { code: "abc123", uses: 0, max_uses: 0, inviter: { id: "500000000000000001" }, created_at: "2026-12-24T12:00:00Z", expires_at: null };
const failure = (status: number, code: number) => () => Response.json({ code, message: "no" }, { status });

beforeEach(() => {
  resetSends();
  for (const spy of spies) spy.mockReset();
  signedIn.mockResolvedValue({ user: { id: USER }, supabase: {}, broadcasterId: "1" } as never);
  check.mockResolvedValue(active());
  const channels = [
    { id: CHANNEL, name: "welcome", type: 0 },
    { id: VOICE, name: "Lounge", type: 2 },
  ];
  look.mockResolvedValue({ status: "ready", lists: { readAt: 0, channels, roles: [], whyNotGive: () => null } } as never);
  name.mockResolvedValue(true);
  save.mockResolvedValue(undefined as never);
  getLink.mockResolvedValue({ code: "abc123", source: "discord", gone_at: null } as never);
  listExtras.mockResolvedValue([]);
  saveExtras.mockResolvedValue(undefined);
  rules.mockResolvedValue([]);
  clear.mockResolvedValue(undefined);
  refresh.mockResolvedValue({ ok: true, data: { ok: true } });
  track.mockResolvedValue(undefined);
  report.mockReturnValue(undefined);
  discord.answer({ [MAKE]: () => Response.json(made) });
});

describe("saveDiscordInvite", () => {
  const plain = { guildId: GUILD, code: "abc123", name: "  Instagram bio ", roleId: null, welcomeText: "" };
  const wanted = { ...plain, roleId: ROLE, welcomeText: " Hi {user}, from Instagram? " };
  const saved = { code: "abc123", name: null, roleId: ROLE, welcomeText: "Hi {user}, from Instagram?", isGone: false };
  const refusal = (error: string) => ({ success: false, error: expect.stringContaining(error) });

  test("names a link of that server, and an empty name takes it away", async () => {
    expect(await saveDiscordInvite(plain)).toEqual({ success: true, botKnows: true });
    expect(await saveDiscordInvite({ ...plain, name: "  " })).toEqual({ success: true, botKnows: true });
    expect(name.mock.calls.map((args) => args.slice(1))).toEqual([
      [GUILD, "abc123", "Instagram bio"],
      [GUILD, "abc123", null],
    ]);
    // Nothing the bot has to know.
    for (const spy of [saveExtras, refresh, clear]) expect(spy).not.toHaveBeenCalled();
  });

  test("saves a role and a text, tells the bot, and forgets what was wrong with the old role", async () => {
    refresh.mockResolvedValue({ ok: false, error: "away" } as never);
    expect(await saveDiscordInvite(wanted)).toEqual({ success: true, botKnows: false });
    expect(saveExtras.mock.calls[0]!.slice(1)).toEqual([GUILD, { code: "abc123", roleId: ROLE, welcomeText: "Hi {user}, from Instagram?" }]);
    expect(role.mock.calls[0]![1]).toBe(ROLE);
    expect(clear.mock.calls[0]![1]).toEqual({ guildId: GUILD, feature: "invites", subjectId: "abc123" });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("a role that was saved before isn't checked again, and both can be taken off", async () => {
    listExtras.mockResolvedValue([saved]);
    expect(await saveDiscordInvite({ ...wanted, welcomeText: "Hello" })).toMatchObject({ success: true });
    expect(role).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(await saveDiscordInvite(plain)).toMatchObject({ success: true });
    expect(saveExtras.mock.lastCall!.slice(1)).toEqual([GUILD, { code: "abc123", roleId: null, welcomeText: null }]);
  });

  test("refuses a role the bot can't give, or that it gives for something on Twitch", async () => {
    role.mockRejectedValueOnce(new ActionError("The bot can't give that role."));
    expect(await saveDiscordInvite(wanted)).toMatchObject(refusal("can't give that role"));
    rules.mockResolvedValue([{ role_id: ROLE }] as never);
    expect(await saveDiscordInvite(wanted)).toEqual({ success: false, error: ROLE_FROM_TWITCH });
    expect(saveExtras).not.toHaveBeenCalled();
    expect(name).not.toHaveBeenCalled();
  });

  test("refuses a text that doesn't fit once a name is in it", async () => {
    expect(await saveDiscordInvite({ ...plain, welcomeText: `{user}${"x".repeat(4090)}` })).toMatchObject(refusal("long name"));
    expect((await saveDiscordInvite({ ...plain, welcomeText: "x".repeat(4097) })).success).toBe(false);
    expect(saveExtras).not.toHaveBeenCalled();
  });

  test("a link of a voice channel and one that is gone get nothing, but keep their name", async () => {
    getLink.mockResolvedValue({ source: "voice", gone_at: null } as never);
    expect(await saveDiscordInvite(wanted)).toMatchObject(refusal("voice channel"));
    getLink.mockResolvedValue({ source: "discord", gone_at: "2026-12-01T00:00:00Z" } as never);
    expect(await saveDiscordInvite(wanted)).toMatchObject(refusal("doesn't work any more"));
    listExtras.mockResolvedValue([{ ...saved, isGone: true }]);
    expect(await saveDiscordInvite(wanted)).toMatchObject({ success: true });
    expect(saveExtras).not.toHaveBeenCalled();
  });

  test("says how many links the plan allows once they are used up", async () => {
    saveExtras.mockRejectedValue({ code: "23514", message: "discord limit reached: max_invite_extras", details: "10" });
    expect(await saveDiscordInvite(wanted)).toEqual({ success: false, error: linksFull(10) });
    expect(name).not.toHaveBeenCalled();
  });

  test("says so when the link isn't in that server's list", async () => {
    getLink.mockResolvedValue(null);
    expect(await saveDiscordInvite(wanted)).toMatchObject(refusal("isn't in our list any more"));
    expect(saveExtras).not.toHaveBeenCalled();
  });

  test("changes nothing for a wrong name, a wrong code or somebody else's server", async () => {
    for (const wrong of [{ name: "x".repeat(61) }, { code: "../abc" }, { roleId: "admin" }, { extra: true }]) {
      expect((await saveDiscordInvite({ ...wanted, ...wrong })).success).toBe(false);
    }
    check.mockResolvedValue({ status: "not_found" } as never);
    expect(await saveDiscordInvite(wanted)).toEqual({ success: false, error: NOT_YOURS });
    expect(name).not.toHaveBeenCalled();
    expect(saveExtras).not.toHaveBeenCalled();
  });
});

describe("createDiscordInviteLink", () => {
  const wanted = { guildId: GUILD, channelId: CHANNEL, name: "TikTok" };

  test("makes a link in Discord and saves it with its name, as one of ours", async () => {
    expect(await createDiscordInviteLink(wanted)).toEqual({ success: true, code: "abc123", named: true });
    expect(discord.asked()).toEqual([MAKE]);
    expect(save.mock.calls[0]!.slice(1)).toEqual([
      GUILD,
      expect.objectContaining({ code: "abc123", uses: 0, channelId: CHANNEL, expiresAt: null }),
      { source: "dashboard", name: "TikTok" },
    ]);
  });

  test("makes none when a lot was sent to this server already", async () => {
    while (maySend(GUILD));
    expect(await createDiscordInviteLink(wanted)).toMatchObject({ success: false, error: expect.stringContaining("sent a lot to this server") });
    expect(discord.asked()).toEqual([]);
  });

  test("still gives the link when only its name couldn't be saved", async () => {
    const down = new Error("connection refused");
    save.mockRejectedValue(down);
    expect(await createDiscordInviteLink(wanted)).toEqual({ success: true, code: "abc123", named: false });
    expect(report.mock.calls[0]!.slice(0, 2)).toEqual([down, "discord.invites.save"]);
  });

  test("makes nothing while the counting is off, without a name, or for a channel that isn't theirs", async () => {
    const answers = [
      await createDiscordInviteLink({ ...wanted, name: " " }),
      await createDiscordInviteLink({ ...wanted, channelId: "500000000000000099" }),
      await createDiscordInviteLink({ ...wanted, channelId: VOICE }),
    ];
    check.mockResolvedValue(active(false));
    answers.push(await createDiscordInviteLink(wanted));
    expect(answers.map(({ success }) => success)).toEqual([false, false, false, false]);
    expect(discord.asked()).toEqual([]);
    expect(save).not.toHaveBeenCalled();
  });

  test("doesn't call a channel gone when Discord didn't answer", async () => {
    look.mockResolvedValue({ status: "not_answering" } as never);
    const answer = await createDiscordInviteLink(wanted);
    expect(answer).toMatchObject({ success: false, error: expect.stringContaining("didn't answer") });
    expect(discord.asked()).toEqual([]);
  });

  test("says what to do when Discord refuses", async () => {
    discord.answer({ [MAKE]: failure(403, 50013) });
    expect(await createDiscordInviteLink(wanted)).toMatchObject({ success: false, error: expect.stringContaining("Create Invite") });
    discord.answer({ [MAKE]: failure(400, 30016) });
    expect(await createDiscordInviteLink(wanted)).toMatchObject({ success: false, error: expect.stringContaining("as many invite links as Discord allows") });
    expect(save).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });
});
