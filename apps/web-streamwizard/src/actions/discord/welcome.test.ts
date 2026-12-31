import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import { createMessage } from "@repo/discord-message";
import * as builtMessages from "@repo/supabase/queries/discord/built-messages";
import * as schedules from "@repo/supabase/queries/discord/servers/message-schedules";
import * as inviteExtras from "@repo/supabase/queries/discord/servers/invite-extras";
import * as roleRules from "@repo/supabase/queries/discord/servers/role-rules";
import * as serverSettings from "@repo/supabase/queries/discord/servers/settings";
import { ActionError } from "@/lib/action-error";
import * as auth from "@/lib/auth";
import { ROLE_FROM_TWITCH } from "@/lib/discord/welcome/join-role";
import { env } from "@/lib/env";
import { DEFAULT_BOOST } from "@/lib/discord/welcome/boost";
import { DEFAULT_LEAVE } from "@/lib/discord/welcome/leave";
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
const RULES = "aaaaaaaa-0000-0000-0000-000000000001";

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const signedIn = spyOn(auth, "tryAuthContext");
const check = spyOn(access, "checkDiscordServer");
const channel = spyOn(ids, "checkPostChannel");
const role = spyOn(ids, "checkRoleToGive");
const rules = spyOn(roleRules, "listRoleRules");
const listExtras = spyOn(inviteExtras, "listInviteExtras");
const save = spyOn(serverSettings, "updateServerSettings");
const refresh = spyOn(discordBot, "refreshServer");
const post = spyOn(discordBot, "testWelcome");
const postLeave = spyOn(discordBot, "testLeave");
const postBoost = spyOn(discordBot, "testBoost");
const publish = spyOn(discordBot, "publishMessage");
const getMessage = spyOn(builtMessages, "getBuiltMessage");
const create = spyOn(builtMessages, "createBuiltMessage");
const saveDraft = spyOn(builtMessages, "saveBuiltMessageDraft");
const listTimes = spyOn(schedules, "listMessageSchedules");
const track = spyOn(tracking, "track");
const report = spyOn(sentry, "reportError");
const spies = [signedIn, check, channel, role, rules, listExtras, save, refresh, post, postLeave, postBoost, publish, getMessage, create, saveDraft, listTimes, track, report];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  mock.module("next/cache", () => realCache);
});

const { pickDiscordRules, saveDiscordBoost, saveDiscordJoinRole, saveDiscordLeave, saveDiscordWelcome, startDiscordRules, testDiscordBoost, testDiscordLeave, testDiscordWelcome } = await import("./welcome");

const SETTINGS = {
  guild_id: GUILD,
  welcome_enabled: false,
  welcome_channel_id: null,
  welcome_message: null,
  boost_enabled: false,
  boost_channel_id: null,
  boost_message: null,
  leave_enabled: false,
  leave_channel_id: null,
  leave_message: null,
  join_role_enabled: false,
  join_role_id: null,
  live_role_id: null,
  rules_message_id: null,
  join_role_after_rules: false,
  rules_button_text: null,
};
const active = (settings: Partial<Record<keyof typeof SETTINGS, unknown>> = {}, name = "Cozy") =>
  ({ status: "active", server: { guild_id: GUILD, user_id: USER, name }, settings: { ...SETTINGS, ...settings } }) as never;
const refused = (error: string) => ({ success: false as const, error });
const wanted = { guildId: GUILD, channelId: CHANNEL, message: DEFAULT_WELCOME, texts: [] as string[] };
const wantedRole = { guildId: GUILD, roleId: ROLE, afterRules: false, buttonText: "" };
const design = createMessage([{ type: "embed", title: "Rules", description: "Be kind.", color: 0, fields: [], footer: "" }]);
/** The rules, as they are in Discord unless something else is said. */
const rulesRow = (more: object = {}) =>
  ({ id: RULES, guild_id: GUILD, name: "Rules", draft: design, draft_channel_id: CHANNEL, published: design, channel_id: CHANNEL, message_ids: ["9"], ...more }) as never;
/** What the settings are after every save. */
const settingsNow = () => Object.assign({}, ...save.mock.calls.map(([, , patch]) => patch)) as Record<string, unknown>;

beforeEach(() => {
  resetSends();
  for (const spy of spies) spy.mockReset();
  signedIn.mockResolvedValue({ user: { id: USER }, supabase: {}, broadcasterId: "1" } as never);
  check.mockResolvedValue(active());
  rules.mockResolvedValue([]);
  listExtras.mockResolvedValue([]);
  save.mockImplementation(async (_, guildId, patch) => ({ ...SETTINGS, guild_id: guildId, ...patch }) as never);
  refresh.mockResolvedValue({ ok: true, data: { ok: true } });
  publish.mockResolvedValue({ ok: true, data: {} } as never);
  getMessage.mockResolvedValue(rulesRow());
  create.mockResolvedValue(RULES);
  saveDraft.mockResolvedValue(true);
  listTimes.mockResolvedValue([]);
  track.mockResolvedValue(undefined);
  report.mockReturnValue(undefined);
});

describe("saveDiscordWelcome", () => {
  test("refuses a message that an invite link's own text doesn't fit in, except of a link that is gone", async () => {
    const link = { code: "abc", name: "Instagram", roleId: null, welcomeText: `{server}${"x".repeat(4090)}`, isGone: false };
    check.mockResolvedValue(active({}, "A server with a long name"));
    listExtras.mockResolvedValue([link]);
    expect(await saveDiscordWelcome(wanted)).toMatchObject({ success: false, error: expect.stringContaining('invite link "Instagram" doesn\'t fit') });
    expect(save).not.toHaveBeenCalled();
    listExtras.mockResolvedValue([{ ...link, isGone: true }, { ...link, welcomeText: null }]);
    expect(await saveDiscordWelcome(wanted)).toMatchObject({ success: true });
  });

  test("saves the message and its channel, leaves the role alone, and tells the bot", async () => {
    expect(await saveDiscordWelcome(wanted)).toEqual({ success: true, botKnows: true, switchedOn: true });
    // The first channel also switches it on.
    expect(save.mock.calls.map((args) => args.slice(1))).toEqual([[GUILD, { welcome_channel_id: CHANNEL, welcome_message: DEFAULT_WELCOME, welcome_texts: [], welcome_enabled: true }]]);
    expect(channel.mock.calls[0]!.slice(1)).toEqual([CHANNEL, ["EmbedLinks", "AttachFiles"]]);
    expect(role).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("saves nothing when Discord has no such channel", async () => {
    channel.mockRejectedValue(new ActionError("no channel"));
    expect(await saveDiscordWelcome(wanted)).toEqual(refused("no channel"));
    expect(save).not.toHaveBeenCalled();
  });

  test("the text can be changed while a channel that was saved before is gone", async () => {
    channel.mockRejectedValue(new ActionError("no channel"));
    check.mockResolvedValue(active({ welcome_channel_id: CHANNEL }));
    expect((await saveDiscordWelcome(wanted)).success).toBe(true);
  });

  test("a message that is switched on keeps its channel", async () => {
    check.mockResolvedValue(active({ welcome_enabled: true, welcome_channel_id: CHANNEL }));
    expect(await saveDiscordWelcome({ ...wanted, channelId: null })).toMatchObject({ error: expect.stringContaining("Pick a channel") });
    expect(save).not.toHaveBeenCalled();
    check.mockResolvedValue(active({ welcome_channel_id: CHANNEL }));
    expect((await saveDiscordWelcome({ ...wanted, channelId: null })).success).toBe(true);
  });

  test("a message that gets too long with the server's name is refused with the reason", async () => {
    const embed = DEFAULT_WELCOME.elements.find(({ type }) => type === "embed");
    const message = { ...DEFAULT_WELCOME, elements: [{ ...embed!, title: "{server}".repeat(4) }] } as typeof DEFAULT_WELCOME;
    expect((await saveDiscordWelcome({ ...wanted, message })).success).toBe(true);
    save.mockClear();
    check.mockResolvedValue(active({}, "A".repeat(100)));
    expect(await saveDiscordWelcome({ ...wanted, message })).toMatchObject({ success: false, error: expect.stringContaining("long name") });
    expect(save).not.toHaveBeenCalled();
  });

  test("a banner's picture has to be from the media library of whoever has the server", async () => {
    const cdn = env.NEXT_PUBLIC_ASSET_CDN_URL;
    Object.assign(env, { NEXT_PUBLIC_ASSET_CDN_URL: "https://cdn.example" });
    const withPicture = (userId: string) =>
      ({ ...DEFAULT_WELCOME, elements: [{ id: "b", type: "banner", text: "Hi", image: { url: `https://cdn.example/assets/${userId}/a.png` } }] }) as typeof DEFAULT_WELCOME;
    try {
      expect(await saveDiscordWelcome({ ...wanted, message: withPicture("9") })).toMatchObject({ error: expect.stringContaining("isn't in your media library") });
      expect(save).not.toHaveBeenCalled();
      expect((await saveDiscordWelcome({ ...wanted, message: withPicture(USER) })).success).toBe(true);
    } finally {
      Object.assign(env, { NEXT_PUBLIC_ASSET_CDN_URL: cdn });
    }
  });

  test("saves more texts, and says which one can't be used", async () => {
    expect((await saveDiscordWelcome({ ...wanted, texts: [" Hey {user} ", "Hi"] })).success).toBe(true);
    expect(settingsNow()).toMatchObject({ welcome_texts: ["Hey {user}", "Hi"] });
    save.mockClear();
    expect(await saveDiscordWelcome({ ...wanted, texts: ["Hi", "Hi {usr}"] })).toMatchObject({ error: expect.stringMatching(/^Text 3: \{usr\}/) });
    expect(await saveDiscordWelcome({ ...wanted, texts: [" "] })).toMatchObject({ error: expect.stringContaining("texts is empty") });
    expect(await saveDiscordWelcome({ ...wanted, texts: Array(6).fill("Hi") })).toMatchObject({ error: expect.stringContaining("6 texts at most") });
    expect(save).not.toHaveBeenCalled();
  });

  test("changes nothing in somebody else's server", async () => {
    check.mockResolvedValue({ status: "not_found" } as never);
    expect(await saveDiscordWelcome(wanted)).toEqual(refused(NOT_YOURS));
    expect(save).not.toHaveBeenCalled();
  });
});

describe("saveDiscordJoinRole", () => {
  test("saves the role, leaves the message alone, and tells the bot", async () => {
    expect(await saveDiscordJoinRole(wantedRole)).toEqual({ success: true, botKnows: true, switchedOn: true });
    // The first role also switches it on.
    expect(save.mock.calls.map((args) => args.slice(1))).toEqual([
      [GUILD, { join_role_id: ROLE, join_role_after_rules: false, rules_button_text: null, join_role_enabled: true }],
    ]);
    expect(publish).not.toHaveBeenCalled();
    expect(role.mock.calls[0]![1]).toBe(ROLE);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("saves nothing when the bot may not give the role", async () => {
    role.mockRejectedValue(new ActionError("no role"));
    expect(await saveDiscordJoinRole(wantedRole)).toEqual(refused("no role"));
    expect(save).not.toHaveBeenCalled();
  });

  test("a role that comes from Twitch doesn't go to everybody", async () => {
    rules.mockResolvedValue([{ role_id: ROLE }] as never);
    expect(await saveDiscordJoinRole(wantedRole)).toEqual(refused(ROLE_FROM_TWITCH));
    rules.mockResolvedValue([]);
    check.mockResolvedValue(active({ live_role_id: ROLE }));
    expect(await saveDiscordJoinRole(wantedRole)).toEqual(refused(ROLE_FROM_TWITCH));
    expect(save).not.toHaveBeenCalled();
  });

  test("a role that is switched on stays picked", async () => {
    check.mockResolvedValue(active({ join_role_enabled: true, join_role_id: ROLE }));
    expect(await saveDiscordJoinRole({ ...wantedRole, roleId: null })).toMatchObject({ error: expect.stringContaining("Pick a role") });
    expect(save).not.toHaveBeenCalled();
    check.mockResolvedValue(active({ join_role_id: ROLE }));
    expect((await saveDiscordJoinRole({ ...wantedRole, roleId: null })).success).toBe(true);
  });

  test("changes nothing in somebody else's server", async () => {
    check.mockResolvedValue({ status: "not_found" } as never);
    expect(await saveDiscordJoinRole(wantedRole)).toEqual(refused(NOT_YOURS));
    expect(save).not.toHaveBeenCalled();
  });
});

describe("a role that waits for the rules", () => {
  const waiting = { join_role_id: ROLE, join_role_enabled: true, rules_message_id: RULES, join_role_after_rules: true };
  const afterRules = { ...wantedRole, afterRules: true };
  const NO = { ok: false, reason: "unreachable", error: "The bot didn't answer." } as const;

  test("puts the button under the rules, with the text they picked", async () => {
    check.mockResolvedValue(active({ rules_message_id: RULES }));
    expect(await saveDiscordJoinRole({ ...afterRules, buttonText: " Akkoord " })).toMatchObject({ success: true });
    expect(settingsNow()).toMatchObject({ join_role_after_rules: true, rules_button_text: "Akkoord", join_role_enabled: true });
    expect(publish.mock.calls).toEqual([[GUILD, RULES, { channelId: CHANNEL }]]);
  });

  test("everything is as it was when the bot can't confirm the button", async () => {
    publish.mockResolvedValue(NO as never);
    check.mockResolvedValue(active({ rules_message_id: RULES }));
    expect(await saveDiscordJoinRole(afterRules)).toMatchObject({ success: false, error: expect.stringContaining("couldn't put the button under your rules") });
    // It was never on, so nobody gets a role without agreeing either.
    expect(settingsNow()).toMatchObject({ join_role_after_rules: false, join_role_enabled: false });

    save.mockClear();
    check.mockResolvedValue(active({ ...waiting, join_role_after_rules: false }));
    await saveDiscordJoinRole(afterRules);
    expect(settingsNow()).toMatchObject({ join_role_after_rules: false, join_role_enabled: true });
  });

  test("a new text that fails keeps the old button, unless that is gone too", async () => {
    publish.mockResolvedValue(NO as never);
    check.mockResolvedValue(active({ ...waiting, rules_button_text: "OK" }));
    await saveDiscordJoinRole({ ...afterRules, buttonText: "Yes" });
    expect(settingsNow()).toMatchObject({ join_role_after_rules: true, rules_button_text: "OK" });

    getMessage.mockResolvedValueOnce(rulesRow()).mockResolvedValue(rulesRow({ published: null }));
    await saveDiscordJoinRole({ ...afterRules, buttonText: "Yes" });
    expect(settingsNow()).toMatchObject({ join_role_after_rules: false });
  });

  test("isn't possible while Discord doesn't show the rules as they are saved", async () => {
    check.mockResolvedValue(active({ rules_message_id: RULES }));
    for (const rules of [rulesRow({ message_ids: [], published: null, channel_id: null }), rulesRow({ published: createMessage([]) }), null as never]) {
      getMessage.mockResolvedValue(rules);
      expect(await saveDiscordJoinRole(afterRules)).toMatchObject({ error: expect.stringContaining("Post them on the Rules page") });
    }
    expect(save).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  test("right away again takes the button off, and counts when that fails", async () => {
    publish.mockResolvedValue(NO as never);
    check.mockResolvedValue(active(waiting));
    expect((await saveDiscordJoinRole(wantedRole)).success).toBe(true);
    expect(settingsNow()).toMatchObject({ join_role_after_rules: false });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  test("another role doesn't post the rules again", async () => {
    check.mockResolvedValue(active({ ...waiting, join_role_id: "500000000000000042" }));
    expect((await saveDiscordJoinRole(afterRules)).success).toBe(true);
    expect(publish).not.toHaveBeenCalled();
  });
});

describe("the rules", () => {
  const first = { guildId: GUILD, channelId: CHANNEL, message: design };

  test("are made by the first save, and nothing goes to Discord", async () => {
    expect(await startDiscordRules(first)).toEqual({ success: true, refused: null, id: RULES } as never);
    expect(create.mock.calls[0]!.slice(1)).toEqual([GUILD, { name: "Rules", draft: design }]);
    expect(saveDraft.mock.calls[0]!.slice(1)).toMatchObject([GUILD, RULES, { draft_channel_id: CHANNEL }]);
    expect(settingsNow()).toEqual({ rules_message_id: RULES });
    expect(publish).not.toHaveBeenCalled();
  });

  test("aren't made twice, or for a channel the bot can't post in", async () => {
    channel.mockRejectedValue(new ActionError("no channel"));
    expect(await startDiscordRules(first)).toEqual({ success: true, refused: { field: "channel", text: "no channel" } } as never);
    check.mockResolvedValue(active({ rules_message_id: RULES }));
    expect((await startDiscordRules(first)).success).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  test("can be a message of this server that has no set times", async () => {
    expect(await pickDiscordRules({ guildId: GUILD, messageId: RULES })).toEqual({ success: true });
    expect(getMessage.mock.calls[0]!.slice(1)).toEqual([GUILD, RULES]);
    expect(settingsNow()).toEqual({ rules_message_id: RULES, join_role_after_rules: false });

    save.mockClear();
    listTimes.mockResolvedValue([{ message_id: RULES }] as never);
    expect((await pickDiscordRules({ guildId: GUILD, messageId: RULES })).success).toBe(false);
    getMessage.mockResolvedValue(null);
    expect((await pickDiscordRules({ guildId: GUILD, messageId: RULES })).success).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  test("the button goes off a message that isn't the rules any more", async () => {
    check.mockResolvedValue(active({ rules_message_id: RULES, join_role_after_rules: true }));
    expect(await pickDiscordRules({ guildId: GUILD, messageId: null })).toEqual({ success: true });
    expect(settingsNow()).toEqual({ rules_message_id: null, join_role_after_rules: false });
    expect(publish.mock.calls).toEqual([[GUILD, RULES, { channelId: CHANNEL }]]);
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

describe("the leave message", () => {
  const wantedLeave = { guildId: GUILD, channelId: CHANNEL, message: DEFAULT_LEAVE, texts: ["Bye {name}"] };

  test("is saved in its own settings, and the first channel switches it on", async () => {
    expect(await saveDiscordLeave(wantedLeave)).toEqual({ success: true, botKnows: true, switchedOn: true });
    expect(settingsNow()).toEqual({ leave_channel_id: CHANNEL, leave_message: DEFAULT_LEAVE, leave_texts: ["Bye {name}"], leave_enabled: true });
  });

  test("keeps its channel while it is on, and can't mention who left", async () => {
    check.mockResolvedValue(active({ leave_enabled: true, leave_channel_id: CHANNEL }));
    expect(await saveDiscordLeave({ ...wantedLeave, channelId: null })).toEqual(refused("Pick a channel, or switch the leave message off first."));
    expect(await saveDiscordLeave({ ...wantedLeave, message: DEFAULT_WELCOME })).toMatchObject({ success: false });
    expect(save).not.toHaveBeenCalled();
  });

  test("a test posts this one, and not before something is saved", async () => {
    expect((await testDiscordLeave({ guildId: GUILD })).success).toBe(false);
    check.mockResolvedValue(active({ leave_channel_id: CHANNEL, leave_message: DEFAULT_LEAVE }));
    postLeave.mockResolvedValue({ ok: true, data: { ok: true, channelId: CHANNEL } });
    expect(await testDiscordLeave({ guildId: GUILD })).toEqual({ success: true });
    expect(postLeave.mock.calls).toEqual([[GUILD]]);
    expect(post).not.toHaveBeenCalled();
  });
});

describe("the boost message", () => {
  test("is saved in its own settings, and the first channel switches it on", async () => {
    expect(await saveDiscordBoost({ guildId: GUILD, channelId: CHANNEL, message: DEFAULT_BOOST, texts: [] })).toEqual({ success: true, botKnows: true, switchedOn: true });
    expect(settingsNow()).toEqual({ boost_channel_id: CHANNEL, boost_message: DEFAULT_BOOST, boost_texts: [], boost_enabled: true });
  });

  test("a test posts this one", async () => {
    check.mockResolvedValue(active({ boost_channel_id: CHANNEL, boost_message: DEFAULT_BOOST }));
    postBoost.mockResolvedValue({ ok: true, data: { ok: true, channelId: CHANNEL } });
    expect(await testDiscordBoost({ guildId: GUILD })).toEqual({ success: true });
    expect(postBoost.mock.calls).toEqual([[GUILD]]);
  });
});
