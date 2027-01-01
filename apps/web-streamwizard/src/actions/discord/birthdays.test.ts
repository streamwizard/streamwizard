import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import { createMessage } from "@repo/discord-message";
import { DEFAULT_BIRTHDAY } from "@repo/discord-message/birthday";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as roleRules from "@repo/supabase/queries/discord/servers/role-rules";
import * as serverSettings from "@repo/supabase/queries/discord/servers/settings";
import { ActionError } from "@/lib/action-error";
import * as auth from "@/lib/auth";
import { env } from "@/lib/env";
import * as tracking from "@/lib/tracking/track";
import * as access from "@/server/discord/servers/access";
import { NOT_YOURS } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import * as ids from "@/server/discord/servers/checked-ids";
import { resetSends } from "@/server/discord/servers/send-limit";
import { fakeDiscord } from "../../../test/fake-discord";

const USER = "user-1";
const GUILD = "500000000000000021";
const CHANNEL = "500000000000000031";
const ROLE = "500000000000000041";
Object.assign(env, { DISCORD_CLIENT_ID: "500000000000000001", DISCORD_BOT_TOKEN: "bot-token" });

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const discord = fakeDiscord();
const signedIn = spyOn(auth, "tryAuthContext");
const check = spyOn(access, "checkDiscordServer");
const channel = spyOn(ids, "checkPostChannel");
const role = spyOn(ids, "checkRoleToGive");
const rules = spyOn(roleRules, "listRoleRules");
const clear = spyOn(problems, "clearProblems");
const save = spyOn(serverSettings, "updateServerSettings");
const refresh = spyOn(discordBot, "refreshServer");
const post = spyOn(discordBot, "testBirthday");
const track = spyOn(tracking, "track");
const report = spyOn(sentry, "reportError");
const spies = [signedIn, check, channel, role, rules, clear, save, refresh, post, track, report];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  discord.restore();
  mock.module("next/cache", () => realCache);
});
const { makeBirthdayRole, saveDiscordBirthdays, testDiscordBirthday } = await import("./birthdays");

const SETTINGS = { guild_id: GUILD, birthdays_enabled: false, birthday_channel_id: null, birthday_role_id: null, live_role_id: null, join_role_id: null };
const active = (settings: Partial<Record<keyof typeof SETTINGS, unknown>> = {}) =>
  ({ status: "active", server: { guild_id: GUILD, user_id: USER, name: "Cozy" }, settings: { ...SETTINGS, ...settings } }) as never;
const wanted = {
  guildId: GUILD,
  channelId: CHANNEL as string | null,
  message: DEFAULT_BIRTHDAY,
  hour: 10,
  timeZone: "Europe/Amsterdam",
  ping: true,
  roleId: null as string | null,
  list: false,
  serverYears: false,
};
const saying = (description: string) => createMessage([{ type: "embed", title: "", description, color: 0, fields: [], footer: "" }]);

beforeEach(() => {
  resetSends();
  for (const spy of spies) spy.mockReset();
  signedIn.mockResolvedValue({ user: { id: USER }, supabase: {}, broadcasterId: "1" } as never);
  check.mockResolvedValue(active());
  rules.mockResolvedValue([]);
  save.mockImplementation(async (_, guildId, patch) => ({ ...SETTINGS, guild_id: guildId, ...patch }) as never);
  refresh.mockResolvedValue({ ok: true, data: { ok: true } });
  post.mockResolvedValue({ ok: true, data: { ok: true, channelId: CHANNEL } } as never);
  discord.calls.length = 0;
});

test("saves everything, and the first channel switches it on", async () => {
  expect(await saveDiscordBirthdays({ ...wanted, list: true })).toEqual({ success: true, botKnows: true, switchedOn: true });
  expect(save.mock.calls[0]!.slice(1)).toEqual([
    GUILD,
    {
      birthday_channel_id: CHANNEL,
      birthday_message: DEFAULT_BIRTHDAY,
      birthday_hour: 10,
      birthday_time_zone: "Europe/Amsterdam",
      birthday_ping: true,
      birthday_role_id: null,
      birthday_list: true,
      birthday_server_years: false,
      birthdays_enabled: true,
    },
  ]);
  save.mockClear();
  // Somebody who switched it off keeps it off.
  check.mockResolvedValue(active({ birthday_channel_id: CHANNEL }));
  expect(await saveDiscordBirthdays(wanted)).toMatchObject({ success: true, switchedOn: false });
  expect(save.mock.calls[0]![2]).not.toHaveProperty("birthdays_enabled");
});

test("switched on it keeps its channel", async () => {
  check.mockResolvedValue(active({ birthdays_enabled: true, birthday_channel_id: CHANNEL }));
  expect(await saveDiscordBirthdays({ ...wanted, channelId: null })).toMatchObject({ error: expect.stringContaining("switch birthdays off") });
  expect(save).not.toHaveBeenCalled();
});

test("a message has to say whose birthday it is, and has no buttons that give something", async () => {
  expect(await saveDiscordBirthdays({ ...wanted, message: saying("Happy birthday!") })).toMatchObject({ error: expect.stringContaining("{birthdays}") });
  expect((await saveDiscordBirthdays({ ...wanted, message: saying("Happy birthday {birthdays}!") })).success).toBe(true);
  const withRole = createMessage([
    { type: "embed", title: "", description: "{birthdays}", color: 0, fields: [], footer: "" },
    { type: "buttons", buttons: [{ kind: "role", label: "Role", roleId: ROLE, style: "primary" }] },
  ]);
  expect(await saveDiscordBirthdays({ ...wanted, message: withRole })).toMatchObject({ error: expect.stringContaining("Take the others out") });
});

test("a time that isn't on the clock, or a place without one, is refused", async () => {
  expect((await saveDiscordBirthdays({ ...wanted, hour: 24 })).success).toBe(false);
  expect((await saveDiscordBirthdays({ ...wanted, timeZone: "Mars/Olympus" })).success).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

test("the role is one the bot may give, and gives for nothing else", async () => {
  role.mockRejectedValueOnce(new ActionError("too high"));
  expect(await saveDiscordBirthdays({ ...wanted, roleId: ROLE })).toEqual({ success: false, error: "too high" });
  for (const [settings, ruleRole] of [[{ live_role_id: ROLE }], [{ join_role_id: ROLE }], [{}, ROLE]] as const) {
    check.mockResolvedValue(active(settings));
    rules.mockResolvedValue(ruleRole ? ([{ role_id: ruleRole }] as never) : []);
    expect(await saveDiscordBirthdays({ ...wanted, roleId: ROLE })).toMatchObject({ error: expect.stringContaining("comes off after a day") });
  }
  expect(save).not.toHaveBeenCalled();

  check.mockResolvedValue(active());
  rules.mockResolvedValue([]);
  expect((await saveDiscordBirthdays({ ...wanted, roleId: ROLE })).success).toBe(true);
  expect(clear).toHaveBeenCalledTimes(1);
  // One that didn't change isn't looked up again.
  role.mockClear();
  check.mockResolvedValue(active({ birthday_role_id: ROLE }));
  await saveDiscordBirthdays({ ...wanted, roleId: ROLE });
  expect(role).not.toHaveBeenCalled();
});

test("a test needs a saved channel, and says what the bot says", async () => {
  expect(await testDiscordBirthday({ guildId: GUILD })).toMatchObject({ success: false, error: expect.stringContaining("Pick a channel") });
  expect(post).not.toHaveBeenCalled();
  check.mockResolvedValue(active({ birthday_channel_id: CHANNEL }));
  expect(await testDiscordBirthday({ guildId: GUILD })).toEqual({ success: true });
  post.mockResolvedValue({ ok: false, error: "The bot can't post there." } as never);
  expect(await testDiscordBirthday({ guildId: GUILD })).toEqual({ success: false, error: "The bot can't post there." });
});

test("makes a role that may do nothing, and only in their own server", async () => {
  const MAKE = `POST /guilds/${GUILD}/roles`;
  discord.answer({ [MAKE]: () => Response.json({ id: ROLE, name: "Birthday" }) });
  expect(await makeBirthdayRole({ guildId: GUILD })).toEqual({ success: true, id: ROLE, name: "Birthday" });
  expect(discord.calls.map(({ json }) => json)).toMatchObject([{ name: "Birthday", permissions: "0", hoist: true, mentionable: false }]);
  discord.answer({ [MAKE]: () => Response.json({ code: 50013, message: "Missing Permissions" }, { status: 403 }) });
  expect(await makeBirthdayRole({ guildId: GUILD })).toMatchObject({ error: expect.stringContaining("Manage Roles") });
  discord.calls.length = 0;
  check.mockResolvedValue({ status: "not_found" } as never);
  expect(await makeBirthdayRole({ guildId: GUILD })).toEqual({ success: false, error: NOT_YOURS });
  expect(discord.calls).toEqual([]);
});
