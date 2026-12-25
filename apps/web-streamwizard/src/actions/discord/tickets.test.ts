import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { DiscordPermission } from "@repo/discord-api/permissions";
import * as panels from "@repo/supabase/queries/discord/servers/ticket-panels";
import * as config from "@repo/supabase/queries/tickets/config";
import * as defaults from "@repo/supabase/queries/tickets/server-defaults";
import * as tickets from "@repo/supabase/queries/tickets/tickets";
import { discordBot } from "@/server/discord/servers/bot";
import { maySend, resetSends } from "@/server/discord/servers/send-limit";
import { BOT, botMay, ELSEWHERE, GUILD, IN_SERVER, refused, streamerWithServer } from "../../../test/discord-server-action";

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const streamer = streamerWithServer();
const getSettings = spyOn(tickets, "getTicketSettings");
const saveTickets = spyOn(tickets, "upsertTicketSettings");
const listSubjects = spyOn(config, "listTicketCategories");
const addDefaults = spyOn(defaults, "ensureServerTicketDefaults");
const listPanels = spyOn(panels, "listTicketPanels");
const createPanel = spyOn(panels, "createTicketPanel");
const publish = spyOn(discordBot, "publishTicketPanel");
const spies = [getSettings, saveTickets, listSubjects, addDefaults, listPanels, createPanel, publish];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  streamer.restore();
  mock.module("next/cache", () => realCache);
});

const { saveDiscordTicketSettings, setDiscordTickets, setUpDiscordTickets } = await import("./tickets");

const { ViewChannel, SendMessages, EmbedLinks } = DiscordPermission;
const NEW_CATEGORY = "500000000000000077";
const MAKE_CHANNEL = `POST /guilds/${GUILD}/channels`;
const wanted = { guildId: GUILD, staffRoleId: IN_SERVER.role, channelId: IN_SERVER.text, discordCategoryId: null };

const subject = (id: string, changed: object = {}) => ({ id, slug: id, name: id, enabled: true, archived_at: null, ...changed });

let row: Record<string, unknown> | null = null;

beforeEach(() => {
  streamer.reset();
  resetSends();
  for (const spy of spies) spy.mockReset();
  row = null;
  getSettings.mockImplementation(async () => row as never);
  saveTickets.mockImplementation(async (_, guildId, patch) => (row = { guild_id: guildId, ...row, ...patch }) as never);
  listSubjects.mockResolvedValue([]);
  addDefaults.mockImplementation(async () => {
    listSubjects.mockResolvedValue([subject("question"), subject("off", { enabled: false }), subject("deleted", { archived_at: "2026-01-01" })] as never);
    return true;
  });
  listPanels.mockResolvedValue([]);
  createPanel.mockImplementation(async (_, guildId, input) => ({ id: "panel-1", guild_id: guildId, ...input }) as never);
  publish.mockResolvedValue({ ok: true, data: { ok: true, channelId: IN_SERVER.text, messageIds: ["1"] } });
  streamer.discord.answer({
    ...botMay(IN_SERVER.text, ViewChannel, SendMessages, EmbedLinks),
    [MAKE_CHANNEL]: () => Response.json({ id: NEW_CATEGORY, name: "Tickets", type: 4, parent_id: null, position: 0 }),
  });
});

describe("setUpDiscordTickets", () => {
  test("with a role and a channel: makes the category, the subjects and a panel, switches on and posts", async () => {
    expect(await setUpDiscordTickets(wanted)).toEqual({ success: true, notPosted: null });
    expect(row).toMatchObject({ enabled: true, staff_role_id: IN_SERVER.role, category_id: NEW_CATEGORY });
    expect(createPanel.mock.calls[0]?.[2].category_ids).toEqual(["question"]);
    expect(publish).toHaveBeenCalledWith(GUILD, "panel-1", { channelId: IN_SERVER.text });
    expect(streamer.refresh).toHaveBeenCalledWith(GUILD, { switchedOn: ["tickets"] });
  });

  test("the new category is closed to members and open to the bot", async () => {
    await setUpDiscordTickets(wanted);
    const { form } = streamer.discord.calls.find(({ method }) => method === "POST")!;
    const view = ViewChannel.toString();
    // The stand-in reads every body as a form, so JSON is the name of its one field.
    expect(JSON.parse([...form.keys()].join())).toMatchObject({
      type: 4,
      permission_overwrites: [
        { id: GUILD, type: 0, deny: view },
        { id: BOT, type: 1, allow: view },
      ],
    });
  });

  test("uses the category they picked, and makes none", async () => {
    await setUpDiscordTickets({ ...wanted, discordCategoryId: IN_SERVER.category });
    expect(row?.category_id).toBe(IN_SERVER.category);
    expect(streamer.discord.asked()).not.toContain(MAKE_CHANNEL);
  });

  test("makes and saves nothing when the role, the channel or the category isn't in the server", async () => {
    for (const change of [{ staffRoleId: ELSEWHERE }, { channelId: ELSEWHERE }, { discordCategoryId: ELSEWHERE }, { discordCategoryId: IN_SERVER.text }, { staffRoleId: GUILD }]) {
      expect(await setUpDiscordTickets({ ...wanted, ...change })).toMatchObject({ success: false });
    }
    expect(streamer.discord.asked()).not.toContain(MAKE_CHANNEL);
    for (const write of [saveTickets, addDefaults, createPanel, publish]) expect(write).not.toHaveBeenCalled();
  });

  test("Discord not answering isn't a deleted role", async () => {
    streamer.look.mockResolvedValue({ status: "not_answering" });
    const answer = await setUpDiscordTickets(wanted);
    expect(answer).toMatchObject({ success: false, error: expect.stringContaining("Discord didn't answer") });
    expect(saveTickets).not.toHaveBeenCalled();
  });

  test("says what to do when the bot may not make a category", async () => {
    streamer.discord.but({ [MAKE_CHANNEL]: () => Response.json({ code: 50013, message: "Missing Permissions" }, { status: 403 }) });
    expect(await setUpDiscordTickets(wanted)).toMatchObject({ success: false, error: expect.stringContaining("Manage Channels") });
    expect(row).toBeNull();
  });

  test("keeps the set-up when the bot can't post, and says why", async () => {
    publish.mockResolvedValue({ ok: false, reason: "unreachable", error: "Couldn't reach the bot. Try again in a minute." });
    expect(await setUpDiscordTickets(wanted)).toEqual({ success: true, notPosted: "Couldn't reach the bot. Try again in a minute." });
    expect(row?.enabled).toBe(true);
  });

  test("a second try goes on from the first: no second panel", async () => {
    row = { staff_role_id: IN_SERVER.role, category_id: IN_SERVER.category };
    listPanels.mockResolvedValue([{ id: "panel-0", name: "Help" }] as never);
    await setUpDiscordTickets({ ...wanted, discordCategoryId: IN_SERVER.category });
    expect(createPanel).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith(GUILD, "panel-0", { channelId: IN_SERVER.text });
  });
});

describe("setUpDiscordTickets with panels that are there", () => {
  const posts = async (...names: string[]) => {
    listPanels.mockResolvedValue(names.map((name) => ({ id: name, name })) as never);
    expect(await setUpDiscordTickets(wanted)).toEqual({ success: true, notPosted: null });
    expect(createPanel).not.toHaveBeenCalled();
    return publish.mock.calls.at(-1)?.[1];
  };

  test("posts the main one, wherever it is in the list and however it is written", async () => {
    expect(await posts("Business", "Main panel")).toBe("Main panel");
    expect(await posts("Business", " MAIN PANEL")).toBe(" MAIN PANEL");
  });

  test("without a main one it is the first", async () => {
    expect(await posts("Business", "Help")).toBe("Business");
  });
});

describe("setUpDiscordTickets, more than once", () => {
  test("at the same moment makes one panel: the second posts the one of the first", async () => {
    createPanel.mockImplementation(async () => {
      listPanels.mockResolvedValue([{ id: "of-somebody-else", name: "Business" }, { id: "of-the-first", name: "Main panel" }] as never);
      throw { code: "23505", message: "duplicate key value violates unique constraint" };
    });
    expect(await setUpDiscordTickets(wanted)).toEqual({ success: true, notPosted: null });
    expect(publish.mock.calls).toEqual([[GUILD, "of-the-first", { channelId: IN_SERVER.text }]]);
  });

  test("makes and saves nothing after a lot was sent to this server", async () => {
    while (maySend(GUILD));
    expect(await setUpDiscordTickets(wanted)).toMatchObject({ success: false, error: expect.stringContaining("sent a lot to this server") });
    expect([saveTickets, createPanel, publish].flatMap((spy) => spy.mock.calls as unknown[])).toEqual([]);
    expect(streamer.discord.asked()).not.toContain(MAKE_CHANNEL);
  });
});

describe("setDiscordTickets", () => {
  test("goes on only with a role and a place", async () => {
    row = { staff_role_id: null, category_id: IN_SERVER.category };
    expect(await setDiscordTickets({ guildId: GUILD, enabled: true })).toMatchObject({ success: false });
    row = { staff_role_id: IN_SERVER.role, category_id: null };
    expect(await setDiscordTickets({ guildId: GUILD, enabled: true })).toMatchObject({ success: false });
    expect(saveTickets).not.toHaveBeenCalled();
    row = { staff_role_id: IN_SERVER.role, category_id: IN_SERVER.category };
    expect(await setDiscordTickets({ guildId: GUILD, enabled: true })).toEqual({ success: true, botKnows: true });
    expect(streamer.refresh).toHaveBeenCalledWith(GUILD, { switchedOn: ["tickets"] });
  });

  test("goes off at any time, and its problems go with it", async () => {
    streamer.refresh.mockResolvedValue({ ok: false, reason: "unreachable", error: "Couldn't reach the bot." });
    expect(await setDiscordTickets({ guildId: GUILD, enabled: false })).toEqual({ success: true, botKnows: false });
    expect(row).toMatchObject({ enabled: false });
    expect(streamer.clear.mock.calls[0]?.[1]).toEqual({ guildId: GUILD, feature: "tickets" });
  });
});

describe("saveDiscordTicketSettings", () => {
  const settings = {
    guildId: GUILD,
    staffRoleId: IN_SERVER.role,
    discordCategoryId: IN_SERVER.category,
    maxOpenPerMember: 2,
    blockedRoleIds: [IN_SERVER.otherRole],
    hideTaken: true,
  };

  test("saves every setting under its own name", async () => {
    await saveDiscordTicketSettings(settings);
    expect(row).toEqual({
      guild_id: GUILD,
      staff_role_id: IN_SERVER.role,
      category_id: IN_SERVER.category,
      max_open_per_user: 2,
      blocked_role_ids: [IN_SERVER.otherRole],
      claim_hides_from_other_staff: true,
    });
  });

  test("a saved role and place aren't asked from Discord again, new ones are", async () => {
    row = { staff_role_id: IN_SERVER.role, category_id: IN_SERVER.category, blocked_role_ids: [IN_SERVER.otherRole] };
    streamer.look.mockResolvedValue({ status: "not_answering" });
    expect(await saveDiscordTicketSettings(settings)).toMatchObject({ success: true });
    expect(streamer.clear).not.toHaveBeenCalled();
    expect(await saveDiscordTicketSettings({ ...settings, staffRoleId: IN_SERVER.otherRole })).toMatchObject({ success: false });
    expect(row.staff_role_id).toBe(IN_SERVER.role);
  });

  test("a role that can't open tickets has to be one of this server", async () => {
    expect(await saveDiscordTicketSettings({ ...settings, blockedRoleIds: [IN_SERVER.otherRole, ELSEWHERE] })).toMatchObject({ success: false });
    expect(await saveDiscordTicketSettings({ ...settings, blockedRoleIds: [GUILD] })).toMatchObject({ success: false });
    expect(saveTickets).not.toHaveBeenCalled();
  });

  test("a new category counts as something sent to this server, the rest of the settings don't", async () => {
    expect(await saveDiscordTicketSettings({ ...settings, discordCategoryId: null })).toMatchObject({ success: true });
    while (maySend(GUILD));
    expect(await saveDiscordTicketSettings({ ...settings, discordCategoryId: null })).toMatchObject({ success: false, error: expect.stringContaining("sent a lot to this server") });
    expect(streamer.discord.asked().filter((call) => call === MAKE_CHANNEL)).toHaveLength(1);
    expect(await saveDiscordTicketSettings(settings)).toMatchObject({ success: true });
  });

  test("refuses numbers the page doesn't offer", async () => {
    for (const change of [{ maxOpenPerMember: 0 }, { maxOpenPerMember: 51 }, { closeMode: "either" }, { ticket_counter: 0 }]) {
      expect(await saveDiscordTicketSettings({ ...settings, ...change } as never)).toMatchObject({ success: false });
    }
    expect(saveTickets).not.toHaveBeenCalled();
  });
});

test("somebody else's server is refused before anything is read", async () => {
  const { checkDiscordServer } = await import("@/server/discord/servers/access");
  (checkDiscordServer as unknown as { mockResolvedValue(value: unknown): void }).mockResolvedValue({ status: "not_found" });
  const { NOT_YOURS } = await import("@/server/discord/servers/action");
  expect(await setUpDiscordTickets(wanted)).toEqual(refused(NOT_YOURS));
  expect(getSettings).not.toHaveBeenCalled();
});
