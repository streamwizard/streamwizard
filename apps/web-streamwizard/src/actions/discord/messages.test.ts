import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { type BuiltMessage, type ButtonDraft, createMessage, type ElementDraft } from "@repo/discord-message";
import * as sentry from "@repo/sentry";
import * as builtMessages from "@repo/supabase/queries/discord/built-messages";
import * as schedules from "@repo/supabase/queries/discord/servers/message-schedules";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as roleRules from "@repo/supabase/queries/discord/servers/role-rules";
import * as users from "@repo/supabase/queries/users/user";
import * as workflows from "@repo/supabase/queries/workflows/manage";
import { ActionError } from "@/lib/action-error";
import * as auth from "@/lib/auth";
import * as tracking from "@/lib/tracking/track";
import * as access from "@/server/discord/servers/access";
import { NOT_YOURS } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import * as checkedIds from "@/server/discord/servers/checked-ids";
import { maySend, resetSends } from "@/server/discord/servers/send-limit";

const GUILD = "500000000000000021";
const CHANNEL = "500000000000000031";
const OTHER_CHANNEL = "500000000000000032";
const ROLE = "500000000000000041";
const LIVE_ROLE = "500000000000000042";
const ID = "aaaaaaaa-0000-0000-0000-000000000001";
const TIME = "bbbbbbbb-0000-0000-0000-000000000001";

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const signedIn = spyOn(auth, "tryAuthContext");
const check = spyOn(access, "checkDiscordServer");
const get = spyOn(builtMessages, "getBuiltMessage");
const create = spyOn(builtMessages, "createBuiltMessage");
const save = spyOn(builtMessages, "saveBuiltMessageDraft");
const remove = spyOn(builtMessages, "deleteBuiltMessage");
const listTimes = spyOn(schedules, "listMessageSchedules");
const getTime = spyOn(schedules, "getMessageSchedule");
const createTime = spyOn(schedules, "createMessageSchedule");
const updateTime = spyOn(schedules, "updateMessageSchedule");
const removeTime = spyOn(schedules, "deleteMessageSchedule");
const clearProblems = spyOn(problems, "clearProblems");
const listRules = spyOn(roleRules, "listRoleRules");
const twitchName = spyOn(users, "getTwitchUsernameByUserId");
const listWorkflows = spyOn(workflows, "listWorkflows");
const checkChannel = spyOn(checkedIds, "checkPostChannel");
const checkRole = spyOn(checkedIds, "checkRoleToGive");
const publish = spyOn(discordBot, "publishMessage");
const takeOut = spyOn(discordBot, "deleteMessage");
const takeDown = spyOn(discordBot, "takeDownMessage");
const refresh = spyOn(discordBot, "refreshServer");
const track = spyOn(tracking, "track");
const report = spyOn(sentry, "reportError");
const spies = [signedIn, check, get, create, save, remove, listTimes, getTime, createTime, updateTime, removeTime, clearProblems, listRules, twitchName, listWorkflows, checkChannel, checkRole, publish, takeOut, takeDown, refresh, track, report];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  mock.module("next/cache", () => realCache);
});

const { createDiscordMessage, deleteDiscordMessage, duplicateDiscordMessage, postDiscordMessage, saveDiscordMessage, takeDownDiscordMessage } = await import("./messages");
const { deleteDiscordMessageSchedule, saveDiscordMessageSchedule, switchDiscordMessageSchedule } = await import("./message-schedules");

const text = (description: string): ElementDraft => ({ type: "embed", title: "Rules", description, color: 0, fields: [], footer: "" });
const withButton = (button: ButtonDraft) => createMessage([text("Be kind."), { type: "buttons", buttons: [button] }]);
const RULES = createMessage([text("Be kind.")]);
const ROLES = withButton({ kind: "role", label: "Events", roleId: ROLE, style: "primary" });
const HALF = withButton({ kind: "link", label: "", url: "" });

const row = (more: object = {}) =>
  ({ id: ID, guild_id: GUILD, name: "Rules", draft: RULES, draft_channel_id: CHANNEL, published: null, channel_id: null, message_ids: [], ...more }) as never;
const time = (more: object = {}) =>
  ({ id: TIME, message_id: ID, channel_id: CHANNEL, every_minutes: 1440, timezone: "Europe/Amsterdam", next_run_at: "2100-01-01T19:00:00.000Z", enabled: true, delete_previous: false, ...more }) as never;

const one = { guildId: GUILD, id: ID };
const saving = (message: BuiltMessage, more: object = {}) => saveDiscordMessage({ ...one, name: "Rules", channelId: CHANNEL, message, ...more });
const refusedText = (answer: Awaited<ReturnType<typeof saving>>) => (answer.success ? `${answer.refused?.field}: ${answer.refused?.text}` : `error: ${answer.error}`);

beforeEach(() => {
  resetSends();
  for (const spy of spies) spy.mockReset();
  signedIn.mockResolvedValue({ user: { id: "user-1" }, supabase: {}, broadcasterId: "1" } as never);
  check.mockResolvedValue({ status: "active", server: { guild_id: GUILD, user_id: "user-1" }, settings: { guild_id: GUILD, live_role_id: LIVE_ROLE }, limits: {} } as never);
  get.mockResolvedValue(row());
  create.mockResolvedValue("new-id");
  save.mockResolvedValue(true);
  remove.mockResolvedValue(undefined);
  listTimes.mockResolvedValue([]);
  getTime.mockResolvedValue(time());
  createTime.mockResolvedValue({ schedule: time() });
  updateTime.mockResolvedValue({ schedule: time() });
  removeTime.mockResolvedValue(undefined);
  clearProblems.mockResolvedValue(undefined);
  listRules.mockResolvedValue([]);
  twitchName.mockResolvedValue("Streamer");
  listWorkflows.mockResolvedValue([]);
  checkChannel.mockResolvedValue({} as never);
  checkRole.mockResolvedValue({} as never);
  publish.mockResolvedValue({ ok: true, data: {} } as never);
  takeOut.mockResolvedValue({ ok: true, data: {} } as never);
  takeDown.mockResolvedValue({ ok: true, data: {} } as never);
  refresh.mockResolvedValue({ ok: true, data: {} } as never);
  track.mockResolvedValue(undefined);
  report.mockReturnValue(undefined);
});

describe("making a message", () => {
  test("starts from a starting point, with their own channel in it", async () => {
    expect(await createDiscordMessage({ guildId: GUILD, start: "links" })).toEqual({ success: true, id: "new-id" });
    const [, guildId, { name, draft }] = create.mock.calls[0]!;
    expect([guildId, name]).toEqual([GUILD, "Links"]);
    expect(JSON.stringify(draft)).toContain("https://twitch.tv/streamer");
  });

  test("says how many the plan allows when that is reached", async () => {
    create.mockRejectedValue({ code: "23514", message: "discord limit reached: max_messages", details: "10" });
    expect(await createDiscordMessage({ guildId: GUILD, start: "blank" })).toEqual({
      success: false,
      error: "Your plan allows 10 of these, and you're using all of them.",
    });
  });

  test("copies what is saved, as a draft that went nowhere", async () => {
    get.mockResolvedValue(row({ message_ids: ["9"], published: RULES, channel_id: CHANNEL }));
    expect(await duplicateDiscordMessage(one)).toEqual({ success: true, id: "new-id" });
    expect(create.mock.calls[0]!.slice(1)).toEqual([GUILD, { name: "Copy of Rules", draft: RULES }]);
  });
});

test("every action looks a message up in this server only, and only when the server is theirs", async () => {
  get.mockResolvedValue(null);
  for (const answer of [await duplicateDiscordMessage(one), await saving(RULES), await postDiscordMessage(one), await takeDownDiscordMessage(one)]) {
    expect(answer).toEqual({ success: false, error: "That message was deleted. Go back to your list to see the ones that are left." });
  }
  expect(get.mock.calls.every(([, guildId]) => guildId === GUILD)).toBe(true);
  expect(await deleteDiscordMessage(one)).toEqual({ success: true });

  check.mockResolvedValue({ status: "not_found" });
  expect(await postDiscordMessage(one)).toEqual({ success: false, error: NOT_YOURS });
  expect(await takeDownDiscordMessage(one)).toEqual({ success: false, error: NOT_YOURS });
  for (const spy of [save, publish, takeOut, takeDown, remove]) expect(spy).not.toHaveBeenCalled();
});

describe("saving a message", () => {
  test("keeps name, channel and text, and asks Discord nothing about what stayed the same", async () => {
    expect(await saving(RULES, { name: "  House rules " })).toEqual({ success: true, refused: null });
    expect(save.mock.calls[0]!.slice(1)).toEqual([GUILD, ID, { name: "House rules", draft: RULES, draft_channel_id: CHANNEL, draft_create_channel: false }]);
    for (const spy of [checkChannel, checkRole, refresh]) expect(spy).not.toHaveBeenCalled();
  });

  test("checks a new channel, and says what is wrong next to it", async () => {
    checkChannel.mockRejectedValue(new ActionError("The bot can't post in #rules yet."));
    expect(refusedText(await saving(RULES, { channelId: OTHER_CHANNEL }))).toBe("channel: The bot can't post in #rules yet.");
    expect(checkChannel.mock.calls[0]!.slice(1)).toEqual([OTHER_CHANNEL, ["EmbedLinks"]]);
    expect(save).not.toHaveBeenCalled();
  });

  test("checks a new role button, and tells the bot about it", async () => {
    expect(await saving(ROLES)).toEqual({ success: true, refused: null });
    expect(checkRole.mock.calls.map(([, roleId]) => roleId)).toEqual([ROLE]);
    expect(refresh).toHaveBeenCalledTimes(1);

    checkRole.mockRejectedValue(new ActionError("The bot can't give that role."));
    expect(refusedText(await saving(ROLES))).toBe('message: The button "Events": The bot can\'t give that role.');
    // It was there already, so the text around it can still change.
    get.mockResolvedValue(row({ draft: ROLES }));
    expect(await saving(ROLES)).toEqual({ success: true, refused: null });
  });

  test("a button never gives a role that comes from Twitch", async () => {
    listRules.mockResolvedValue([{ role_id: ROLE }] as never);
    expect(refusedText(await saving(ROLES))).toContain("The bot gives that role for something on Twitch");
    expect(refusedText(await saving(withButton({ kind: "role", label: "Live", roleId: LIVE_ROLE, style: "primary" })))).toStartWith('message: The button "Live":');
    expect(save).not.toHaveBeenCalled();
  });

  test("tells the bot when the last role button goes away too", async () => {
    get.mockResolvedValue(row({ draft: ROLES }));
    expect(await saving(RULES)).toEqual({ success: true, refused: null });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("a half finished message can be kept, unless it goes out by itself", async () => {
    expect(await saving(HALF, { channelId: null })).toEqual({ success: true, refused: null });
    listTimes.mockResolvedValue([time({ enabled: false }), time({ message_id: "another" })]);
    expect(await saving(HALF)).toEqual({ success: true, refused: null });
    listTimes.mockResolvedValue([time()]);
    expect(refusedText(await saving(HALF))).toStartWith("message: This message goes out by itself, so it has to be complete.");
  });

  test("takes only links, roles and workflows on a button", async () => {
    const action = withButton({ kind: "action", action: "verify", label: "Verify", style: "primary" } as never);
    const banner = { ...RULES, elements: [{ id: "b", type: "banner", text: "Hi", image: null }] } as BuiltMessage;
    for (const message of [action, banner]) expect(refusedText(await saving(message))).toContain("doesn't work in your server");
    expect(refusedText(await saving({ ...RULES, elements: Array.from({ length: 21 }, () => RULES.elements[0]!) }))).toContain("up to 20 parts");
    expect(save).not.toHaveBeenCalled();
  });

  test("takes only what the bot fills in", async () => {
    expect(refusedText(await saving(createMessage([text("Hi [member.name]")])))).toContain("[member.name] isn't a variable here");
    expect(save).not.toHaveBeenCalled();
  });

  test("takes a workflow button only when one of their workflows listens to it here", async () => {
    const join = withButton({ kind: "workflow", name: "join", label: "Join", style: "primary" });
    const workflow = (serverId: string) => ({ triggerType: "discord.button_clicked", triggerConfig: { buttonName: "Join", serverId } }) as never;
    listWorkflows.mockResolvedValue([workflow("500000000000000099")]);
    expect(refusedText(await saving(join))).toContain('None of your workflows starts with the button "join"');
    listWorkflows.mockResolvedValue([workflow("")]);
    expect(await saving(join)).toEqual({ success: true, refused: null });
  });

  test("refuses anything the page doesn't send", async () => {
    expect((await saving(RULES, { published: RULES })).success).toBe(false);
    expect((await saving(RULES, { channelId: "general" })).success).toBe(false);
    expect((await saving(RULES, { name: " " })).success).toBe(false);
  });
});

describe("posting a message", () => {
  test("has the bot post what is saved, in the channel that is saved", async () => {
    expect(await postDiscordMessage(one)).toEqual({ success: true, refused: null });
    expect(publish.mock.calls).toEqual([[GUILD, ID, { channelId: CHANNEL }]]);
  });

  test("asks for a channel, a complete message and roles the bot can give first", async () => {
    get.mockResolvedValue(row({ draft_channel_id: null }));
    expect(refusedText(await postDiscordMessage(one))).toStartWith("channel: Pick the channel");
    get.mockResolvedValue(row({ draft: HALF }));
    expect(refusedText(await postDiscordMessage(one))).toStartWith("message: ");
    get.mockResolvedValue(row({ draft: ROLES }));
    checkRole.mockRejectedValue(new ActionError("The bot can't give that role."));
    expect(refusedText(await postDiscordMessage(one))).toContain("The bot can't give that role.");
    get.mockResolvedValue(row({ draft: withButton({ kind: "action", action: "verify", label: "Verify", style: "primary" } as never) }));
    expect(refusedText(await postDiscordMessage(one))).toStartWith("message: This message can't be posted as it is.");
    expect(publish).not.toHaveBeenCalled();
  });

  test("stops when a lot was sent to this server already, and taking it away still works", async () => {
    while (maySend(GUILD));
    expect(refusedText(await postDiscordMessage(one))).toContain("sent a lot to this server");
    expect(publish).not.toHaveBeenCalled();
    expect(await takeDownDiscordMessage(one)).toEqual({ success: true });
  });

  test("shows the bot's no next to what it is about", async () => {
    const answers = [];
    for (const code of ["channel", "design", "partly_sent", "busy"] as const) {
      publish.mockResolvedValue({ ok: false, reason: "refused", code, error: code });
      answers.push(refusedText(await postDiscordMessage(one)));
    }
    publish.mockResolvedValue({ ok: false, reason: "unreachable", error: "The bot didn't answer." });
    answers.push(refusedText(await postDiscordMessage(one)));
    expect(answers).toEqual(["channel: channel", "message: design", "message: partly_sent", "error: busy", "error: The bot didn't answer."]);
  });
});

describe("taking a message out of Discord", () => {
  test("is the bot's work, and the design stays", async () => {
    get.mockResolvedValue(row({ message_ids: ["9"], channel_id: CHANNEL, published: ROLES }));
    expect(await takeDownDiscordMessage(one)).toEqual({ success: true });
    expect(takeDown.mock.calls).toEqual([[GUILD, ID]]);
    // Its role buttons are gone, so what was wrong with them is too.
    expect(refresh.mock.calls).toEqual([[GUILD]]);
    for (const spy of [takeOut, remove]) expect(spy).not.toHaveBeenCalled();
  });

  test("without an answer it isn't done", async () => {
    takeDown.mockResolvedValue({ ok: false, reason: "unreachable", error: "The bot didn't answer." });
    expect(await takeDownDiscordMessage(one)).toEqual({ success: false, error: "The bot didn't answer." });
  });
});

describe("deleting a message", () => {
  test("goes through the bot, and fails when something of it could stay in Discord", async () => {
    expect(await deleteDiscordMessage(one)).toEqual({ success: true });
    expect(takeOut.mock.calls).toEqual([[GUILD, ID]]);
    expect(remove).not.toHaveBeenCalled();

    takeOut.mockResolvedValue({ ok: false, reason: "unreachable", error: "The bot didn't answer." });
    get.mockResolvedValue(row({ message_ids: ["9"] }));
    expect(await deleteDiscordMessage(one)).toEqual({ success: false, error: "The bot didn't answer." });
    expect(remove).not.toHaveBeenCalled();
  });

  test("of which nothing is in Discord works without the bot", async () => {
    takeOut.mockResolvedValue({ ok: false, reason: "unreachable", error: "The bot didn't answer." });
    listTimes.mockResolvedValue([time(), time({ id: "other", message_id: "another" })]);
    expect(await deleteDiscordMessage(one)).toEqual({ success: true });
    expect(removeTime.mock.calls.map(([, , id]) => id)).toEqual([TIME]);
    expect(remove.mock.calls[0]!.slice(1)).toEqual([GUILD, ID]);
  });
});

describe("when a message goes out", () => {
  const daily = { everyMinutes: 1440, weekday: 5, date: "2100-01-01", time: "20:00", timeZone: "Europe/Amsterdam" };
  const timed = { guildId: GUILD, id: null, messageId: ID, channelId: CHANNEL, timing: daily, deletePrevious: true };

  test("is saved with the first moment on their clock", async () => {
    expect(await saveDiscordMessageSchedule(timed)).toEqual({ success: true, refused: null });
    const [, guildId, input] = createTime.mock.calls[0]!;
    expect(guildId).toBe(GUILD);
    expect(input).toMatchObject({ message_id: ID, channel_id: CHANNEL, every_minutes: 1440, timezone: "Europe/Amsterdam", enabled: true, delete_previous: true });
    expect(new Date(input.next_run_at).getTime()).toBeGreaterThan(Date.now());
    expect(checkChannel).toHaveBeenCalledTimes(1);
  });

  test("keeps its next moment and its channel when something else changes", async () => {
    expect(await saveDiscordMessageSchedule({ ...timed, id: TIME })).toEqual({ success: true, refused: null });
    expect(updateTime.mock.calls[0]!.slice(1)).toMatchObject([GUILD, TIME, { next_run_at: "2100-01-01T19:00:00.000Z", delete_previous: true }]);
    expect(checkChannel).not.toHaveBeenCalled();
    // What was wrong with it was about how it was before.
    expect(clearProblems.mock.calls.map(([, subject]) => subject)).toEqual([{ guildId: GUILD, feature: "messages", subjectId: TIME }]);
  });

  test("isn't saved again when it was only once and that moment has passed", async () => {
    getTime.mockResolvedValue(time({ every_minutes: null, next_run_at: "2020-01-01T19:00:00.000Z", enabled: false }));
    const once = { ...timed, id: TIME, timing: { ...daily, everyMinutes: null, date: "2020-01-01" } };
    expect(refusedText(await saveDiscordMessageSchedule(once))).toBe("timing: That moment has passed. Pick a later one.");
    expect(updateTime).not.toHaveBeenCalled();
  });

  test("can't be in the past, of a message that isn't complete, or of another message", async () => {
    const answers = [refusedText(await saveDiscordMessageSchedule({ ...timed, timing: { ...daily, everyMinutes: null, date: "2020-01-01" } }))];
    get.mockResolvedValue(row({ draft: HALF }));
    answers.push(refusedText(await saveDiscordMessageSchedule(timed)));
    getTime.mockResolvedValue(time({ message_id: "another" }));
    answers.push(refusedText(await saveDiscordMessageSchedule({ ...timed, id: TIME })));
    expect(answers[0]).toBe("timing: That moment has passed. Pick a later one.");
    expect(answers[1]).toStartWith("message: ");
    expect(answers[2]).toBe("error: That time was deleted. Reload the page.");
    for (const spy of [createTime, updateTime]) expect(spy).not.toHaveBeenCalled();
  });

  test("takes only the choices the page offers", async () => {
    for (const change of [{ everyMinutes: 5 }, { time: "25:00" }, { timeZone: "Mars" }, { date: "2026-02-31" }]) {
      expect((await saveDiscordMessageSchedule({ ...timed, timing: { ...daily, ...change } })).success).toBe(false);
    }
  });

  test("on checks the message again, off just stops it", async () => {
    get.mockResolvedValue(row({ draft: HALF }));
    expect(await switchDiscordMessageSchedule({ guildId: GUILD, id: TIME, enabled: false })).toEqual({ success: true, refused: null });
    expect(refusedText(await switchDiscordMessageSchedule({ guildId: GUILD, id: TIME, enabled: true }))).toStartWith("message: ");
    expect(updateTime.mock.calls.map((call) => call.slice(1))).toEqual([[GUILD, TIME, { enabled: false }]]);
    expect(await deleteDiscordMessageSchedule({ guildId: GUILD, id: TIME })).toEqual({ success: true });
    expect(removeTime.mock.calls[0]!.slice(1)).toEqual([GUILD, TIME]);
  });
});
