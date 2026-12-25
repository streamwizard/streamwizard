import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as roleRules from "@repo/supabase/queries/discord/servers/role-rules";
import * as serverSettings from "@repo/supabase/queries/discord/servers/settings";
import { ActionError } from "@/lib/action-error";
import * as auth from "@/lib/auth";
import { ROLE_FROM_TWITCH } from "@/lib/discord/welcome/join-role";
import { DEFAULT_WELCOME } from "@/lib/discord/welcome/message";
import * as tracking from "@/lib/tracking/track";
import * as access from "@/server/discord/servers/access";
import { resetSends } from "@/server/discord/servers/send-limit";
import { NOT_YOURS } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import * as ids from "@/server/discord/servers/checked-ids";

const USER = "user-1";
const GUILD = "500000000000000021";
const CHANNEL = "500000000000000031";
const ROLE = "500000000000000041";

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const signedIn = spyOn(auth, "tryAuthContext");
const check = spyOn(access, "checkDiscordServer");
const channel = spyOn(ids, "checkPostChannel");
const role = spyOn(ids, "checkRoleToGive");
const rules = spyOn(roleRules, "listRoleRules");
const save = spyOn(serverSettings, "updateServerSettings");
const refresh = spyOn(discordBot, "refreshServer");
const post = spyOn(discordBot, "testWelcome");
const track = spyOn(tracking, "track");
const report = spyOn(sentry, "reportError");
const spies = [signedIn, check, channel, role, rules, save, refresh, post, track, report];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  mock.module("next/cache", () => realCache);
});

const { saveDiscordWelcome, testDiscordWelcome } = await import("./welcome");

const SETTINGS = {
  guild_id: GUILD,
  welcome_enabled: false,
  welcome_channel_id: null,
  welcome_message: null,
  join_role_enabled: false,
  join_role_id: null,
  live_role_id: null,
};
const active = (settings: Partial<Record<keyof typeof SETTINGS, unknown>> = {}, name = "Cozy") =>
  ({ status: "active", server: { guild_id: GUILD, user_id: USER, name }, settings: { ...SETTINGS, ...settings } }) as never;
const refused = (error: string) => ({ success: false as const, error });
const wanted = { guildId: GUILD, channelId: CHANNEL, message: DEFAULT_WELCOME, roleId: ROLE };

beforeEach(() => {
  resetSends();
  for (const spy of spies) spy.mockReset();
  signedIn.mockResolvedValue({ user: { id: USER }, supabase: {}, broadcasterId: "1" } as never);
  check.mockResolvedValue(active());
  rules.mockResolvedValue([]);
  save.mockImplementation(async (_, guildId, patch) => ({ ...SETTINGS, guild_id: guildId, ...patch }) as never);
  refresh.mockResolvedValue({ ok: true, data: { ok: true } });
  track.mockResolvedValue(undefined);
  report.mockReturnValue(undefined);
});

describe("saveDiscordWelcome", () => {
  test("saves the message, its channel and the role, and tells the bot", async () => {
    expect(await saveDiscordWelcome(wanted)).toEqual({ success: true, botKnows: true });
    expect(save.mock.calls.map((args) => args.slice(1))).toEqual([
      [GUILD, { welcome_channel_id: CHANNEL, welcome_message: DEFAULT_WELCOME, join_role_id: ROLE }],
    ]);
    expect(channel.mock.calls[0]!.slice(1)).toEqual([CHANNEL, ["EmbedLinks"]]);
    expect(role.mock.calls[0]![1]).toBe(ROLE);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("saves nothing when Discord has no such channel, or the bot may not give the role", async () => {
    channel.mockRejectedValue(new ActionError("no channel"));
    expect(await saveDiscordWelcome(wanted)).toEqual(refused("no channel"));
    channel.mockReset();
    role.mockRejectedValue(new ActionError("no role"));
    expect(await saveDiscordWelcome(wanted)).toEqual(refused("no role"));
    expect(save).not.toHaveBeenCalled();
  });

  test("the text can be changed while a channel or role that was saved before is gone", async () => {
    channel.mockRejectedValue(new ActionError("no channel"));
    role.mockRejectedValue(new ActionError("no role"));
    check.mockResolvedValue(active({ welcome_channel_id: CHANNEL, join_role_id: ROLE }));
    expect((await saveDiscordWelcome(wanted)).success).toBe(true);
  });

  test("a role that comes from Twitch doesn't go to everybody", async () => {
    rules.mockResolvedValue([{ role_id: ROLE }] as never);
    expect(await saveDiscordWelcome(wanted)).toEqual(refused(ROLE_FROM_TWITCH));
    rules.mockResolvedValue([]);
    check.mockResolvedValue(active({ live_role_id: ROLE }));
    expect(await saveDiscordWelcome(wanted)).toEqual(refused(ROLE_FROM_TWITCH));
    expect(save).not.toHaveBeenCalled();
  });

  test("what is switched on keeps its channel and its role", async () => {
    check.mockResolvedValue(active({ welcome_enabled: true, welcome_channel_id: CHANNEL, join_role_enabled: true, join_role_id: ROLE }));
    expect(await saveDiscordWelcome({ ...wanted, channelId: null })).toMatchObject({ error: expect.stringContaining("Pick a channel") });
    expect(await saveDiscordWelcome({ ...wanted, roleId: null })).toMatchObject({ error: expect.stringContaining("Pick a role") });
    expect(save).not.toHaveBeenCalled();
    check.mockResolvedValue(active({ welcome_channel_id: CHANNEL, join_role_id: ROLE }));
    expect((await saveDiscordWelcome({ ...wanted, channelId: null, roleId: null })).success).toBe(true);
  });

  test("a message that gets too long with the server's name is refused with the reason", async () => {
    const [embed] = DEFAULT_WELCOME.elements;
    const message = { ...DEFAULT_WELCOME, elements: [{ ...embed!, title: "{server}".repeat(4) }] } as typeof DEFAULT_WELCOME;
    expect((await saveDiscordWelcome({ ...wanted, message })).success).toBe(true);
    save.mockClear();
    check.mockResolvedValue(active({}, "A".repeat(100)));
    expect(await saveDiscordWelcome({ ...wanted, message })).toMatchObject({ success: false, error: expect.stringContaining("long name") });
    expect(save).not.toHaveBeenCalled();
  });

  test("changes nothing in somebody else's server", async () => {
    check.mockResolvedValue({ status: "not_found" } as never);
    expect(await saveDiscordWelcome(wanted)).toEqual(refused(NOT_YOURS));
    expect(save).not.toHaveBeenCalled();
  });
});

describe("testDiscordWelcome", () => {
  test("has the bot post what is saved", async () => {
    check.mockResolvedValue(active({ welcome_channel_id: CHANNEL, welcome_message: DEFAULT_WELCOME }));
    post.mockResolvedValue({ ok: true, data: { ok: true, channelId: CHANNEL } });
    expect(await testDiscordWelcome({ guildId: GUILD })).toEqual({ success: true });
    expect(post.mock.calls).toEqual([[GUILD]]);
  });

  test("passes on what the bot says", async () => {
    check.mockResolvedValue(active({ welcome_channel_id: CHANNEL, welcome_message: DEFAULT_WELCOME }));
    post.mockResolvedValue({ ok: false, reason: "refused", code: "channel", error: "The channel is gone." });
    expect(await testDiscordWelcome({ guildId: GUILD })).toEqual(refused("The channel is gone."));
  });

  test("only so many tests reach the channel, also when they are sent at once", async () => {
    check.mockResolvedValue(active({ welcome_channel_id: CHANNEL, welcome_message: DEFAULT_WELCOME }));
    post.mockResolvedValue({ ok: true, data: { ok: true, channelId: CHANNEL } });
    const answers = await Promise.all(Array.from({ length: 100 }, () => testDiscordWelcome({ guildId: GUILD })));
    expect(post).toHaveBeenCalledTimes(answers.filter(({ success }) => success).length);
    expect(post.mock.calls.length).toBeLessThan(50);
    expect(answers.at(-1)).toMatchObject({ success: false, error: expect.stringContaining("sent a lot to this server") });
  });

  test("asks the bot nothing before a channel and a message are saved", async () => {
    expect((await testDiscordWelcome({ guildId: GUILD })).success).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });
});
