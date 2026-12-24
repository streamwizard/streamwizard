import { beforeEach, describe, expect, test } from "bun:test";
import { ChannelType, OverwriteType, PermissionFlagsBits, type APIEmbed } from "discord.js";
import * as bot from "@/test/fake-bot";
import { fillServer } from "@/test/fill-server";
import { functions, outage, rowsOf, writes, type Row } from "@/test/fake-database";
import { postsIn, refusal } from "@/test/fake-messages";
import { addPanel, categoryIdIn, controls, emptyTickets, joinStreamerServer, panelIdIn, press, problemsIn, resetPanelTest, startPanelBot, takeFromBot } from "./test-support";

// Tickets in a streamer's server, from the press of a button to the closed
// ticket, next to StreamWizard's own server.

const client = await startPanelBot();
const { FEATURES } = await import("@/modules/features");
const { dropServerCaches, syncServer } = await import("@/modules/servers/sync-server");

const { OWN_SERVER, MEMBER_ID, OTHER_ID: STAFF_ID } = bot;
const GUILD = "90000000000000002";
const OTHER_GUILD = "90000000000000003";
const PANEL = `ticket-panel:${panelIdIn(GUILD)}`;

const rowIn = (table: string, guildId = GUILD) => rowsOf(table).find(({ guild_id }) => guild_id === guildId)!;
const category = (slug: "bug" | "question") => rowsOf("discord_ticket_categories").find(({ id }) => id === categoryIdIn(GUILD, slug))!;
const ticketsIn = (guildId: string) => rowsOf("discord_tickets").filter(({ guild_id }) => guild_id === guildId);

/** Something was saved on the dashboard. */
function save(row: Row, patch: Row): void {
  Object.assign(row, patch);
  dropServerCaches(GUILD);
}

/** Everything the bot said to Discord: messages, answers, channels. */
const said = () => JSON.stringify(bot.sent.map(({ body }) => body));
const lastAnswer = () => bot.answers().at(-1);
const channelsMade = () => bot.sent.filter(({ method, path }) => method === "POST" && path.endsWith("/channels"));

async function open(guildId = GUILD, customId = `${PANEL}:bug`): Promise<Row | undefined> {
  press(guildId, customId);
  await bot.settle();
  return ticketsIn(guildId).at(-1);
}

beforeEach(async () => {
  resetPanelTest();
  joinStreamerServer(GUILD);
  bot.inServer(OWN_SERVER);
  fillServer(OWN_SERVER);
  for (const id of [GUILD, OWN_SERVER]) {
    bot.servers.get(id)!.members.set(STAFF_ID, [bot.idsIn(id).managerRole]);
    bot.gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(id, STAFF_ID));
    dropServerCaches(id);
  }
  emptyTickets();
  let last = 0;
  functions.next_ticket_number = () => ++last;
  rowsOf("integrations_discord").push({ user_id: "account", discord_user_id: MEMBER_ID });
  rowsOf("users").push({ id: "account", name: "Their name with us", email: null });
  addPanel(GUILD);
  await bot.settle();
  bot.forgetTraces();
});

describe("a ticket in a streamer's server", () => {
  test("opens in that server, for whoever pressed the button", async () => {
    const ticket = await open();
    expect(ticket).toMatchObject({ guild_id: GUILD, category: "bug", status: "open", opener_discord_user_id: MEMBER_ID, opener_user_id: null });
    expect(channelsMade()).toMatchObject([{ path: `/guilds/${GUILD}/channels`, body: { parent_id: bot.idsIn(GUILD).category } }]);
  });

  test("says and logs nothing about StreamWizard", async () => {
    save(rowIn("discord_ticket_settings"), { dm_on_close: true });
    const ticket = await open();
    const [first] = postsIn(String(ticket!.channel_id));
    const card = first!.body.embeds!.at(-1) as APIEmbed;
    expect(card.color).toBe(0x5865f2);
    expect(card.fields?.map(({ name }) => name)).toEqual(["Category", "Claimed by"]);

    press(GUILD, "ticket:claim", { userId: STAFF_ID, channelId: String(ticket!.channel_id) });
    await bot.settle();
    press(GUILD, "ticket:close-confirm", { userId: STAFF_ID, channelId: String(ticket!.channel_id) });
    await bot.settle();
    expect(ticket).toMatchObject({ status: "closed" });
    expect(said()).not.toMatch(/streamwizard|their name with us|cloud obs/i);
    expect(writes.filter((line) => line.startsWith("log "))).toEqual([]);
    expect(bot.tracked).toEqual([]);
  });

  test("can be open next to one of the same person in StreamWizard's own server", async () => {
    press(OWN_SERVER, "ticket:create:bug");
    press(GUILD, `${PANEL}:bug`);
    await bot.settle();
    expect(ticketsIn(OWN_SERVER)).toMatchObject([{ status: "open", opener_user_id: "account" }]);
    expect(ticketsIn(GUILD)).toMatchObject([{ status: "open", opener_user_id: null }]);
    const [own] = postsIn(String(ticketsIn(OWN_SERVER)[0]!.channel_id));
    expect((own!.body.embeds!.at(-1) as APIEmbed).fields?.map(({ name }) => name)).toEqual(["Product", "Category", "StreamWizard account", "Claimed by"]);
  });

  test("closes without touching the other server's", async () => {
    const own = await open(OWN_SERVER, "ticket:create:bug");
    const ticket = await open();
    press(GUILD, "ticket:close-confirm", { userId: STAFF_ID, channelId: String(ticket!.channel_id) });
    await bot.settle();
    expect(ticket).toMatchObject({ status: "closed", closed_by_discord_user_id: STAFF_ID });
    expect(own).toMatchObject({ status: "open" });
  });

  test("is claimed only by a press that Discord still waits for, and then completely", async () => {
    const ticket = (await open())!;
    const claim = async () => {
      press(GUILD, "ticket:claim", { userId: STAFF_ID, channelId: String(ticket.channel_id) });
      await bot.settle();
    };
    const usual = bot.discordAnswers.with;
    // During a deploy both processes hear of the press, and the other one answered.
    bot.discordAnswers.with = (method, path) => (path.startsWith("/interactions/") ? refusal(400, 40060) : (usual?.(method, path) ?? null));
    await claim();
    expect(ticket).toMatchObject({ claimed_by_discord_user_id: null });

    bot.discordAnswers.with = usual;
    await claim();
    expect(ticket).toMatchObject({ claimed_by_discord_user_id: STAFF_ID });
    expect(rowsOf("discord_ticket_events").map(({ type }) => type)).toContain("claimed");
  });

  test("is rated from the closing message, outside any server", async () => {
    const ticket = (await open())!;
    Object.assign(ticket, { status: "closed", closed_at: new Date().toISOString(), id: "00000000-0000-4000-8000-000000000042" });
    bot.pressButton(null, `ticket:feedback:${String(ticket.id)}:4`);
    await bot.settle();
    expect(ticket).toMatchObject({ feedback_rating: 4 });
  });

  test("opens once when somebody presses twice", async () => {
    save(rowIn("discord_ticket_settings"), { max_open_per_user: 1 });
    press(GUILD, `${PANEL}:bug`);
    press(GUILD, `${PANEL}:bug`);
    await bot.settle();
    expect(ticketsIn(GUILD)).toHaveLength(1);
  });
});

describe("a team role of a category that was deleted in Discord", () => {
  const GONE = `${GUILD}98`;
  type Rule = { id: string; type: OverwriteType };
  const rulesIn = (body: unknown): Rule[] => (body as { permission_overwrites?: Rule[] } | undefined)?.permission_overwrites ?? [];

  /** Discord takes no list with a role it doesn't have. */
  beforeEach(() => {
    const usual = bot.discordAnswers.with;
    bot.discordAnswers.with = (method, path) => {
      const unknown = rulesIn(bot.sent.at(-1)?.body).some(({ id, type }) => type === OverwriteType.Role && !bot.servers.get(GUILD)!.roles.has(id));
      return unknown && method !== "GET" ? refusal(404, 10011) : (usual?.(method, path) ?? null);
    };
    category("bug").staff_role_ids = [GONE];
    dropServerCaches(GUILD);
  });

  test("doesn't stop a ticket from opening, and the rest of the team sees it", async () => {
    expect(await open()).toMatchObject({ status: "open" });
    expect(rulesIn(channelsMade()[0]!.body).map(({ id }) => id)).toContain(bot.idsIn(GUILD).managerRole);
  });

  test("doesn't keep a released ticket hidden", async () => {
    save(rowIn("discord_ticket_settings"), { claim_hides_from_other_staff: true });
    const channelId = String((await open())!.channel_id);
    press(GUILD, "ticket:claim", { userId: STAFF_ID, channelId });
    await bot.settle();
    press(GUILD, "ticket:release", { userId: STAFF_ID, channelId });
    await bot.settle();
    const changes = bot.sent.filter(({ method, path }) => method === "PATCH" && path === `/channels/${channelId}`);
    expect(rulesIn(changes.at(-1)!.body).map(({ id }) => id)).toContain(bot.idsIn(GUILD).managerRole);
  });
});

describe("what a panel offers", () => {
  /** The question which category it is, as the member sees it. */
  const question = () => {
    const { data } = bot.sent.at(-1)!.body as { data: { components: { components: { custom_id: string; options: { value: string }[] }[] }[] } };
    const [menu] = data.components[0]!.components;
    return { id: menu!.custom_id, options: menu!.options.map(({ value }) => value) };
  };

  test("with one button it asks which, among its own categories only", async () => {
    rowsOf("discord_ticket_categories").push({ ...category("bug"), id: "not-on-the-panel", slug: "secret", name: "Secret" });
    dropServerCaches(GUILD);
    press(GUILD, PANEL);
    await bot.settle();
    expect(question()).toEqual({ id: PANEL, options: ["bug", "question"] });

    press(GUILD, question().id, { picked: "question" });
    await bot.settle();
    expect(ticketsIn(GUILD)).toMatchObject([{ category: "question" }]);
  });

  test("with one category it doesn't ask", async () => {
    rowIn("discord_ticket_panels").category_ids = [categoryIdIn(GUILD, "question")];
    expect(await open(GUILD, PANEL)).toMatchObject({ category: "question" });
  });

  test("a category that was taken off, switched off or deleted since it was posted opens nothing", async () => {
    rowIn("discord_ticket_panels").category_ids = [categoryIdIn(GUILD, "question")];
    expect(await open()).toBeUndefined();
    expect(lastAnswer()).toContain("Pick another one");

    rowIn("discord_ticket_panels").category_ids = [categoryIdIn(GUILD, "question"), categoryIdIn(GUILD, "bug")];
    save(category("bug"), { enabled: false });
    expect(await open()).toBeUndefined();

    rowsOf("discord_ticket_categories").splice(rowsOf("discord_ticket_categories").indexOf(category("bug")), 1);
    dropServerCaches(GUILD);
    expect(await open()).toBeUndefined();
    // The rest of the same panel still works.
    expect(await open(GUILD, `${PANEL}:question`)).toMatchObject({ category: "question" });
  });

  test("a deleted panel, or one of another server, opens nothing", async () => {
    joinStreamerServer(OTHER_GUILD);
    addPanel(OTHER_GUILD);
    dropServerCaches(OTHER_GUILD);
    expect(await open(GUILD, `ticket-panel:${panelIdIn(OTHER_GUILD)}:bug`)).toBeUndefined();
    expect(lastAnswer()).toContain("isn't in use anymore");
  });

  test("isn't guessed when the database is away", async () => {
    outage.of = (name) => name === "discord_ticket_panels";
    expect(await open()).toBeUndefined();
    expect(lastAnswer()).toContain("Something went wrong");
    expect(bot.reported).toHaveLength(1);
  });
});

describe("after tickets went off, or the server ended", () => {
  const ENDINGS: [string, () => void][] = [
    ["switched off", () => save(rowIn("discord_ticket_settings"), { enabled: false })],
    ["without a plan", () => save(rowIn("discord_servers"), { has_plan: false })],
  ];

  test.each(ENDINGS)("%s: nobody opens a new one, and the open one can be worked and closed", async (_name, end) => {
    const ticket = (await open())!;
    const channelId = String(ticket.channel_id);
    end();

    press(GUILD, `${PANEL}:question`);
    press(GUILD, "ticket:create:question");
    bot.submitForm(GUILD, "ticket:submit:question");
    await bot.settle();
    expect(ticketsIn(GUILD)).toHaveLength(1);

    press(GUILD, "ticket:claim", { userId: STAFF_ID, channelId });
    await bot.settle();
    expect(ticket).toMatchObject({ claimed_by_discord_user_id: STAFF_ID });
    press(GUILD, "ticket:close-confirm", { userId: STAFF_ID, channelId });
    await bot.settle();
    expect(ticket).toMatchObject({ status: "closed" });
    expect(bot.sent.map(({ method, path }) => `${method} ${path}`)).toContain(`DELETE /channels/${channelId}`);
  });
});

describe("a server that isn't ready for tickets", () => {
  async function refused(problem: string) {
    expect(await open()).toBeUndefined();
    expect(channelsMade()).toEqual([]);
    expect(problemsIn(GUILD)).toEqual([problem]);
    // Theirs to fix, not ours.
    expect(bot.reported).toEqual([]);
  }

  test("the Discord category was deleted", async () => {
    save(rowIn("discord_ticket_settings"), { category_id: `${GUILD}98` });
    await refused("discord_category_gone");
  });

  test("the role that answers was deleted", async () => {
    save(rowIn("discord_ticket_settings"), { staff_role_id: `${GUILD}99` });
    await refused("staff_role_gone");
  });

  test("the bot may not make channels", async () => {
    takeFromBot(GUILD, PermissionFlagsBits.ManageChannels);
    await refused("missing_permission");
  });

  test("the category is full, which the member reads as such", async () => {
    for (let n = 0; n < 50; n++) {
      bot.gateway("CHANNEL_CREATE", { id: `${GUILD}${100 + n}`, guild_id: GUILD, type: ChannelType.GuildText, name: "ticket", position: 0, permission_overwrites: [], parent_id: bot.idsIn(GUILD).category });
    }
    await bot.settle();
    await refused("discord_category_full");
    expect(lastAnswer()).toContain("full right now");
  });
});

describe("what the dashboard asks", () => {
  /** One of the panel's routes, the way the bot's server calls it. */
  async function ask(what: "publish" | "remove", json: unknown, guildId = GUILD) {
    const path = `/ticket-panels/:id/${what}`;
    const route = FEATURES.flatMap(({ serverRoutes = [] }) => serverRoutes).find((one) => one.path === path);
    return route!.answer({ client, guildId, id: panelIdIn(guildId), json });
  }

  test("a published panel is posted, and its buttons open tickets", async () => {
    rowIn("discord_ticket_panels").category_ids = [categoryIdIn(GUILD, "question")];
    expect(await ask("publish", { channelId: bot.idsIn(GUILD).general })).toMatchObject({ status: 200, body: { ok: true, channelId: bot.idsIn(GUILD).general } });
    const [button] = controls(postsIn(bot.idsIn(GUILD).general)[0]);
    expect(await open(GUILD, button)).toMatchObject({ category: "question" });
  });

  test("without a plan a panel can be taken away, not posted", async () => {
    await ask("publish", { channelId: bot.idsIn(GUILD).general });
    save(rowIn("discord_servers"), { has_plan: false });
    expect(await ask("publish", { channelId: bot.idsIn(GUILD).general })).toMatchObject({ status: 409, body: { code: "ended" } });
    expect(await ask("remove", {})).toMatchObject({ status: 200 });
    expect(postsIn(bot.idsIn(GUILD).general)).toEqual([]);
    expect(rowIn("discord_ticket_panels")).toMatchObject({ channel_id: null, message_ids: [] });
  });

  test("StreamWizard's own server has none of these panels", async () => {
    addPanel(OWN_SERVER);
    expect(await ask("publish", { channelId: bot.idsIn(OWN_SERVER).general }, OWN_SERVER)).toMatchObject({ status: 404, body: { code: "not_in_server" } });
    expect(await ask("remove", {}, OWN_SERVER)).toMatchObject({ status: 404, body: { code: "not_in_server" } });
  });

  test("after a save it reads what is wrong before a member finds out, and not any more once it is fixed", async () => {
    const guild = client.guilds.cache.get(GUILD)!;
    save(rowIn("discord_ticket_settings"), { staff_role_id: null });
    await syncServer(guild);
    expect(problemsIn(GUILD)).toEqual(["no_staff_role"]);
    save(rowIn("discord_ticket_settings"), { staff_role_id: bot.idsIn(GUILD).managerRole });
    await syncServer(guild);
    expect(problemsIn(GUILD)).toEqual([]);
  });
});
