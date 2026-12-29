import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { combinePermissions, DiscordPermission } from "@repo/discord-api/permissions";
import { buildLiveAlert, liveAlertInput, sampleAlertFacts } from "@repo/discord-message/alerts";
import * as sentry from "@repo/sentry";
import * as alerts from "@repo/supabase/queries/discord/servers/alerts";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as serverSettings from "@repo/supabase/queries/discord/servers/settings";
import { TwitchApi } from "@repo/twitch-api";
import * as auth from "@/lib/auth";
import { env } from "@/lib/env";
import * as tracking from "@/lib/tracking/track";
import { resetLookupLimits } from "@/lib/twitch/lookup-limits";
import { maySend, resetSends } from "@/server/discord/servers/send-limit";
import * as access from "@/server/discord/servers/access";
import { discordBot } from "@/server/discord/servers/bot";
import * as lists from "@/server/workflows/discord-lists";
import { fakeDiscord } from "../../../test/fake-discord";

const USER = "user-1";
const ACCOUNT = "500000000000000009";
const GUILD = "500000000000000021";
const BOT = "500000000000000001";
const CHANNEL = "500000000000000031";
const OTHER_CHANNEL = "500000000000000032";
const VOICE = "500000000000000033";
const OPEN_ROLE = "500000000000000041";
const CLOSED_ROLE = "500000000000000042";
const ALERT = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const OWN = "1001";
const FRIEND = "2002";
const { ViewChannel, SendMessages, MentionEveryone } = DiscordPermission;

Object.assign(env, { DISCORD_CLIENT_ID: BOT, DISCORD_BOT_TOKEN: "bot-token" });
process.env.DISCORD_BOT_TOKEN ??= "bot-token";

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const discord = fakeDiscord();
// The same spy: fakeDiscord() doesn't keep what was in a message.
const requests = spyOn(globalThis, "fetch");
const signedIn = spyOn(auth, "tryAuthContext");
const check = spyOn(access, "checkDiscordServer");
const look = spyOn(lists, "lookAtServer");
const twitch = spyOn(Object.getPrototypeOf(new TwitchApi().search) as TwitchApi["search"], "lookupUser");
const list = spyOn(alerts, "listAlertTargets");
const get = spyOn(alerts, "getAlertTarget");
const create = spyOn(alerts, "createAlertTarget");
const update = spyOn(alerts, "updateAlertTarget");
const remove = spyOn(alerts, "deleteAlertTarget");
const clear = spyOn(problems, "clearProblems");
const save = spyOn(serverSettings, "updateServerSettings");
const refresh = spyOn(discordBot, "refreshServer");
const track = spyOn(tracking, "track");
const report = spyOn(sentry, "reportError");
const spies = [signedIn, check, look, twitch, list, get, create, update, remove, clear, save, refresh, track, report];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  discord.restore();
  mock.module("next/cache", () => realCache);
});

const { addDiscordAlert, removeDiscordAlert, saveDiscordAlert, switchDiscordAlert, testDiscordAlert } = await import("./alerts");

const server = { guild_id: GUILD, user_id: USER, added_by_discord_user_id: ACCOUNT, name: "Server", removed_at: null };
const active = (alertsEnabled = false) =>
  ({ status: "active", server, settings: { guild_id: GUILD, alerts_enabled: alertsEnabled }, broadcasterId: OWN }) as never;
const target = (changed: object = {}) =>
  ({
    id: ALERT,
    guild_id: GUILD,
    broadcaster_id: FRIEND,
    broadcaster_login: "clyde",
    broadcaster_name: "Clyde",
    avatar_url: "https://static-cdn.jtvnw.net/clyde.png",
    is_own: false,
    enabled: true,
    channel_id: CHANNEL,
    text: "",
    ping: null,
    on_end: "update",
    ...changed,
  }) as never;

const channelRules = (channelId: string, who = BOT) => `GET /channels/${channelId}/permissions/member/${who}`;
const may = (...permissions: bigint[]) => () => Response.json({ permissions: combinePermissions(permissions).toString() });
const POSTED = `POST /channels/${CHANNEL}/messages`;
const nothingSaved = () => {
  for (const write of [create, update, remove, save, clear]) expect(write).not.toHaveBeenCalled();
};
const errorOf = (answer: { success: boolean; error?: string }) => (answer.success ? null : answer.error);

const settings = { channelId: CHANNEL, text: "Come say hi", ping: null, onEnd: "update" as const, sendToFollowers: true };
const added = { guildId: GUILD, broadcasterId: FRIEND, ...settings };
const saved = { guildId: GUILD, alertId: ALERT, ...settings };

beforeEach(() => {
  for (const spy of spies) spy.mockReset();
  resetSends();
  resetLookupLimits();
  signedIn.mockResolvedValue({ user: { id: USER }, supabase: {}, broadcasterId: OWN } as never);
  check.mockResolvedValue(active());
  look.mockResolvedValue({
    status: "ready",
    lists: {
      readAt: 0,
      channels: [
        { id: CHANNEL, name: "live", type: 0 },
        { id: OTHER_CHANNEL, name: "news", type: 5 },
        { id: VOICE, name: "Lounge", type: 2 },
      ],
      roles: [
        { id: GUILD, name: "@everyone", mentionable: true },
        { id: OPEN_ROLE, name: "Fans", mentionable: true },
        { id: CLOSED_ROLE, name: "Team", mentionable: false },
      ],
      whyNotGive: () => null,
    },
  } as never);
  twitch.mockImplementation(async (id) => ({ id, login: "clyde", display_name: "Clyde", profile_image_url: "https://static-cdn.jtvnw.net/clyde.png" }) as never);
  list.mockResolvedValue([]);
  get.mockResolvedValue(target());
  create.mockResolvedValue(target());
  update.mockResolvedValue(target());
  remove.mockResolvedValue(undefined);
  clear.mockResolvedValue(undefined);
  save.mockImplementation(async (_, guildId, patch) => ({ guild_id: guildId, ...patch }) as never);
  refresh.mockResolvedValue({ ok: true, data: { ok: true } });
  track.mockResolvedValue(undefined);
  report.mockReturnValue(undefined);
  requests.mockClear();
  discord.answer({
    [channelRules(CHANNEL)]: may(ViewChannel, SendMessages),
    [channelRules(OTHER_CHANNEL)]: may(ViewChannel, SendMessages),
    [channelRules(CHANNEL, ACCOUNT)]: may(ViewChannel, SendMessages),
    [`GET /guilds/${GUILD}`]: () => Response.json({ id: GUILD, owner_id: "1" }),
    [POSTED]: () => Response.json({ id: "9" }),
  });
});

describe("addDiscordAlert", () => {
  test("saves the channel as Twitch knows it, and the first one switches alerts on", async () => {
    expect(await addDiscordAlert(added)).toEqual({ success: true, switchedOn: true });
    expect(create.mock.calls[0]!.slice(1)).toEqual([
      GUILD,
      {
        broadcaster_id: FRIEND,
        broadcaster_login: "clyde",
        broadcaster_name: "Clyde",
        avatar_url: "https://static-cdn.jtvnw.net/clyde.png",
        is_own: false,
        enabled: true,
        channel_id: CHANNEL,
        text: "Come say hi",
        ping: null,
        on_end: "update",
        send_to_followers: true,
      },
    ]);
    expect(save.mock.calls.map((args) => args.slice(1))).toEqual([[GUILD, { alerts_enabled: true }]]);
  });

  test("the streamer's own channel is marked as theirs, a next one leaves the switch alone", async () => {
    list.mockResolvedValue([target()]);
    expect(await addDiscordAlert({ ...added, broadcasterId: OWN })).toEqual({ success: true, switchedOn: false });
    expect(create.mock.calls[0]![2]).toMatchObject({ broadcaster_id: OWN, is_own: true });
    expect(save).not.toHaveBeenCalled();
  });

  test("when the switch can't be saved there is no alert either, so a second try does both", async () => {
    save.mockRejectedValue(new Error("no answer"));
    expect((await addDiscordAlert(added)).success).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  test("a name or picture from the browser is refused, not saved", async () => {
    const answer = await addDiscordAlert({ ...added, broadcaster_name: "Somebody else" } as never);
    expect(answer.success).toBe(false);
    nothingSaved();
  });

  test("says so when that channel has an alert already, and leaves the switch alone", async () => {
    list.mockResolvedValue([target()]);
    create.mockResolvedValue(null);
    expect(errorOf(await addDiscordAlert(added))).toBe("This server already has an alert for Clyde. Reload the page to see it.");
    expect(save).not.toHaveBeenCalled();
  });

  test("a channel Twitch doesn't know isn't the same as Twitch not answering", async () => {
    twitch.mockResolvedValue(undefined);
    expect(errorOf(await addDiscordAlert(added))).toContain("Twitch doesn't know that channel");
    twitch.mockRejectedValue(new Error("timeout"));
    expect(errorOf(await addDiscordAlert(added))).toContain("Twitch didn't answer");
    nothingSaved();
  });

  test("one more than the plan allows gets the number", async () => {
    list.mockResolvedValue([target()]);
    create.mockRejectedValue({ code: "23514", message: "discord limit reached: max_alert_targets", details: "5" });
    expect(errorOf(await addDiscordAlert(added))).toContain("Your plan allows 5");
    expect(save).not.toHaveBeenCalled();
  });

  test("a channel the bot can't post in saves nothing", async () => {
    discord.but({ [channelRules(CHANNEL)]: may(ViewChannel) });
    expect(errorOf(await addDiscordAlert(added))).toContain("Send Messages");
    expect(errorOf(await addDiscordAlert({ ...added, channelId: VOICE }))).toContain("wrong kind of channel");
    expect(errorOf(await addDiscordAlert({ ...added, channelId: "500000000000000099" }))).toContain("deleted");
    nothingSaved();
  });
});

describe("who an alert may ping", () => {
  const save = (ping: string) => saveDiscordAlert({ ...saved, ping });

  test("a role that everybody may mention, or any role once the bot may mention all of them", async () => {
    expect((await save(OPEN_ROLE)).success).toBe(true);
    expect(errorOf(await save(CLOSED_ROLE))).toContain("can't ping @Team");
    discord.but({ [channelRules(CHANNEL)]: may(ViewChannel, SendMessages, MentionEveryone) });
    expect((await save(CLOSED_ROLE)).success).toBe(true);
    expect(update.mock.calls.map((args) => args[3])).toEqual([expect.objectContaining({ ping: OPEN_ROLE }), expect.objectContaining({ ping: CLOSED_ROLE })]);
  });

  test("not a deleted role, and not @everyone by its id", async () => {
    expect(errorOf(await save("500000000000000077"))).toContain("deleted");
    expect(errorOf(await save(GUILD))).toContain("deleted");
    nothingSaved();
  });

  test("everyone only when their own Discord account may, and the bot too", async () => {
    discord.but({ [channelRules(CHANNEL)]: may(ViewChannel, SendMessages, MentionEveryone) });
    expect(errorOf(await save("everyone"))).toContain("Your Discord account can't ping @everyone");
    discord.but({ [channelRules(CHANNEL, ACCOUNT)]: may(MentionEveryone) });
    expect((await save("everyone")).success).toBe(true);
    discord.but({ [channelRules(CHANNEL)]: may(ViewChannel, SendMessages) });
    expect(errorOf(await save("here"))).toContain("The bot can't ping @here");
  });

  test("the owner of the server may always ping everyone", async () => {
    discord.but({
      [channelRules(CHANNEL)]: may(ViewChannel, SendMessages, MentionEveryone),
      [`GET /guilds/${GUILD}`]: () => Response.json({ id: GUILD, owner_id: ACCOUNT }),
    });
    expect((await save("everyone")).success).toBe(true);
  });

  test("a Discord that doesn't answer is no answer, not a no", async () => {
    discord.but({ [channelRules(CHANNEL)]: () => new Response("", { status: 503 }) });
    expect(errorOf(await save("everyone"))).toContain("Discord didn't answer");
    nothingSaved();
  });
});

describe("saveDiscordAlert", () => {
  test("changes the alert of that server, and drops the problems of the old channel", async () => {
    expect(await saveDiscordAlert({ ...saved, channelId: OTHER_CHANNEL, onEnd: "delete" })).toEqual({ success: true });
    expect(get.mock.calls[0]!.slice(1)).toEqual([GUILD, ALERT]);
    expect(update.mock.calls[0]!.slice(1)).toEqual([GUILD, ALERT, { channel_id: OTHER_CHANNEL, text: "Come say hi", ping: null, on_end: "delete", send_to_followers: true }]);
    expect(clear.mock.calls[0]![1]).toEqual({ guildId: GUILD, feature: "alerts", subjectId: ALERT });
  });

  test("a new text can be saved while Discord is down, and keeps what is wrong with the channel", async () => {
    look.mockResolvedValue({ status: "not_answering" } as never);
    expect((await saveDiscordAlert({ ...saved, text: "New text" })).success).toBe(true);
    expect(discord.asked()).toEqual([]);
    expect(clear).not.toHaveBeenCalled();
    expect(errorOf(await saveDiscordAlert({ ...saved, channelId: OTHER_CHANNEL }))).toContain("Discord didn't answer");
  });

  test("an alert that isn't of this server is gone", async () => {
    get.mockResolvedValue(null);
    expect(errorOf(await saveDiscordAlert(saved))).toContain("removed in the meantime");
    expect(errorOf(await switchDiscordAlert({ guildId: GUILD, alertId: ALERT, enabled: true }))).toContain("removed in the meantime");
    nothingSaved();
  });
});

describe("switchDiscordAlert", () => {
  test("off works without Discord, on needs a channel that works", async () => {
    look.mockResolvedValue({ status: "not_answering" } as never);
    expect((await switchDiscordAlert({ guildId: GUILD, alertId: ALERT, enabled: false })).success).toBe(true);
    expect(errorOf(await switchDiscordAlert({ guildId: GUILD, alertId: ALERT, enabled: true }))).toContain("Discord didn't answer");
    expect(update.mock.calls.map((args) => args[3])).toEqual([{ enabled: false }]);
  });
});

describe("removeDiscordAlert", () => {
  test("alerts go off with the last one, not before", async () => {
    check.mockResolvedValue(active(true));
    list.mockResolvedValue([target()]);
    await removeDiscordAlert({ guildId: GUILD, alertId: ALERT });
    expect(remove.mock.calls[0]!.slice(1)).toEqual([GUILD, ALERT]);
    expect(save).not.toHaveBeenCalled();
    list.mockResolvedValue([]);
    await removeDiscordAlert({ guildId: GUILD, alertId: ALERT });
    expect(save.mock.calls[0]!.slice(1)).toEqual([GUILD, { alerts_enabled: false }]);
  });
});

describe("testDiscordAlert", () => {
  const wanted = { guildId: GUILD, broadcasterId: FRIEND, channelId: CHANNEL, text: "Hi @everyone, {streamer} is live" };
  const sent = () => {
    const last = requests.mock.calls.at(-1);
    return { to: String(last?.[0]), body: JSON.parse(String(last?.[1]?.body)) };
  };

  test("posts what the real alert looks like, and pings nobody", async () => {
    list.mockResolvedValue([target({ ping: "everyone" })]);
    expect(await testDiscordAlert(wanted)).toEqual({ success: true, channelName: "live" });
    const { to, body } = sent();
    expect(to).toEndWith(`/channels/${CHANNEL}/messages`);
    const real = buildLiveAlert(
      liveAlertInput(sampleAlertFacts({ login: "clyde", name: "Clyde", avatarUrl: "https://static-cdn.jtvnw.net/clyde.png" }), wanted.text),
      "everyone",
    );
    // The same post, without the line that pings.
    expect(body.components).toEqual(JSON.parse(JSON.stringify(real.components.slice(1))));
    expect(body.allowed_mentions).toEqual({ parse: [] });
    // Its name and picture were known already.
    expect(twitch).not.toHaveBeenCalled();
    nothingSaved();
  });

  test("counts with everything else that is sent to this server", async () => {
    expect((await testDiscordAlert(wanted)).success).toBe(true);
    while (maySend(GUILD));
    expect(errorOf(await testDiscordAlert(wanted))).toContain("sent a lot to this server");
    expect(discord.asked().filter((asked) => asked === POSTED)).toHaveLength(1);
  });

  test("no answer from Discord doesn't say that it failed", async () => {
    discord.but({ [POSTED]: () => new Response("", { status: 503 }) });
    expect(errorOf(await testDiscordAlert(wanted))).toContain("Look in the channel");
  });

  test("a channel of another server gets nothing", async () => {
    expect((await testDiscordAlert({ ...wanted, channelId: "500000000000000099" })).success).toBe(false);
    expect(discord.asked()).not.toContain("POST /channels/500000000000000099/messages");
  });
});
