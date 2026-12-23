import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import {
  MessageFlags,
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
import {
  addFormField,
  addTicketConfig,
  db,
  fakeGuild,
  resetTicketTest,
  STAFF_ROLE,
  type FakeGuild,
} from "@/lib/tickets/test-support";

const { handleTicketInteraction } = await import("@/lib/tickets");
const { default: ticketForUser } = await import("@/commands/create-ticket-for-user");
const { default: ticketFromMessage } = await import("@/commands/create-ticket-from-message");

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
afterEach(() => void setSystemTime());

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
