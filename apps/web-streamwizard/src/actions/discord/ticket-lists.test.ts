import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { DiscordPermission } from "@repo/discord-api/permissions";
import * as panels from "@repo/supabase/queries/discord/servers/ticket-panels";
import * as config from "@repo/supabase/queries/tickets/config";
import * as saves from "@repo/supabase/queries/tickets/save-category";
import * as tickets from "@repo/supabase/queries/tickets/tickets";
import { FIRST_PANEL, toDesign } from "@/lib/discord/tickets/panel";
import { fromSubjectDraft, NEW_SUBJECT } from "@/lib/discord/tickets/subject-form";
import { discordBot } from "@/server/discord/servers/bot";
import { maySend, resetSends } from "@/server/discord/servers/send-limit";
import { botMay, botMayInServer, ELSEWHERE, GUILD, IN_SERVER, refused, streamerWithServer } from "../../../test/discord-server-action";

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const streamer = streamerWithServer();
const getSettings = spyOn(tickets, "getTicketSettings");
const listSubjects = spyOn(config, "listTicketCategories");
const saveSubject = spyOn(saves, "saveTicketCategory");
const removeSubject = spyOn(config, "removeTicketCategory");
const listFields = spyOn(config, "listCategoryFormFields");
const reorder = spyOn(config, "reorderTicketCategories");
const listPanels = spyOn(panels, "listTicketPanels");
const getPanel = spyOn(panels, "getTicketPanel");
const createPanel = spyOn(panels, "createTicketPanel");
const updatePanel = spyOn(panels, "updateTicketPanel");
const deletePanel = spyOn(panels, "deleteTicketPanel");
const publish = spyOn(discordBot, "publishTicketPanel");
const takeDown = spyOn(discordBot, "removeTicketPanel");
const spies = [getSettings, listSubjects, saveSubject, removeSubject, listFields, reorder, listPanels, getPanel, createPanel, updatePanel, deletePanel, publish, takeDown];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  streamer.restore();
  mock.module("next/cache", () => realCache);
});

const { deleteDiscordTicketPanel, saveDiscordTicketPanel, takeDownDiscordTicketPanel } = await import("./ticket-panels");
const { deleteDiscordTicketSubject, reorderDiscordTicketSubjects, saveDiscordTicketSubject } = await import("./ticket-subjects");

const { ViewChannel, SendMessages, EmbedLinks, MentionEveryone } = DiscordPermission;
const PANEL = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e60";
const QUESTION = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e61";
const REPORT = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e62";
const SOMEWHERE_ELSE = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e63";
const TITLE_FIELD = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e64";
const NO_BOT = { ok: false, reason: "unreachable", error: "Couldn't reach the bot. Try again in a minute." } as const;

const subject = (id: string, slug: string, changed: object = {}) => ({
    id,
    slug,
    name: slug,
    position: 0,
    enabled: true,
    archived_at: null,
    required_role_ids: [],
    staff_role_ids: [],
    ping_role_ids: [],
    discord_category_id: null,
    opening_message: null,
    ...changed,
  }) as never;
const panel = (changed: object = {}) =>
  ({ id: PANEL, name: "Main panel", panel: toDesign({ ...FIRST_PANEL, layout: "button" }, null), category_ids: [QUESTION], channel_id: IN_SERVER.text, message_ids: ["1"], ...changed }) as never;

beforeEach(() => {
  streamer.reset();
  resetSends();
  for (const spy of spies) spy.mockReset();
  getSettings.mockResolvedValue({ enabled: true, category_id: IN_SERVER.category } as never);
  listSubjects.mockResolvedValue([subject(QUESTION, "question"), subject(REPORT, "report")]);
  saveSubject.mockImplementation(async (_, __, { id }) => id ?? "new-subject");
  removeSubject.mockResolvedValue("deleted");
  listFields.mockResolvedValue([]);
  reorder.mockResolvedValue(undefined);
  listPanels.mockResolvedValue([panel()]);
  getPanel.mockResolvedValue(panel());
  createPanel.mockImplementation(async (_, __, input) => ({ id: "new-panel", ...input }) as never);
  updatePanel.mockImplementation(async (_, __, ___, patch) => panel(patch));
  deletePanel.mockResolvedValue(undefined);
  publish.mockResolvedValue({ ok: true, data: { ok: true, channelId: IN_SERVER.text, messageIds: ["1"] } });
  takeDown.mockResolvedValue({ ok: true, data: { ok: true } });
  streamer.discord.answer(botMay(IN_SERVER.text, ViewChannel, SendMessages, EmbedLinks));
});

describe("saveDiscordTicketPanel", () => {
  const wanted = {
    guildId: GUILD,
    name: "Business",
    title: "Work with us",
    text: "Ask here.",
    buttonLabel: "Ask",
    buttonEmoji: "",
    layout: "menu" as const,
    subjectIds: [REPORT, QUESTION],
    channelId: IN_SERVER.text,
  };

  test("saves a new one and posts it, with the subjects in the order of the list", async () => {
    expect(await saveDiscordTicketPanel(wanted)).toEqual({ success: true, notPosted: null });
    const saved = createPanel.mock.calls[0]?.[2];
    expect(saved).toMatchObject({ name: "Business", category_ids: [QUESTION, REPORT], panel: { layout: "menu", buttonLabel: "Ask", buttonEmoji: null } });
    expect(saved?.panel).toMatchObject({ message: { elements: [{ title: "Work with us", description: "Ask here." }] } });
    expect(publish).toHaveBeenCalledWith(GUILD, "new-panel", { channelId: IN_SERVER.text });
  });

  test("subjects that aren't in this server's list don't count", async () => {
    await saveDiscordTicketPanel({ ...wanted, subjectIds: [SOMEWHERE_ELSE, REPORT] });
    expect(createPanel.mock.calls[0]?.[2].category_ids).toEqual([REPORT]);
    expect(await saveDiscordTicketPanel({ ...wanted, subjectIds: [SOMEWHERE_ELSE] })).toMatchObject({ success: false });
    expect(createPanel).toHaveBeenCalledTimes(1);
  });

  test("a panel needs a subject that is switched on, one that is off can come along", async () => {
    listSubjects.mockResolvedValue([subject(QUESTION, "question", { enabled: false }), subject(REPORT, "report")]);
    expect(await saveDiscordTicketPanel({ ...wanted, subjectIds: [QUESTION] })).toMatchObject({ success: false, error: expect.stringContaining("People can pick this now") });
    expect(createPanel).not.toHaveBeenCalled();
    expect(await saveDiscordTicketPanel(wanted)).toMatchObject({ success: true });
    expect(createPanel.mock.calls[0]?.[2].category_ids).toEqual([QUESTION, REPORT]);
  });

  test("a panel that isn't there any more is never made again under its id", async () => {
    getPanel.mockResolvedValue(null);
    expect(await saveDiscordTicketPanel({ ...wanted, panelId: PANEL })).toMatchObject({ success: false, error: expect.stringContaining("deleted") });
    expect(createPanel).not.toHaveBeenCalled();
    expect(updatePanel).not.toHaveBeenCalled();
  });

  test("a channel where the bot can't post is refused with what it needs", async () => {
    streamer.discord.answer(botMay(IN_SERVER.text, ViewChannel));
    expect(await saveDiscordTicketPanel(wanted)).toMatchObject({ success: false, error: expect.stringContaining("Send Messages, Embed Links") });
    expect(createPanel).not.toHaveBeenCalled();
  });

  test("with tickets off it is saved, not posted", async () => {
    getSettings.mockResolvedValue({ enabled: false } as never);
    expect(await saveDiscordTicketPanel(wanted)).toMatchObject({ success: true, notPosted: expect.stringContaining("off") });
    expect(createPanel).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });

  test("the reason of the bot reaches the page", async () => {
    publish.mockResolvedValue({ ok: false, reason: "refused", code: "channel", error: "That channel is gone. Pick another one." });
    expect(await saveDiscordTicketPanel(wanted)).toEqual({ success: true, notPosted: "That channel is gone. Pick another one." });
  });

  test("words for an emoji are refused: Discord would refuse the whole message", async () => {
    expect(await saveDiscordTicketPanel({ ...wanted, buttonEmoji: "ticket" })).toEqual(refused("Use one emoji, or leave it empty."));
  });

  test("a name the server has already is refused, for a new panel and for another name", async () => {
    const taken = { code: "23505", message: "duplicate key value violates unique constraint" };
    createPanel.mockRejectedValue(taken);
    updatePanel.mockRejectedValue(taken);
    for (const panelId of [undefined, PANEL]) {
      expect(await saveDiscordTicketPanel({ ...wanted, panelId })).toEqual(refused('There is a panel called "Business" already. Give this one another name.'));
    }
    expect(publish).not.toHaveBeenCalled();
  });

  test("saves nothing when a lot was sent to this server already, unless there is nothing to send", async () => {
    while (maySend(GUILD));
    expect(await saveDiscordTicketPanel(wanted)).toMatchObject({ success: false, error: expect.stringContaining("sent a lot to this server") });
    expect(createPanel).not.toHaveBeenCalled();
    getSettings.mockResolvedValue({ enabled: false } as never);
    expect((await saveDiscordTicketPanel(wanted)).success).toBe(true);
    expect(publish).not.toHaveBeenCalled();
  });

  test("a full plan says how many it allows", async () => {
    createPanel.mockRejectedValue({ code: "23514", message: "discord limit reached: max_ticket_panels", details: "3" });
    expect(await saveDiscordTicketPanel(wanted)).toEqual(refused("Your plan allows 3 of these, and you're using all of them."));
  });
});

describe("taking a panel away", () => {
  test("deletes it here only once it is out of Discord", async () => {
    takeDown.mockResolvedValue(NO_BOT);
    expect(await deleteDiscordTicketPanel({ guildId: GUILD, panelId: PANEL })).toMatchObject({ success: false, error: expect.stringContaining(NO_BOT.error) });
    expect(deletePanel).not.toHaveBeenCalled();
    takeDown.mockResolvedValue({ ok: true, data: { ok: true } });
    expect(await deleteDiscordTicketPanel({ guildId: GUILD, panelId: PANEL })).toEqual({ success: true });
    expect(deletePanel.mock.calls[0]?.slice(1)).toEqual([GUILD, PANEL]);
  });

  test("one that was never posted goes without the bot", async () => {
    getPanel.mockResolvedValue(panel({ channel_id: null, message_ids: [] }));
    takeDown.mockResolvedValue(NO_BOT);
    expect(await deleteDiscordTicketPanel({ guildId: GUILD, panelId: PANEL })).toEqual({ success: true });
  });

  test("taking it down keeps it here", async () => {
    expect(await takeDownDiscordTicketPanel({ guildId: GUILD, panelId: PANEL })).toEqual({ success: true });
    expect(deletePanel).not.toHaveBeenCalled();
    takeDown.mockResolvedValue(NO_BOT);
    expect(await takeDownDiscordTicketPanel({ guildId: GUILD, panelId: PANEL })).toEqual(refused(NO_BOT.error));
  });
});

describe("saveDiscordTicketSubject", () => {
  const short = { type: "short" as const, label: "What is it?", hint: "", required: true, choices: [] };
  const wanted = { guildId: GUILD, ...fromSubjectDraft(NEW_SUBJECT), name: "Giveaway prize", emoji: "🎁", questions: [short] };
  /** What the database was asked to save, the last time. */
  const saved = () => saveSubject.mock.calls.at(-1)![2];

  test("a new one gets a name of its own for the database and goes on the only panel", async () => {
    listSubjects.mockResolvedValue([subject(QUESTION, "question"), subject(REPORT, "giveaway_prize", { archived_at: "2026-01-01", position: 4 })]);
    expect(await saveDiscordTicketSubject(wanted)).toEqual({ success: true, onPanel: true, oldPanels: [] });
    expect(saveSubject).toHaveBeenCalledTimes(1);
    expect(saved()).toEqual({ values: expect.objectContaining({ slug: "giveaway_prize_2", position: 5, emoji: "🎁" }), fields: [expect.objectContaining({ kind: "subject" })] });
    expect(updatePanel.mock.calls[0]?.slice(1)).toEqual([GUILD, PANEL, { category_ids: [QUESTION, "new-subject"] }]);
  });

  test("subjects that were deleted make room on the panel for a new one", async () => {
    const deleted = Array.from({ length: 24 }, (_, i) => `4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5f${i + 10}`);
    listSubjects.mockResolvedValue([subject(QUESTION, "question"), subject(REPORT, "report", { archived_at: "2026-01-01" })]);
    listPanels.mockResolvedValue([panel({ category_ids: [...deleted, REPORT, QUESTION] })]);
    expect(await saveDiscordTicketSubject(wanted)).toMatchObject({ success: true, onPanel: true });
    expect(updatePanel.mock.calls[0]?.[3]).toEqual({ category_ids: [QUESTION, "new-subject"] });
  });

  test("with more panels they choose themselves where it goes", async () => {
    listPanels.mockResolvedValue([panel(), panel({ id: "other" })]);
    expect(await saveDiscordTicketSubject(wanted)).toMatchObject({ success: true, onPanel: false });
    expect(updatePanel).not.toHaveBeenCalled();
  });

  test("a panel that names it in Discord is posted again, one with a single button isn't", async () => {
    const listed = toDesign({ ...FIRST_PANEL, layout: "menu" }, null);
    listPanels.mockResolvedValue([panel(), panel({ id: "listed", name: "Listed", panel: listed }), panel({ id: "other", panel: listed, category_ids: [REPORT] })]);
    publish.mockResolvedValue(NO_BOT);
    expect(await saveDiscordTicketSubject({ ...wanted, subjectId: QUESTION })).toEqual({ success: true, onPanel: true, oldPanels: ["Listed"] });
    expect(publish.mock.calls.map(([, id]) => id)).toEqual(["listed"]);
  });

  test("after a lot was sent to this server it is saved, and says which panel is still the old one", async () => {
    // Nothing to send for a panel with one button, so that counts for nothing.
    for (let i = 0; i < 100; i++) await saveDiscordTicketSubject({ ...wanted, subjectId: QUESTION });
    expect(maySend(GUILD)).toBe(true);
    while (maySend(GUILD));
    listPanels.mockResolvedValue([panel({ name: "Listed", panel: toDesign({ ...FIRST_PANEL, layout: "menu" }, null) })]);
    expect(await saveDiscordTicketSubject({ ...wanted, subjectId: QUESTION })).toEqual({ success: true, onPanel: true, oldPanels: ["Listed"] });
    expect(publish).not.toHaveBeenCalled();
  });

  test("the last free place taken by another tab says how many fit", async () => {
    saveSubject.mockRejectedValue({ code: "23514", message: "discord limit reached: ticket_subjects", details: "25" });
    expect(await saveDiscordTicketSubject(wanted)).toEqual(refused("Discord shows 25 subjects at most. Delete one to make room."));
    expect(updatePanel).not.toHaveBeenCalled();
  });

  test("one of another server, or a deleted one, isn't changed", async () => {
    listSubjects.mockResolvedValue([subject(REPORT, "report", { archived_at: "2026-01-01" })]);
    for (const subjectId of [SOMEWHERE_ELSE, REPORT]) expect(await saveDiscordTicketSubject({ ...wanted, subjectId })).toMatchObject({ success: false });
    expect(saveSubject).not.toHaveBeenCalled();
  });

  test("one that is there keeps its name in the database and its place in the list", async () => {
    await saveDiscordTicketSubject({ ...wanted, subjectId: QUESTION });
    expect(saved()).toMatchObject({ id: QUESTION, values: { name: "Giveaway prize" }, fields: [{ kind: "subject" }] });
    for (const key of ["slug", "position"]) expect(saved().values).not.toHaveProperty(key);
  });

  test("deleted, or its questions changed, since the page was opened: nothing else is done", async () => {
    saveSubject.mockResolvedValue(null);
    expect(await saveDiscordTicketSubject({ ...wanted, subjectId: QUESTION })).toMatchObject({ success: false, error: expect.stringContaining("deleted") });
    saveSubject.mockRejectedValue({ code: "P0002", message: "discord ticket form changed" });
    expect(await saveDiscordTicketSubject({ ...wanted, subjectId: QUESTION })).toEqual(refused("These questions were changed in the meantime. Reload the page and try again."));
    for (const after of [updatePanel, publish, streamer.refresh, streamer.clear]) expect(after).not.toHaveBeenCalled();
  });

  test("the questions: the first short and long one are the ticket's title and text, the rest are answers", async () => {
    const questions = [short, { ...short, type: "long" as const }, short, { ...short, type: "list" as const, choices: ["Yes", "No"] }, { ...short, type: "files" as const }];
    await saveDiscordTicketSubject({ ...wanted, questions });
    const { fields } = saved();
    expect(fields.map(({ kind }) => kind)).toEqual(["subject", "description", "text", "select", "file"]);
    expect(fields[3]?.options.map(({ label }) => label)).toEqual(["Yes", "No"]);
    expect(new Set(fields[3]?.options.map(({ value }) => value)).size).toBe(2);
  });

  test("a saved question keeps its kind and limits, and can't become another type or come from elsewhere", async () => {
    listFields.mockResolvedValue([{ id: TITLE_FIELD, kind: "subject", style: "short", max_length: 60, min_length: 5, min_files: null, max_files: null, options: [] } as never]);
    await saveDiscordTicketSubject({ ...wanted, subjectId: QUESTION, questions: [{ ...short, id: TITLE_FIELD, label: "New words" }, short] });
    expect(saved().fields).toMatchObject([{ id: TITLE_FIELD, kind: "subject", label: "New words", min_length: 5, max_length: 60 }, { kind: "text" }]);
    for (const question of [{ ...short, id: TITLE_FIELD, type: "long" as const }, { ...short, id: SOMEWHERE_ELSE }]) {
      expect(await saveDiscordTicketSubject({ ...wanted, subjectId: QUESTION, questions: [question] })).toMatchObject({ success: false });
    }
    expect(saveSubject).toHaveBeenCalledTimes(1);
  });

  test("a list without choices, or with the same one twice, is refused", async () => {
    for (const choices of [[], ["Yes", "Yes"]]) {
      expect(await saveDiscordTicketSubject({ ...wanted, questions: [{ ...short, type: "list", choices }] })).toMatchObject({ success: false });
    }
    expect(saveSubject).not.toHaveBeenCalled();
  });

  describe("its options", () => {
    const { role, otherRole, category, text } = IN_SERVER;
    const chosen = {
      ...wanted,
      requiredRoleIds: [role],
      waitSeconds: 3600 as const,
      maxOpenPerMember: 1,
      maxOpenTogether: 10,
      staffRoleIds: [otherRole],
      pingRoleIds: [otherRole],
      canTake: false,
      askRating: false,
      discordCategoryId: category,
      channelName: "[ticket.category]-[ticket.number]",
      slowModeSeconds: 30 as const,
    };
    const mayPing = botMayInServer(ViewChannel, SendMessages, MentionEveryone);

    test("are saved for a new one and for one that is there", async () => {
      streamer.discord.answer(mayPing);
      for (const subjectId of [undefined, QUESTION]) {
        expect(await saveDiscordTicketSubject({ ...chosen, subjectId })).toMatchObject({ success: true });
        expect(saved().values).toMatchObject({
          required_role_ids: [role],
          cooldown_seconds: 3600,
          member_limit: 1,
          total_limit: 10,
          staff_role_ids: [otherRole],
          ping_role_ids: [otherRole],
          claiming_enabled: false,
          feedback_enabled: false,
          discord_category_id: category,
          channel_name_template: "[ticket.category]-[ticket.number]",
          slowmode_seconds: 30,
        });
      }
    });

    test("a role that comes twice is saved once, or Discord refuses the message with its ping", async () => {
      streamer.discord.answer(mayPing);
      const twice = { requiredRoleIds: [role, role], staffRoleIds: [otherRole, otherRole], pingRoleIds: [otherRole, otherRole] };
      expect(await saveDiscordTicketSubject({ ...chosen, ...twice })).toMatchObject({ success: true });
      expect(saved().values).toMatchObject({ required_role_ids: [role], staff_role_ids: [otherRole], ping_role_ids: [otherRole] });
    });

    test("nothing is saved with a role or category of another server, or a channel as category", async () => {
      streamer.discord.answer(mayPing);
      const refusals = [{ requiredRoleIds: [ELSEWHERE] }, { staffRoleIds: [GUILD] }, { pingRoleIds: [ELSEWHERE] }, { discordCategoryId: text }, { discordCategoryId: ELSEWHERE }];
      for (const change of refusals) expect([change, (await saveDiscordTicketSubject({ ...chosen, ...change })).success]).toEqual([change, false]);
      expect(saveSubject).not.toHaveBeenCalled();
    });

    test("a ping that Discord wouldn't deliver is refused, whatever the category says: a ticket's channel has its own permissions", async () => {
      streamer.discord.answer({ ...botMayInServer(ViewChannel, SendMessages), ...botMay(category, ViewChannel, SendMessages, MentionEveryone) });
      expect(await saveDiscordTicketSubject(chosen)).toMatchObject({ success: false, error: expect.stringContaining("can't ping @Helpers") });
      expect(saveSubject).not.toHaveBeenCalled();
      streamer.discord.answer({ ...mayPing, ...botMay(category, ViewChannel, SendMessages) });
      expect(await saveDiscordTicketSubject(chosen)).toMatchObject({ success: true });
    });

    test("what was saved before isn't asked from Discord again", async () => {
      listSubjects.mockResolvedValue([subject(QUESTION, "question", { required_role_ids: [ELSEWHERE], staff_role_ids: [otherRole], ping_role_ids: [otherRole], discord_category_id: category })]);
      streamer.look.mockResolvedValue({ status: "not_answering" });
      expect(await saveDiscordTicketSubject({ ...chosen, subjectId: QUESTION, requiredRoleIds: [ELSEWHERE] })).toMatchObject({ success: true });
      expect(streamer.clear).not.toHaveBeenCalled();
    });

    test("another place forgets what was wrong with the old one", async () => {
      expect(await saveDiscordTicketSubject({ ...wanted, subjectId: QUESTION, discordCategoryId: category })).toMatchObject({ success: true });
      expect(streamer.clear.mock.calls.map((call) => call[1])).toEqual([{ guildId: GUILD, feature: "tickets", subjectId: QUESTION }]);
    });

    test("the first message is saved as a design, and emptied when the text is", async () => {
      await saveDiscordTicketSubject({ ...wanted, subjectId: QUESTION, opening: "Hi [member.mention]!" });
      expect(saved().values?.opening_message).toMatchObject({ elements: [{ type: "embed", description: "Hi [member.mention]!" }] });
      listSubjects.mockResolvedValue([subject(QUESTION, "question", { opening_message: toDesign(FIRST_PANEL, null).message })]);
      await saveDiscordTicketSubject({ ...wanted, subjectId: QUESTION });
      expect(saved().values?.opening_message).toBeNull();
      expect(await saveDiscordTicketSubject({ ...wanted, opening: "[ticket.product]" })).toMatchObject({ success: false });
    });

    test("refuses numbers and names the bot couldn't use", async () => {
      for (const change of [{ maxOpenPerMember: 0 }, { maxOpenTogether: 51 }, { waitSeconds: 61 }, { slowModeSeconds: 21601 }, { channelName: "Ticket 1" }, { channelName: "" }, { channelName: "[ticket.product]" }]) {
        expect([change, (await saveDiscordTicketSubject({ ...wanted, ...change } as never)).success]).toEqual([change, false]);
      }
      expect(saveSubject).not.toHaveBeenCalled();
    });
  });

  test("a new order is saved for this server only, and panels that show it are posted again", async () => {
    const listed = toDesign({ ...FIRST_PANEL, layout: "menu" }, null);
    listPanels.mockResolvedValue([
      panel({ category_ids: [QUESTION, REPORT] }),
      panel({ id: "listed", name: "Listed", panel: listed, category_ids: [QUESTION, REPORT] }),
      panel({ id: "one", name: "One", panel: listed, category_ids: [REPORT] }),
    ]);
    publish.mockResolvedValue(NO_BOT);
    expect(await reorderDiscordTicketSubjects({ guildId: GUILD, subjectIds: [REPORT, SOMEWHERE_ELSE] })).toEqual({ success: true, oldPanels: ["Listed"] });
    expect(reorder.mock.calls[0]?.slice(1)).toEqual([GUILD, [REPORT, QUESTION]]);
    expect(publish.mock.calls.map(([, id]) => id)).toEqual(["listed"]);
  });

  test("deleting one takes it off its panels, also after a lot was sent to this server, but only once", async () => {
    while (maySend(GUILD));
    listPanels.mockResolvedValue([panel({ id: "listed", name: "Listed", panel: toDesign({ ...FIRST_PANEL, layout: "menu" }, null) })]);
    expect(await deleteDiscordTicketSubject({ guildId: GUILD, subjectId: QUESTION })).toEqual({ success: true, oldPanels: [] });
    expect(publish).toHaveBeenCalledTimes(1);
    listSubjects.mockResolvedValue([subject(QUESTION, "question", { archived_at: "2026-01-01" })]);
    for (const subjectId of [QUESTION, SOMEWHERE_ELSE]) await deleteDiscordTicketSubject({ guildId: GUILD, subjectId });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  test("deleting one stays inside the server", async () => {
    expect(await deleteDiscordTicketSubject({ guildId: GUILD, subjectId: QUESTION })).toEqual({ success: true, oldPanels: [] });
    expect(removeSubject.mock.calls[0]?.slice(1)).toEqual([GUILD, QUESTION]);
  });
});
