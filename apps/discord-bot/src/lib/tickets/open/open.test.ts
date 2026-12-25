import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import {
  embedLength,
  MessageFlags,
  type APIEmbed,
  type APIActionRowComponent,
  type APIStringSelectComponent,
  type ActionRowBuilder,
  type ButtonInteraction,
  type GuildMember,
  type ModalBuilder,
  type ModalSubmitInteraction,
  type StringSelectMenuBuilder,
  type StringSelectMenuInteraction,
  type UserContextMenuCommandInteraction,
} from "discord.js";
import { createMessage } from "@repo/discord-message";
import {
  addFormField,
  addRow,
  addTicketConfig,
  db,
  failure,
  fakeGuild,
  reported,
  resetTicketTest,
  STAFF_ROLE,
  type FakeGuild,
} from "@/lib/tickets/test-support";

const { handleTicketInteraction } = await import("@/lib/tickets");
const { default: ticketForUser } = await import("@/commands/create-ticket-for-user");
const { default: ticketFromMessage } = await import("@/commands/create-ticket-from-message");
const { default: interactionCreate } = await import("@/events/interactionCreate");
const { env } = await import("@/lib/env");

let guilds = 0;
let server: FakeGuild;
let staff: GuildMember;

const TWO_CATEGORIES: Record<string, unknown>[] = [
  { slug: "bug", name: "Bug" },
  { slug: "support", name: "Support" },
];

/** A new server per test: the bot caches a server's ticket settings. */
function setUp(categories = [TWO_CATEGORIES[0]!]): void {
  server = fakeGuild(`open-${++guilds}`);
  addTicketConfig(server.guild.id, {}, categories);
  addFormField(server.guild.id, "f-subject", "subject");
  addFormField(server.guild.id, "f-description", "description");
  staff = server.addMember("staff", { roleIds: [STAFF_ROLE] });
  server.addMember("target");
}

beforeEach(resetTicketTest);
afterEach(() => {
  setSystemTime();
  delete env.DISCORD_GUILD_ID;
});

const LONG_AFTER = () => new Date(Date.now() + 60 * 60 * 1000);

/** What an interaction answered with. */
interface Answers {
  text: string[];
  modal: ReturnType<ModalBuilder["toJSON"]> | null;
  picker: APIStringSelectComponent | null;
}

/** Everything the interactions share. `kind` answers the type checks discord.js puts on them. */
function interaction(member: GuildMember, kind: "button" | "select" | "modal" | "user" | "message", extra: Record<string, unknown>) {
  const answers: Answers = { text: [], modal: null, picker: null };
  const say = async (payload: { content?: string; components?: unknown[] }) => {
    if (payload.content) answers.text.push(payload.content);
    const row = payload.components?.[0] as ActionRowBuilder<StringSelectMenuBuilder> | undefined;
    if (row) answers.picker = (row.toJSON() as APIActionRowComponent<APIStringSelectComponent>).components[0]!;
  };
  const fake = {
    guild: member.guild,
    guildId: member.guild.id,
    client: member.guild.client,
    member,
    user: member.user,
    attachmentSizeLimit: 0,
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    inGuild: () => true,
    isButton: () => kind === "button",
    isStringSelectMenu: () => kind === "select",
    isModalSubmit: () => kind === "modal",
    isFromMessage: () => kind === "modal",
    isUserContextMenuCommand: () => kind === "user",
    isMessageContextMenuCommand: () => kind === "message",
    message: { flags: { has: (flag: MessageFlags) => flag === MessageFlags.Ephemeral } },
    reply: say,
    update: say,
    editReply: say,
    followUp: say,
    deferReply: async () => {},
    deferUpdate: async () => {},
    deleteReply: async () => {},
    showModal: async (modal: ModalBuilder) => void (answers.modal = modal.toJSON()),
    ...extra,
  };
  return { answers, fake };
}

async function runForUser(targetId: string): Promise<Answers> {
  const targetMember = await server.guild.members.fetch(targetId);
  const { answers, fake } = interaction(staff, "user", { targetMember });
  await ticketForUser.execute(fake as unknown as UserContextMenuCommandInteraction);
  return answers;
}

async function pressPanelButton(member: GuildMember): Promise<Answers> {
  const { answers, fake } = interaction(member, "button", { customId: "ticket:create" });
  await handleTicketInteraction(fake as unknown as ButtonInteraction);
  return answers;
}

async function pick(member: GuildMember, customId: string, slug: string): Promise<Answers> {
  const { answers, fake } = interaction(member, "select", { customId, values: [slug] });
  await handleTicketInteraction(fake as unknown as StringSelectMenuInteraction);
  return answers;
}

async function submit(member: GuildMember, customId: string, values: Record<string, string> = {}): Promise<Answers> {
  const given = new Map(Object.entries({ "f-subject": "Overlay is stuck", "f-description": "Since this morning", ...values }));
  const { answers, fake } = interaction(member, "modal", {
    customId,
    fields: { fields: given, getTextInputValue: (id: string) => given.get(id) ?? "", getStringSelectValues: () => [] },
  });
  await handleTicketInteraction(fake as unknown as ModalSubmitInteraction);
  return answers;
}

const tickets = () => db.discord_tickets ?? [];
const embedsIn = (sent: { embeds?: unknown[] } | undefined) => (sent?.embeds ?? []) as APIEmbed[];

describe("a ticket opened for someone else", () => {
  test("belongs to that member", async () => {
    setUp();
    const { modal } = await runForUser("target");
    await submit(staff, modal!.custom_id);
    expect(tickets()).toMatchObject([{ opener_discord_user_id: "target", created_by_discord_user_id: "staff" }]);
  });

  test("keeps its member through the category picker", async () => {
    setUp(TWO_CATEGORIES);
    const { picker } = await runForUser("target");
    const { modal } = await pick(staff, picker!.custom_id, "bug");
    await submit(staff, modal!.custom_id);
    expect(tickets()).toMatchObject([{ opener_discord_user_id: "target" }]);
  });

  test("dismissing its form leaves the staff member's own next ticket alone", async () => {
    setUp();
    await runForUser("target");
    const { modal } = await pressPanelButton(staff);
    await submit(staff, modal!.custom_id);
    expect(tickets()).toMatchObject([{ opener_discord_user_id: "staff", created_by_discord_user_id: null }]);
  });

  test("two forms open at once each keep their own member", async () => {
    setUp();
    server.addMember("other");
    const first = await runForUser("target");
    const second = await runForUser("other");
    await submit(staff, first.modal!.custom_id);
    await submit(staff, second.modal!.custom_id);
    expect(tickets().map((ticket) => ticket.opener_discord_user_id)).toEqual(["target", "other"]);
  });

  test("isn't made when the member can't be found anymore", async () => {
    setUp();
    const { modal } = await runForUser("target");
    server.removeMember("target");
    const { text } = await submit(staff, modal!.custom_id);
    expect(tickets()).toEqual([]);
    expect(text.join()).toContain("Couldn't find that member");
  });

  test("isn't made from a form that was already used", async () => {
    setUp();
    const { modal } = await runForUser("target");
    await submit(staff, modal!.custom_id);
    const { text } = await submit(staff, modal!.custom_id);
    expect(tickets()).toHaveLength(1);
    expect(text.join()).toContain("expired");
  });

  test("isn't made from a form that was open too long", async () => {
    setUp();
    const { modal } = await runForUser("target");
    setSystemTime(LONG_AFTER());
    const { text } = await submit(staff, modal!.custom_id);
    expect(tickets()).toEqual([]);
    expect(text.join()).toContain("expired");
  });
});

describe("the server the bot answers in", () => {
  /** "Create ticket for user" on a member, arriving the way Discord sends it. */
  async function rightClick(): Promise<Answers> {
    const targetMember = await server.guild.members.fetch("target");
    const { answers, fake } = interaction(staff, "user", {
      targetMember,
      commandName: "Create ticket for user",
      client: { ...server.guild.client, commands: new Map([["Create ticket for user", ticketForUser]]) },
      isAutocomplete: () => false,
      isAnySelectMenu: () => false,
      isContextMenuCommand: () => true,
      isChatInputCommand: () => false,
    });
    await interactionCreate.execute(fake as unknown as Parameters<typeof interactionCreate.execute>[0]);
    return answers;
  }

  test("a command works in the StreamWizard server", async () => {
    setUp();
    env.DISCORD_GUILD_ID = server.guild.id;
    expect((await rightClick()).modal).not.toBeNull();
  });

  test("a command does nothing in another server", async () => {
    setUp();
    env.DISCORD_GUILD_ID = "the-streamwizard-server";
    const { modal, text } = await rightClick();
    expect(modal).toBeNull();
    expect(text).toEqual(["This doesn't work in this server."]);
  });
});

describe("a ticket about a message", () => {
  const LINK = "https://discord.com/channels/1/2/3";

  async function runFromMessage(member: GuildMember): Promise<Answers> {
    const { answers, fake } = interaction(member, "message", { targetMessage: { content: "It broke", url: LINK } });
    await ticketFromMessage.execute(fake as unknown as UserContextMenuCommandInteraction);
    return answers;
  }

  test("quotes the message and keeps its link", async () => {
    setUp();
    const { modal } = await runFromMessage(staff);
    expect(JSON.stringify(modal)).toContain("> It broke");
    await submit(staff, modal!.custom_id);
    expect(tickets()).toMatchObject([{ references_message_url: LINK }]);
  });

  test("opens without the link when the form was open too long", async () => {
    setUp();
    const { modal } = await runFromMessage(staff);
    setSystemTime(LONG_AFTER());
    await submit(staff, modal!.custom_id);
    expect(tickets()).toMatchObject([{ opener_discord_user_id: "staff", references_message_url: null }]);
  });

  test("the next ticket starts empty", async () => {
    setUp();
    await runFromMessage(staff);
    const { modal } = await pressPanelButton(staff);
    expect(JSON.stringify(modal)).not.toContain("It broke");
    await submit(staff, modal!.custom_id);
    expect(tickets()).toMatchObject([{ references_message_url: null }]);
  });
});

describe("opening a ticket", () => {
  test("names the linked account without its email address", async () => {
    setUp();
    addRow("integrations_discord", { user_id: "user-1", discord_user_id: "target", discord_username: "target" });
    addRow("users", { id: "user-1", name: "Streamer", email: "streamer@example.com" });
    const { modal } = await runForUser("target");
    await submit(staff, modal!.custom_id);
    const { sent } = [...server.channels.values()][0]!;
    const card = embedsIn(sent[0]).at(-1)!;
    expect(card.fields?.find((field) => field.name === "StreamWizard account")?.value).toContain("Streamer");
    expect(JSON.stringify(sent)).not.toContain("streamer@example.com");
  });

  test("works while the ticket numbers can't be read", async () => {
    setUp();
    failure.of = (name) => (name === "ticket_stats_summary" ? new Error("timeout") : null);
    const { modal } = await pressPanelButton(staff);
    await submit(staff, modal!.custom_id);
    expect(tickets()).toMatchObject([{ status: "open" }]);
    expect([...server.channels.values()].map((channel) => channel.deleted)).toEqual([false]);
    expect(reported.map((report) => report.context)).toEqual(["discord-bot tickets: stats placeholders"]);
  });

  test("a full-length form fits in the first message", async () => {
    setUp();
    addFormField(server.guild.id, "f-steps", "text", { label: "Steps" });
    addFormField(server.guild.id, "f-expected", "text", { label: "Expected" });
    const { modal } = await pressPanelButton(staff);
    await submit(staff, modal!.custom_id, {
      "f-description": "d".repeat(4000),
      "f-steps": "s".repeat(4000),
      "f-expected": "e".repeat(4000),
    });
    const [card] = embedsIn([...server.channels.values()][0]!.sent[0]);
    expect(tickets()).toMatchObject([{ status: "open", description: "d".repeat(4000) }]);
    // The short answers stay whole; only the longest text is cut, and says so.
    expect(card!.fields!.slice(0, 2).map((shown) => [shown.name, shown.value.length])).toEqual([
      ["Steps", 1024],
      ["Expected", 1024],
    ]);
    expect(card!.description).toEndWith("d…");
    expect(embedLength(card!)).toBeGreaterThan(5000);
  });

  const opening = (...texts: string[]) =>
    createMessage(texts.map((description) => ({ type: "embed", title: "", description, color: 0, fields: [], footer: "" })));

  test("opening embeds share the first message with the card when they fit", async () => {
    setUp([{ slug: "bug", name: "Bug", opening_message: opening("Welcome") }]);
    const { modal } = await pressPanelButton(staff);
    await submit(staff, modal!.custom_id);
    const { sent } = [...server.channels.values()][0]!;
    expect(sent.map((message) => embedsIn(message).length)).toEqual([2]);
  });

  test("long opening embeds are posted above the card", async () => {
    setUp([{ slug: "bug", name: "Bug", opening_message: opening("w".repeat(3500), "x".repeat(3500)) }]);
    const { modal } = await pressPanelButton(staff);
    await submit(staff, modal!.custom_id);
    const { sent, deleted } = [...server.channels.values()][0]!;
    expect(deleted).toBe(false);
    expect(sent.map((message) => embedsIn(message)[0]?.description?.[0])).toEqual(["w", "x", "S"]);
    // The database finds the card in the archive by this line of the last embed (is_ticket_form_post).
    expect(sent.map((message) => /^Ticket #[0-9]+$/.test(embedsIn(message).at(-1)?.author?.name ?? ""))).toEqual([false, false, true]);
    expect(sent.at(-1)?.components).toHaveLength(1);
  });
});
